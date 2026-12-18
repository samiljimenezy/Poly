/**
 * Recolector de señales en vivo (0.12.0, Fase 2).
 *
 * Mientras POLY está abierto (y el recolector encendido), para BTC, ETH y SOL:
 *  - mantiene 2 h de velas de 1 s del contado (las mismas que la historia) y de 1 min de futuros;
 *  - en cada momento medido (300, 240, 180, 120, 60 y 30 s antes del cierre) graba las señales de la fábrica común
 *    (features.ts) + extras que sólo existen en vivo (libro, financiamiento, interés abierto, liquidaciones,
 *    Coinbase, Chainlink, noticias, calendario) + la probabilidad que daba Polymarket en ese instante;
 *  - al cerrar la ventana completa la fila con el resultado OFICIAL de Polymarket (o, si no se publica en 3 h,
 *    con el reconstruido con Binance, marcado `official: false`).
 * Las filas pendientes viven en SQLite (`signal_pending`, sobreviven a un reinicio); las completas, en archivos
 * comprimidos por día (fuera de la base). Nada de esto compra ni vende.
 */
import { ALL_FEATURES, CHECKPOINTS, computeFeatures, flow, priceAt, sigmaAt, windowOutcome, WINDOW_SECONDS, type FeatureRow, type Series } from '../analytics/features';
import { normalizeUpDownEvent, updownSlug } from '../connectors/updown';
import { SIG_ASSETS, type CalendarEvent, type Candle, type Headline, type LiquidationFeed, type SigAsset, type SignalSource } from '../connectors/signals';
import type { PriceFeed } from '../connectors/rtds';
import type { CollectorConfig, CollectorStatus, HealthState, LiveSignalExtra, LiveSignalRow, SourceHealth } from '../shared/contracts';
import type { LabStore } from '../storage/labStore';
import { Cache, nowIso, type ServiceContext } from './context';

export const COLLECTOR_DEFAULT: CollectorConfig = { enabled: true, tray: true, keep_awake: true, start_with_windows: false };
const SETTINGS_KEY = 'collector';
const SPOT_KEEP = 2 * 3600 + 600;
const FUT_KEEP = 150; // minutos
/** Un momento se graba si el paso llega entre 2 y 25 s después (la vela de 1 s anterior ya cerró). */
const CP_LATE = 25;
const RESOLVE_GIVE_UP = 3 * 3600;
const NEWS_RX = /bitcoin|\bbtc\b|ether|\beth\b|solana|\bsol\b|crypto|\bsec\b|\betf\b|\bfed\b|powell|hack|exploit|liquidat|tariff|\bcpi\b|inflation|blackrock|stablecoin/i;
const iso = (s: number) => new Date(s * 1000).toISOString();
const dayOf = (s: number) => iso(s).slice(0, 10);

/** Velas en un arreglo circular «hacia delante» (se descarta lo más viejo). */
export class Rolling {
  t0 = 0;
  lastT = -1;
  close: Float64Array;
  vol: Float64Array;
  buy: Float64Array;
  constructor(public step: number, public cap: number) {
    this.close = new Float64Array(cap).fill(NaN);
    this.vol = new Float64Array(cap);
    this.buy = new Float64Array(cap);
  }
  put(c: Candle) {
    const t = Math.floor(c.t / this.step) * this.step;
    if (this.lastT < 0) this.t0 = t;
    if (t < this.t0) return;
    let i = (t - this.t0) / this.step;
    if (i >= this.cap) {
      // Desplaza en bloques (≥ 1/8 de la capacidad) para no mover todo el arreglo en cada vela.
      const shift = Math.max(i - this.cap + 1, Math.ceil(this.cap / 8));
      if (shift >= this.cap) {
        this.close.fill(NaN); this.vol.fill(0); this.buy.fill(0);
        this.t0 = t;
      } else {
        this.close.copyWithin(0, shift); this.vol.copyWithin(0, shift); this.buy.copyWithin(0, shift);
        this.close.fill(NaN, this.cap - shift); this.vol.fill(0, this.cap - shift); this.buy.fill(0, this.cap - shift);
        this.t0 += shift * this.step;
      }
      i = (t - this.t0) / this.step;
    }
    this.close[i] = c.close;
    this.vol[i] = c.vol;
    this.buy[i] = c.buy;
    if (t > this.lastT) this.lastT = t;
  }
  /** Copia como Series, con el precio relleno hacia delante; null si no hay datos. */
  series(): Series | null {
    let first = -1;
    for (let i = 0; i < this.cap; i++) if (!Number.isNaN(this.close[i]!)) { first = i; break; }
    if (first < 0) return null;
    const close = new Float64Array(this.cap - first);
    let last = this.close[first]!;
    for (let i = first; i < this.cap; i++) { const v = this.close[i]!; if (!Number.isNaN(v)) last = v; close[i - first] = last; }
    // Lo posterior a la última vela no existe todavía: se corta.
    const n = Math.max(1, (this.lastT - (this.t0 + first * this.step)) / this.step + 1);
    return { t0: this.t0 + first * this.step, step: this.step, close: close.subarray(0, n), vol: this.vol.slice(first, first + n), buy: this.buy.slice(first, first + n) };
  }
}

interface Health { ok: number | null; err: string | null; errAt: number | null }

export class SignalRecorder {
  private spot = new Map<SigAsset, Rolling>();
  private fut = new Map<SigAsset, Rolling>();
  private health = new Map<string, Health>();
  private busy = false;
  private lastFut = 0;
  private lastCal = 0;
  private lastNews = 0;
  private calendar: CalendarEvent[] = [];
  private headlines: Headline[] = [];
  private news: { active: boolean; reason: string | null; until: number } = { active: false, reason: null, until: 0 };
  private oi = new Map<SigAsset, { t: number; v: number }[]>();
  private basis = new Map<SigAsset, number | null>();
  private rowsToday = { day: '', n: 0 };
  /** Momentos ya grabados en esta sesión (evita repetir aunque la fila ya se haya resuelto). */
  private seen = new Set<string>();
  private lastRow: number | null = null;
  private cache: Cache;
  /** Pronóstico de POLY para guardarlo junto a la fila (lo pone el servicio de pronóstico en 0.13.0). */
  forecaster: ((asset: SigAsset, start: number, t: number, row: { feature: FeatureRow; extra: LiveSignalExtra; market_p_up: number | null; p_pretrained: number | null }) => number | null) | null = null;
  /** Opinión del modelo preentrenado (complemento local, 0.14.0). */
  pretrained: ((asset: SigAsset, start: number, t: number, s: Series) => Promise<number | null>) | null = null;

  constructor(
    private ctx: ServiceContext,
    private store: LabStore,
    private source: () => SignalSource,
    private chainlink?: PriceFeed,
    private liq?: LiquidationFeed,
  ) {
    this.cache = new Cache(ctx);
  }

  private get simulated() { return this.source().simulated; }
  private get dataMode(): 'simulado' | 'real' { return this.simulated ? 'simulado' : 'real'; }

  config(): CollectorConfig {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTINGS_KEY]);
    if (!r) return { ...COLLECTOR_DEFAULT };
    try { return { ...COLLECTOR_DEFAULT, ...(JSON.parse(r.value) as Partial<CollectorConfig>) }; } catch { return { ...COLLECTOR_DEFAULT }; }
  }

  setConfig(patch: Partial<CollectorConfig>): CollectorConfig {
    const next = { ...this.config(), ...patch };
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [SETTINGS_KEY, JSON.stringify(next)]);
    return next;
  }

  private ok(key: string) { const h = this.health.get(key) ?? { ok: null, err: null, errAt: null }; h.ok = this.ctx.provider.nowSec(); h.err = null; this.health.set(key, h); }
  private fail(key: string, e: unknown) { const h = this.health.get(key) ?? { ok: null, err: null, errAt: null }; h.err = (e as Error)?.message ?? String(e); h.errAt = this.ctx.provider.nowSec(); this.health.set(key, h); }
  private async guard<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    try { const r = await fn(); this.ok(key); return r; } catch (e) { this.fail(key, e); return null; }
  }

  private buf(asset: SigAsset) {
    let s = this.spot.get(asset);
    if (!s) this.spot.set(asset, (s = new Rolling(1, SPOT_KEEP)));
    let f = this.fut.get(asset);
    if (!f) this.fut.set(asset, (f = new Rolling(60, FUT_KEEP)));
    return { s, f };
  }

  /** Un paso del programador (cada ~5 s). */
  async tick(): Promise<{ recorded: number; resolved: number }> {
    if (this.busy || !this.config().enabled) return { recorded: 0, resolved: 0 };
    this.busy = true;
    try {
      const now = this.ctx.provider.nowSec();
      const src = this.source();
      // 1. Velas de 1 s hasta hace 2 s (sólo velas cerradas).
      for (const a of SIG_ASSETS) {
        const { s } = this.buf(a);
        const from = s.lastT >= 0 && s.lastT > now - SPOT_KEEP ? s.lastT + 1 : now - 3720;
        const got = await this.guard('spot', () => src.spotSeconds(a, from, now - 1));
        got?.forEach((c) => s.put(c));
      }
      // 2. Futuros (1 min) cada minuto.
      if (now - this.lastFut >= 60) {
        this.lastFut = now;
        for (const a of SIG_ASSETS) {
          const { f } = this.buf(a);
          const from = f.lastT >= 0 && f.lastT > now - FUT_KEEP * 60 ? f.lastT + 60 : now - 70 * 60;
          const got = await this.guard('futures', () => src.futuresMinutes(a, from, Math.floor(now / 60) * 60));
          got?.forEach((c) => f.put(c));
        }
      }
      // 3. Calendario cada 6 h; titulares cada 2 min.
      if (now - this.lastCal >= 6 * 3600) { this.lastCal = now; const c = await this.guard('calendar', () => src.calendar()); if (c) this.calendar = c.filter((e) => e.country === 'USD' && /high/i.test(e.impact)); }
      if (now - this.lastNews >= 120) { this.lastNews = now; const h = await this.guard('news', () => src.headlines()); if (h) this.headlines = h.slice(0, 100); }
      this.chainlinkWant();
      this.updateNews(now);
      // 4. Momentos medidos de la ventana actual.
      const recorded = await this.recordCheckpoints(now);
      // 5. Resultados de ventanas cerradas.
      const resolved = await this.resolve(now);
      return { recorded, resolved };
    } finally {
      this.busy = false;
    }
  }

  private chainlinkWant() {
    if (!this.chainlink || this.simulated) return;
    for (const a of SIG_ASSETS) this.chainlink.want(a);
  }

  private updateNews(now: number) {
    const recent = this.headlines.filter((h) => h.time_sec >= now - 900 && NEWS_RX.test(h.title));
    let reason: string | null = null;
    if (recent.length >= 3) reason = `${recent.length} titulares de cripto en 15 min`;
    for (const a of SIG_ASSETS) {
      const s = this.spot.get(a)?.series();
      if (!s) continue;
      const sg = sigmaAt(s, now - 1);
      const p0 = priceAt(s, now - 1);
      const p1 = priceAt(s, now - 61);
      if (sg && p0 && p1) {
        const z = Math.log(p0 / p1) / (sg * Math.sqrt(60));
        if (Math.abs(z) >= 4) reason = `${a.toUpperCase()} se movió ${Math.abs(z).toFixed(1)} desviaciones en 1 min`;
      }
    }
    if (reason) this.news = { active: true, reason, until: now + 600 };
    else if (this.news.active && now > this.news.until) this.news = { active: false, reason: null, until: 0 };
  }

  calendarActive(t: number): CalendarEvent | null {
    return this.calendar.find((e) => t >= e.time_sec - 300 && t <= e.time_sec + 1800) ?? null;
  }

  newsActive(): boolean { return this.news.active; }

  /** Señales actuales (para el pronóstico en vivo): misma fábrica que la historia. */
  inputs(asset: SigAsset) {
    const spot = this.spot.get(asset)?.series() ?? null;
    if (!spot) return null;
    const peers = SIG_ASSETS.filter((b) => b !== asset).map((b) => this.spot.get(b)?.series()).filter((x): x is Series => !!x);
    return { spot, peers: peers.length === 2 ? peers : undefined, futures: this.fut.get(asset)?.series() ?? null };
  }

  private async marketPUp(asset: SigAsset, start: number): Promise<{ p: number | null; ptb: number | null }> {
    const slug = updownSlug(asset, '5m', start);
    try {
      const ev = await this.cache.fetch(`recorder-ev|${slug}`, 60, () => this.ctx.provider.getEventBySlug(slug));
      const w = ev.data ? normalizeUpDownEvent(ev.data as Record<string, unknown>, slug, this.ctx.provider.nowSec()) : null;
      const ptb = w?.price_to_beat ?? null;
      if (!w?.up_token_id) return { p: null, ptb };
      const books = (await this.ctx.provider.getBooks([w.up_token_id])) as { bids?: { price: string }[]; asks?: { price: string }[] }[];
      const b = books[0];
      const bid = Math.max(...(b?.bids ?? []).map((l) => Number(l.price)).filter((v) => v > 0 && v < 1), -Infinity);
      const ask = Math.min(...(b?.asks ?? []).map((l) => Number(l.price)).filter((v) => v > 0 && v < 1), Infinity);
      this.ok('polymarket');
      if (Number.isFinite(bid) && Number.isFinite(ask)) return { p: (bid + ask) / 2, ptb };
      return { p: Number.isFinite(bid) ? bid : Number.isFinite(ask) ? ask : null, ptb };
    } catch (e) {
      this.fail('polymarket', e);
      return { p: null, ptb: null };
    }
  }

  private async extras(asset: SigAsset, t: number, spotPrice: number): Promise<LiveSignalExtra> {
    const src = this.source();
    const d = await this.guard('depth', () => src.depth(asset));
    const pr = await this.guard('premium', () => src.premium(asset));
    const oi = await this.guard('oi', () => src.openInterest(asset));
    const cb = await this.guard('coinbase', () => src.coinbase(asset));
    const hist = this.oi.get(asset) ?? [];
    if (oi !== null && Number.isFinite(oi)) { hist.push({ t, v: oi }); while (hist.length && hist[0]!.t < t - 900) hist.shift(); this.oi.set(asset, hist); }
    const old = hist.find((h) => h.t <= t - 240);
    const liq = this.liq && !this.simulated ? this.liq.sum(asset, t) : null;
    let clBasis: number | null = null;
    if (this.chainlink && !this.simulated) {
      const ticks = this.chainlink.ticks(asset, (t - 10) * 1000).filter((k) => k.source === 'chainlink');
      const last = ticks[ticks.length - 1];
      if (last) clBasis = (last.price / spotPrice - 1) * 10000;
    }
    this.basis.set(asset, clBasis);
    const n = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? null : v);
    return {
      book_imbalance: d && d.bid_qty + d.ask_qty > 0 ? (d.bid_qty - d.ask_qty) / (d.bid_qty + d.ask_qty) : null,
      funding_rate: n(pr?.funding_rate),
      mark_basis_bps: pr && pr.mark > 0 ? (pr.mark / spotPrice - 1) * 10000 : null,
      oi_change_5m_pct: oi !== null && old ? (oi / old.v - 1) * 100 : null,
      liq_long_5m_usd: liq ? liq.long : null,
      liq_short_5m_usd: liq ? liq.short : null,
      coinbase_premium_bps: cb && cb > 0 ? (cb / spotPrice - 1) * 10000 : null,
      chainlink_basis_bps: n(clBasis),
      news_active: this.news.active ? 1 : 0,
      calendar_event: this.calendarActive(t) ? 1 : 0,
    };
  }

  private async recordCheckpoints(now: number): Promise<number> {
    const start = Math.floor(now / WINDOW_SECONDS) * WINDOW_SECONDS;
    let n = 0;
    for (const left of CHECKPOINTS) {
      const t = start + WINDOW_SECONDS - left;
      if (now < t + 2 || now > t + CP_LATE) continue;
      for (const a of SIG_ASSETS) {
        const key = `${this.dataMode}|${a}|${start}|${left}`;
        if (this.seen.has(key) || this.ctx.db.get('SELECT 1 FROM signal_pending WHERE data_mode = ? AND asset = ? AND window_start = ? AND seconds_left = ?', [this.dataMode, a, start, left])) continue;
        this.seen.add(key);
        if (this.seen.size > 2000) this.seen = new Set([...this.seen].slice(-500));
        const inp = this.inputs(a);
        const f = inp ? computeFeatures(inp, start, t) : null;
        if (!f) continue;
        const extra = await this.extras(a, t, f.price);
        const mk = await this.marketPUp(a, start);
        const market = mk.p;
        // Sin canal de Chainlink: la diferencia se mide con el precio a superar OFICIAL (Chainlink) contra el de Binance.
        if (extra.chainlink_basis_bps === null && mk.ptb && f.ref_price > 0) {
          extra.chainlink_basis_bps = Math.round((mk.ptb / f.ref_price - 1) * 10000 * 100) / 100;
          this.basis.set(a, extra.chainlink_basis_bps);
        }
        const pPre = this.pretrained && inp ? await this.pretrained(a, start, t, inp.spot).catch(() => null) : null;
        let pModel: number | null = null;
        try { pModel = this.forecaster ? this.forecaster(a, start, t, { feature: f, extra, market_p_up: market, p_pretrained: pPre }) : null; } catch { pModel = null; }
        const row: LiveSignalRow = {
          asset: a, slug: updownSlug(a, '5m', start), start, left, t, p_base: f.p_base,
          x: f.x.map((v) => (Number.isFinite(v) ? Math.round(v * 1e5) / 1e5 : null)), extra, market_p_up: market, p_model: pModel, p_pretrained: pPre, ptb_official: mk.ptb,
          y: null, official: false, move_bps: null,
        };
        this.ctx.db.run('INSERT OR IGNORE INTO signal_pending(id, data_mode, asset, slug, window_start, seconds_left, created_at_utc, row) VALUES (?,?,?,?,?,?,?,?)', [
          this.ctx.newId(), this.dataMode, a, row.slug, start, left, nowIso(this.ctx), JSON.stringify(row),
        ]);
        n++;
        this.lastRow = now;
      }
    }
    if (n) this.ctx.db.scheduleSave();
    return n;
  }

  private async resolve(now: number): Promise<number> {
    const due = this.ctx.db.all<{ slug: string; asset: string; window_start: number; last_check_utc: string | null }>(
      'SELECT slug, asset, window_start, MAX(last_check_utc) AS last_check_utc FROM signal_pending WHERE data_mode = ? AND window_start + ? < ? GROUP BY slug, asset, window_start ORDER BY window_start LIMIT 12',
      [this.dataMode, WINDOW_SECONDS + 30, now],
    );
    let done = 0;
    for (const d of due) {
      if (d.last_check_utc && Date.parse(d.last_check_utc) / 1000 > now - 45) continue;
      const end = d.window_start + WINDOW_SECONDS;
      let y: 0 | 1 | null = null;
      let official = false;
      try {
        const ev = await this.ctx.provider.getEventBySlug(d.slug);
        const w = ev ? normalizeUpDownEvent(ev as Record<string, unknown>, d.slug, now) : null;
        if (w?.winner) { y = w.winner === 'Up' ? 1 : 0; official = true; }
        this.ok('polymarket');
      } catch (e) {
        this.fail('polymarket', e);
      }
      const s = this.spot.get(d.asset as SigAsset)?.series();
      const bo = s ? windowOutcome(s, d.window_start) : null;
      if (y === null && now - end > RESOLVE_GIVE_UP && bo) y = bo.up ? 1 : 0;
      if (y === null) {
        this.ctx.db.run('UPDATE signal_pending SET last_check_utc = ? WHERE data_mode = ? AND slug = ?', [nowIso(this.ctx), this.dataMode, d.slug]);
        continue;
      }
      const rows = this.ctx.db.all<{ row: string }>('SELECT row FROM signal_pending WHERE data_mode = ? AND slug = ? ORDER BY seconds_left DESC', [this.dataMode, d.slug])
        .map((r) => ({ ...(JSON.parse(r.row) as LiveSignalRow), y, official, move_bps: bo ? Math.round(bo.move_bps * 100) / 100 : null }));
      this.store.appendLive(this.simulated, d.asset, dayOf(d.window_start), rows);
      this.ctx.db.run('DELETE FROM signal_pending WHERE data_mode = ? AND slug = ?', [this.dataMode, d.slug]);
      const today = dayOf(now);
      if (this.rowsToday.day !== today) this.rowsToday = { day: today, n: 0 };
      if (dayOf(d.window_start) === today) this.rowsToday.n += rows.length;
      done += rows.length;
    }
    if (done) this.ctx.db.saveNow();
    return done;
  }

  /** Filas en vivo ya resueltas (para el pronóstico, el marcador y el Laboratorio). */
  liveRows(asset?: SigAsset, sinceDay?: string): LiveSignalRow[] {
    const out: LiveSignalRow[] = [];
    for (const a of asset ? [asset] : SIG_ASSETS) {
      for (const d of this.store.liveDays(this.simulated, a)) if (!sinceDay || d >= sinceDay) out.push(...this.store.readLive<LiveSignalRow>(this.simulated, a, d));
    }
    return out;
  }

  status(): CollectorStatus {
    const now = this.ctx.provider.nowSec();
    const enabled = this.config().enabled;
    const st = (key: string, label: string, okWithin = 30): SourceHealth => {
      const h = this.health.get(key);
      let state: HealthState = 'rojo';
      if (!enabled) state = 'apagado';
      else if (h?.ok && now - h.ok <= okWithin && !h.err) state = 'verde';
      else if (h?.ok && now - h.ok <= okWithin * 6) state = 'amarillo';
      return { key, label, state, last_ok_utc: h?.ok ? iso(h.ok) : null, error: h?.err ?? null };
    };
    const sources: SourceHealth[] = [
      st('spot', 'Binance contado (velas de 1 s)'),
      st('futures', 'Binance futuros (velas de 1 min)', 120),
      st('depth', 'Libro de Binance (5 niveles)', 120),
      st('premium', 'Financiamiento y precio de marca', 120),
      st('oi', 'Interés abierto', 120),
      st('coinbase', 'Coinbase', 120),
      st('polymarket', 'Polymarket (precio y resultado)', 180),
      st('news', 'Titulares (RSS)', 600),
      st('calendar', 'Calendario económico', 8 * 3600),
    ];
    if (!this.simulated) {
      const cl = this.chainlink?.status();
      sources.push({ key: 'chainlink', label: 'Chainlink (canal de Polymarket)', state: !enabled ? 'apagado' : cl?.connected && cl.last_data_ms && Date.now() - cl.last_data_ms < 30000 ? 'verde' : cl?.connected ? 'amarillo' : 'rojo', last_ok_utc: cl?.last_data_ms ? new Date(cl.last_data_ms).toISOString() : null, error: cl?.error ?? null });
      sources.push({ key: 'liq', label: 'Liquidaciones (socket de futuros)', state: !enabled ? 'apagado' : this.liq?.connected() ? 'verde' : 'amarillo', last_ok_utc: this.liq?.lastData ? new Date(this.liq.lastData).toISOString() : null, error: this.liq?.error ?? null });
    }
    let total = 0;
    let days = 0;
    for (const a of SIG_ASSETS) { const ds = this.store.liveDays(this.simulated, a); days = Math.max(days, ds.length); }
    if (this.rowsToday.day !== dayOf(now)) this.rowsToday = { day: dayOf(now), n: SIG_ASSETS.reduce((x, a) => x + this.store.readLive(this.simulated, a, dayOf(now)).length, 0) };
    total = this.totalCache && this.totalCache.at > now - 300 ? this.totalCache.n : this.countTotal(now);
    const pending = Number(this.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM signal_pending WHERE data_mode = ?', [this.dataMode])?.n ?? 0);
    const nextCal = this.calendar.find((e) => e.time_sec > now) ?? null;
    const act = this.calendarActive(now);
    return {
      data_mode: this.dataMode,
      config: this.config(),
      sources,
      rows_today: this.rowsToday.n,
      rows_total: total,
      live_days: days,
      pending,
      last_row_utc: this.lastRow ? iso(this.lastRow) : null,
      news: {
        active: this.news.active, reason: this.news.reason, until_utc: this.news.active ? iso(this.news.until) : null,
        headlines: this.headlines.slice(0, 5).map((h) => ({ time_utc: iso(h.time_sec), title: h.title, source: h.source })),
      },
      calendar: { active: act ? { time_utc: iso(act.time_sec), title: act.title } : null, next: nextCal ? { time_utc: iso(nextCal.time_sec), title: nextCal.title } : null },
      basis: SIG_ASSETS.map((a) => ({ asset: a, chainlink_basis_bps: this.basis.get(a) ?? null })),
    };
  }

  private totalCache: { at: number; n: number } | null = null;
  private countTotal(now: number) {
    let n = 0;
    for (const a of SIG_ASSETS) for (const d of this.store.liveDays(this.simulated, a)) n += this.store.readLive(this.simulated, a, d).length;
    this.totalCache = { at: now, n };
    return n;
  }

  /** Todas las filas en vivo como CSV (una fila por moneda, ventana y momento). */
  exportCsv(): string {
    const rows = this.liveRows();
    if (!rows.length) return '';
    const ex = Object.keys(rows[0]!.extra) as (keyof LiveSignalExtra)[];
    const head = ['asset', 'slug', 'window_start_utc', 'seconds_left', 'p_base', 'p_model', 'p_pretrained', 'market_p_up', 'y_up', 'official', 'move_bps', ...ALL_FEATURES, ...ex];
    const f = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v));
    return [head.join(','), ...rows.map((r) => [r.asset, r.slug, iso(r.start), r.left, r.p_base, r.p_model, r.p_pretrained ?? null, r.market_p_up, r.y, r.official ? 1 : 0, r.move_bps, ...ALL_FEATURES.map((_, i) => r.x[i] ?? null), ...ex.map((k) => r.extra[k])].map(f).join(','))].join('\n');
  }

  /** Limpieza: pendientes de más de 48 h (Polymarket nunca publicó y ya no hay precios para reconstruir) se descartan. */
  prune(): number {
    const cut = this.ctx.provider.nowSec() - 48 * 3600;
    const n = Number(this.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM signal_pending WHERE window_start < ?', [cut])?.n ?? 0);
    if (n) { this.ctx.db.run('DELETE FROM signal_pending WHERE window_start < ?', [cut]); this.ctx.log('info', `recolector: ${n} filas pendientes de hace más de 48 h descartadas`); }
    return n;
  }

  /** Para pruebas y diagnóstico. */
  flowNow(asset: SigAsset, h: number) { const s = this.spot.get(asset)?.series(); return s ? flow(s, this.ctx.provider.nowSec() - 1, h) : null; }
}
