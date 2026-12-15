/**
 * Torneo de pilotos (0.15.0, Fase 5): cinco estrategias en SOMBRA, cada una con 10 USDC ficticios propios, en las
 * mismas ventanas de 5 min de la moneda del piloto. No tocan la cuenta ficticia principal ni envían órdenes.
 *   A · Siempre      — a 180 s del cierre compra el lado más probable del modelo base, 10 % del saldo.
 *   B · Favorito     — a 60 s compra el favorito de Polymarket si cuesta ≤ 0,90, 10 % del saldo (la referencia a superar).
 *   C · Pronóstico   — desde el segundo 20, primer momento con ventaja ≥ 3 puntos (6 con noticias; nada en eventos),
 *                      tope 0,90, tamaño Kelly/4 (mín. 1 USDC, máx. 10 % del saldo).
 *   D · Combinado    — como C, pero mezclando POLY con el modelo preentrenado (sólo si el complemento responde).
 *   E · Cazador      — como C con el modelo base, sólo cuando el precio acaba de moverse (≥ 1 desviación en 10 s)
 *                      y el libro de Polymarket lleva ≥ 10 s quieto (libro «atrasado»); ventaja ≥ 5 puntos.
 * Precios reales recorriendo el libro (comisión incluida); resultado OFICIAL de Polymarket. Además mide cuándo
 * comprar Up + Down cuesta menos de 1 USD con comisión (sólo lo registra).
 */
import Decimal from 'decimal.js';
import { computeFeatures, logit, sigmoid, WINDOW_SECONDS, ALL_FEATURES } from '../analytics/features';
import { round5 } from '../analytics/engine';
import { blend } from '../analytics/lab';
import { normalizeBook } from '../connectors/normalize';
import { normalizeUpDownEvent, updownSlug } from '../connectors/updown';
import type { SigAsset } from '../connectors/signals';
import type { OrderBook, TournamentPilot, TournamentPilotId, TournamentStatus, TournamentTrade } from '../shared/contracts';
import { Cache, nowIso, type ServiceContext } from './context';
import type { ForecastService } from './forecast';
import { fitToBudget, pilotBudget, PILOT_MIN_ORDER } from './pilot';
import type { PretrainedService } from './pretrained';
import type { SignalRecorder } from './recorder';
import { CRYPTO_FEE_RATE_DOCS } from './updown';

export const TOURNAMENT_START = new Decimal(10);
export const TOURNAMENT_NEEDED_TRADES = 300;
export const TOURNAMENT_NEEDED_DAYS = 14;
const SETTINGS_KEY = 'tournament';
const CAP = new Decimal('0.90');

export const PILOTS: { id: TournamentPilotId; name: string; rule: string }[] = [
  { id: 'A', name: 'A · Siempre', rule: 'A 180 s del cierre compra el lado más probable del modelo base (10 % del saldo), haya o no ventaja.' },
  { id: 'B', name: 'B · Favorito', rule: 'A 60 s compra el favorito de Polymarket si cuesta 0,90 o menos (10 % del saldo). Es la referencia a superar.' },
  { id: 'C', name: 'C · Pronóstico', rule: 'Desde el segundo 20, primer momento en que el pronóstico supera el precio real por 3 puntos (6 con noticias; nada en eventos). Tope 0,90. Tamaño Kelly/4.' },
  { id: 'D', name: 'D · Combinado', rule: 'Como C, pero mezclando POLY con el modelo preentrenado. Sólo opera si el complemento responde.' },
  { id: 'E', name: 'E · Cazador', rule: 'Sólo cuando el precio acaba de moverse y el libro de Polymarket lleva 10 s quieto; ventaja ≥ 5 puntos con el modelo base. Kelly/4.' },
];

const iso = (s: number) => new Date(s * 1000).toISOString();

/** Fracción de Kelly para comprar a coste c (precio + comisión) con probabilidad p. */
export const kelly = (p: number, c: number) => (c < 1 && p > c ? (p - c) / (1 - c) : 0);

export class TournamentService {
  private busy = false;
  private cache: Cache;
  private lastMid = new Map<string, { mid: number; since: number }>();
  private openArb = new Map<string, string>();

  constructor(private ctx: ServiceContext, private recorder: SignalRecorder, private forecast: ForecastService, private pretrained: PretrainedService, private assetOf: () => SigAsset) {
    this.cache = new Cache(ctx);
  }

  private get dataMode(): 'simulado' | 'real' { return this.ctx.provider.source === 'fixture-simulado' ? 'simulado' : 'real'; }

  config(): { enabled: boolean; started_at_utc: string | null } {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${SETTINGS_KEY}_${this.dataMode}`]);
    try { if (r) return { enabled: true, started_at_utc: null, ...(JSON.parse(r.value) as object) }; } catch { /* ilegible */ }
    return { enabled: true, started_at_utc: null };
  }

  setConfig(patch: { enabled?: boolean }) {
    const c = { ...this.config(), ...patch };
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${SETTINGS_KEY}_${this.dataMode}`, JSON.stringify(c)]);
    return this.status();
  }

  /** Saldo = 10 + ganancias resueltas − lo comprometido en compras abiertas. */
  balance(pilot: TournamentPilotId): Decimal {
    const rows = this.ctx.db.all<{ status: string; cost: string; pnl: string | null }>('SELECT status, cost, pnl FROM tournament_trades WHERE data_mode = ? AND pilot = ?', [this.dataMode, pilot]);
    let b = TOURNAMENT_START;
    for (const r of rows) b = r.status === 'ganada' || r.status === 'perdida' ? b.plus(r.pnl ?? '0') : b.minus(r.cost);
    return b;
  }

  private has(pilot: TournamentPilotId, slug: string) {
    return !!this.ctx.db.get('SELECT 1 FROM tournament_trades WHERE data_mode = ? AND pilot = ? AND slug = ?', [this.dataMode, pilot, slug]);
  }

  async tick(): Promise<{ bought: number; resolved: number }> {
    if (this.busy || !this.config().enabled) return { bought: 0, resolved: 0 };
    this.busy = true;
    try {
      if (!this.config().started_at_utc) this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${SETTINGS_KEY}_${this.dataMode}`, JSON.stringify({ ...this.config(), started_at_utc: nowIso(this.ctx) })]);
      const resolved = await this.resolve();
      const bought = await this.decide();
      return { bought, resolved };
    } finally {
      this.busy = false;
    }
  }

  private async decide(): Promise<number> {
    const now = this.ctx.provider.nowSec();
    const asset = this.assetOf();
    const start = Math.floor(now / WINDOW_SECONDS) * WINDOW_SECONDS;
    const left = start + WINDOW_SECONDS - now;
    if (left < 10 || left > WINDOW_SECONDS - 20) return 0;
    const slug = updownSlug(asset, '5m', start);
    const pending = PILOTS.filter((p) => !this.has(p.id, slug));
    // Libros (también para medir Up + Down < 1 y el «libro quieto» del cazador).
    const ev = await this.cache.fetch(`torneo-ev|${slug}`, 60, () => this.ctx.provider.getEventBySlug(slug)).catch(() => null);
    const w = ev?.data ? normalizeUpDownEvent(ev.data as Record<string, unknown>, slug, now) : null;
    if (!w?.up_token_id || !w.down_token_id) return 0;
    let books: OrderBook[];
    try {
      const raw = (await this.ctx.provider.getBooks([w.up_token_id, w.down_token_id])) as Record<string, unknown>[];
      books = raw.map((b) => normalizeBook(b, String(b.asset_id ?? ''), iso(now), this.dataMode === 'simulado' ? 'fixture-simulado' : 'clob'));
    } catch {
      return 0;
    }
    const up = books.find((b) => b.token_id === w.up_token_id);
    const down = books.find((b) => b.token_id === w.down_token_id);
    if (!up || !down) return 0;
    const rate = new Decimal(w.fee.status === 'verified' && w.fee.rate !== undefined ? w.fee.rate : CRYPTO_FEE_RATE_DOCS);
    const fee = (a: number) => rate.toNumber() * a * (1 - a);
    const bestAsk = (b: OrderBook) => (b.asks.length ? Number(b.asks[0]!.price) : null);
    const bestBid = (b: OrderBook) => (b.bids.length ? Number(b.bids[0]!.price) : null);
    this.measureArb(asset, slug, now, bestAsk(up), bestAsk(down), fee);
    const mid = bestAsk(up) !== null && bestBid(up) !== null ? (bestAsk(up)! + bestBid(up)!) / 2 : null;
    const lm = this.lastMid.get(slug);
    if (mid !== null && (!lm || Math.abs(lm.mid - mid) > 1e-9)) this.lastMid.set(slug, { mid, since: now });
    if (this.lastMid.size > 50) this.lastMid.delete(this.lastMid.keys().next().value!);
    if (!pending.length) return 0;
    const inp = this.recorder.inputs(asset);
    const f = inp ? computeFeatures(inp, start, now - 1) : null;
    const pBase = f?.p_base ?? null;
    let bought = 0;
    const buy = (pilot: TournamentPilotId, side: 'Up' | 'Down', p: number, sizing: 'pct' | 'kelly', minEdge: number | null, why: string): boolean => {
      const book = side === 'Up' ? up : down;
      if (!book.asks.length) return false;
      const bal = this.balance(pilot);
      if (bal.lt(PILOT_MIN_ORDER)) return false;
      const top = Number(book.asks[0]!.price);
      let budget = pilotBudget(bal, 10);
      if (sizing === 'kelly') {
        const k = kelly(p, top + fee(top)) / 4;
        budget = Decimal.min(pilotBudget(bal, 10), bal.mul(k).toDecimalPlaces(2, Decimal.ROUND_DOWN));
      }
      if (budget.lt(PILOT_MIN_ORDER)) budget = PILOT_MIN_ORDER;
      const { fill, cost } = fitToBudget(book.asks, budget, rate);
      if (fill.shares.lte(0) || cost.gt(bal)) return false;
      const perShare = cost.div(fill.shares).toNumber();
      const edge = p - perShare;
      if (minEdge !== null && (edge < minEdge || fill.avg_price.gt(CAP))) return false;
      this.ctx.db.run('INSERT OR IGNORE INTO tournament_trades(id, data_mode, pilot, asset, slug, window_start_utc, window_end_utc, decided_at_utc, side, token_id, avg_price, shares, cost, fee, p_used, edge_pts, reason, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
        this.ctx.newId(), this.dataMode, pilot, asset, slug, iso(start), iso(start + WINDOW_SECONDS), iso(now), side, book.token_id,
        fill.avg_price.toDecimalPlaces(6).toFixed(), fill.shares.toDecimalPlaces(6).toFixed(), cost.toDecimalPlaces(6).toFixed(), round5(fill.fee_raw).toFixed(),
        p, Math.round(edge * 1000) / 10, why, 'abierta',
      ]);
      bought++;
      return true;
    };
    const bestSide = (p: number, minEdge: number) => {
      const cands = (['Up', 'Down'] as const).map((sd) => {
        const a = bestAsk(sd === 'Up' ? up : down);
        const prob = sd === 'Up' ? p : 1 - p;
        return { sd, prob, edge: a === null ? -1 : prob - a - fee(a), a };
      }).filter((c) => c.a !== null && c.a <= CAP.toNumber() && c.edge >= minEdge).sort((x, y) => y.edge - x.edge);
      return cands[0] ?? null;
    };
    for (const pl of pending) {
      try {
        if (pl.id === 'A' && left <= 180 && pBase !== null) {
          const side = pBase >= 0.5 ? 'Up' : 'Down';
          buy('A', side, side === 'Up' ? pBase : 1 - pBase, 'pct', null, `Modelo base ${(pBase * 100).toFixed(1)} % de SUBE: compra el lado más probable.`);
        } else if (pl.id === 'B' && left <= 60 && mid !== null) {
          const side = mid >= 0.5 ? 'Up' : 'Down';
          const a = bestAsk(side === 'Up' ? up : down);
          if (a !== null && a <= CAP.toNumber()) buy('B', side, side === 'Up' ? mid : 1 - mid, 'pct', null, `Favorito de Polymarket (${(Math.max(mid, 1 - mid) * 100).toFixed(1)} %) a ${a.toFixed(3)}.`);
        } else if (pl.id === 'C' || pl.id === 'D') {
          const fc = await this.forecast.now(asset);
          if (!fc.ok || fc.flags.calendar) continue;
          let p = fc.p_final;
          if (pl.id === 'D') {
            const pre = inp ? await this.pretrained.probUp(inp.spot, start, now - 1) : null;
            if (pre === null) continue;
            const both = sigmoid(0.5 * logit(fc.p_poly) + 0.5 * logit(pre));
            p = fc.p_market !== null ? blend(both, fc.p_market, fc.weight_poly) : both;
          }
          const minEdge = fc.flags.news ? 0.06 : 0.03;
          const c = bestSide(p, minEdge);
          if (c) buy(pl.id, c.sd, c.prob, 'kelly', minEdge, `${pl.id === 'D' ? 'POLY + preentrenado' : 'Pronóstico'} ${(p * 100).toFixed(1)} % de SUBE; ventaja ${(c.edge * 100).toFixed(1)} puntos en ${c.sd}.`);
        } else if (pl.id === 'E' && pBase !== null && f) {
          const z10 = f.x[ALL_FEATURES.indexOf('z_ret_10')]!;
          const still = this.lastMid.get(slug);
          if (Number.isFinite(z10) && Math.abs(z10) >= 1 && still && now - still.since >= 10) {
            const c = bestSide(pBase, 0.05);
            if (c) buy('E', c.sd, c.prob, 'kelly', 0.05, `Precio movido ${z10.toFixed(1)} desviaciones en 10 s y libro quieto ${now - still.since} s: ventaja ${(c.edge * 100).toFixed(1)} puntos en ${c.sd}.`);
          }
        }
      } catch (e) {
        this.ctx.log('warn', `torneo ${pl.id}: ${(e as Error).message}`);
      }
    }
    if (bought) this.ctx.db.scheduleSave();
    return bought;
  }

  private measureArb(asset: SigAsset, slug: string, now: number, aUp: number | null, aDown: number | null, fee: (a: number) => number) {
    const cost = aUp !== null && aDown !== null ? aUp + fee(aUp) + aDown + fee(aDown) : null;
    const open = this.openArb.get(slug);
    if (cost !== null && cost < 1) {
      if (!open) {
        const id = this.ctx.newId();
        this.ctx.db.run('INSERT INTO arb_events(id, data_mode, asset, slug, start_utc, best_cost) VALUES (?,?,?,?,?,?)', [id, this.dataMode, asset, slug, iso(now), cost]);
        this.openArb.set(slug, id);
      } else this.ctx.db.run('UPDATE arb_events SET best_cost = MIN(best_cost, ?) WHERE id = ?', [cost, open]);
    } else if (open) {
      this.ctx.db.run('UPDATE arb_events SET end_utc = ? WHERE id = ?', [iso(now), open]);
      this.openArb.delete(slug);
    }
  }

  private async resolve(): Promise<number> {
    const now = this.ctx.provider.nowSec();
    const open = this.ctx.db.all<{ slug: string; window_end_utc: string }>("SELECT DISTINCT slug, window_end_utc FROM tournament_trades WHERE data_mode = ? AND status = 'abierta' AND window_end_utc < ? LIMIT 10", [this.dataMode, iso(now - 30)]);
    let n = 0;
    for (const o of open) {
      let winner: 'Up' | 'Down' | undefined;
      try {
        const ev = await this.ctx.provider.getEventBySlug(o.slug);
        winner = ev ? normalizeUpDownEvent(ev as Record<string, unknown>, o.slug, now)?.winner : undefined;
      } catch { winner = undefined; }
      if (!winner) {
        if (now - Date.parse(o.window_end_utc) / 1000 > 86400) this.ctx.db.run("UPDATE tournament_trades SET status = 'sin_resolucion', resolved_at_utc = ? WHERE data_mode = ? AND slug = ? AND status = 'abierta'", [nowIso(this.ctx), this.dataMode, o.slug]);
        continue;
      }
      const rows = this.ctx.db.all<{ id: string; side: string; shares: string; cost: string }>("SELECT id, side, shares, cost FROM tournament_trades WHERE data_mode = ? AND slug = ? AND status = 'abierta'", [this.dataMode, o.slug]);
      for (const r of rows) {
        const won = r.side === winner;
        const payout = won ? new Decimal(r.shares) : new Decimal(0);
        this.ctx.db.run('UPDATE tournament_trades SET status = ?, payout = ?, pnl = ?, resolved_at_utc = ? WHERE id = ?', [won ? 'ganada' : 'perdida', payout.toFixed(6), payout.minus(r.cost).toFixed(6), nowIso(this.ctx), r.id]);
        n++;
      }
    }
    if (n) this.ctx.db.saveNow();
    return n;
  }

  status(): TournamentStatus {
    const cfg = this.config();
    const pilots: TournamentPilot[] = PILOTS.map((p) => {
      const rows = this.ctx.db.all<{ status: string; cost: string; pnl: string | null; resolved_at_utc: string | null; decided_at_utc: string }>('SELECT status, cost, pnl, resolved_at_utc, decided_at_utc FROM tournament_trades WHERE data_mode = ? AND pilot = ? ORDER BY COALESCE(resolved_at_utc, decided_at_utc)', [this.dataMode, p.id]);
      const res = rows.filter((r) => r.status === 'ganada' || r.status === 'perdida');
      const rois = res.map((r) => Number(r.pnl) / Number(r.cost));
      const m = rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : null;
      const sd = rois.length > 1 ? Math.sqrt(rois.reduce((a, b) => a + (b - m!) ** 2, 0) / (rois.length - 1)) : null;
      const ci = sd !== null ? (1.96 * sd) / Math.sqrt(rois.length) : null;
      const pnl = res.reduce((a, r) => a.plus(r.pnl ?? '0'), new Decimal(0));
      const openStake = rows.filter((r) => r.status === 'abierta' || r.status === 'sin_resolucion').reduce((a, r) => a.plus(r.cost), new Decimal(0));
      let eq = TOURNAMENT_START.toNumber();
      let peak = eq;
      let dd = 0;
      const curve = [{ t: cfg.started_at_utc ? Date.parse(cfg.started_at_utc) / 1000 : 0, balance: eq }];
      for (const r of res) { eq += Number(r.pnl); peak = Math.max(peak, eq); dd = Math.max(dd, peak > 0 ? (peak - eq) / peak : 0); curve.push({ t: Date.parse(r.resolved_at_utc!) / 1000, balance: Math.round(eq * 100) / 100 }); }
      let light: TournamentPilot['light'] = 'gris';
      let text = `Pocos datos: ${res.length} de ${TOURNAMENT_NEEDED_TRADES} compras resueltas.`;
      if (res.length >= TOURNAMENT_NEEDED_TRADES && m !== null && ci !== null) {
        if (m - ci > 0) { light = 'verde'; text = 'Gana de forma sostenida (margen al 95 % por encima de 0).'; }
        else if (pnl.lt(0)) { light = 'rojo'; text = 'Pierde dinero ficticio.'; }
        else text = 'Sin conclusión: la ganancia está dentro del margen de error.';
      } else if (res.length >= 30 && pnl.lt(0) && m !== null && ci !== null && m + ci < 0) { light = 'rojo'; text = `Pierde con claridad ya en ${res.length} compras.`; }
      return {
        id: p.id, name: p.name, rule: p.rule, start_balance: TOURNAMENT_START.toFixed(2), balance: this.balance(p.id).toFixed(2), pnl: pnl.toFixed(2), open_stake: openStake.toFixed(2),
        trades: rows.length, resolved: res.length, wins: res.filter((r) => r.status === 'ganada').length, roi: m, roi_ci: ci, max_drawdown_pct: Math.round(dd * 1000) / 10,
        light, light_text: text, curve: curve.slice(-400),
      };
    });
    const recent = this.ctx.db.all<Record<string, unknown>>('SELECT * FROM tournament_trades WHERE data_mode = ? ORDER BY decided_at_utc DESC LIMIT 30', [this.dataMode]).map((r) => ({
      id: String(r.id), pilot: r.pilot as TournamentPilotId, asset: r.asset as TournamentTrade['asset'], slug: String(r.slug), window_start_utc: String(r.window_start_utc), decided_at_utc: String(r.decided_at_utc),
      side: r.side as 'Up' | 'Down', avg_price: String(r.avg_price), shares: String(r.shares), cost: String(r.cost), fee: String(r.fee), p_used: Number(r.p_used), edge_pts: r.edge_pts === null ? null : Number(r.edge_pts),
      reason: String(r.reason), status: r.status as TournamentTrade['status'], payout: (r.payout as string | null) ?? null, pnl: (r.pnl as string | null) ?? null,
    }));
    const arbN = this.ctx.db.get<{ n: number; secs: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN end_utc IS NULL THEN 0 ELSE (julianday(end_utc) - julianday(start_utc)) * 86400 END), 0) AS secs FROM arb_events WHERE data_mode = ?", [this.dataMode]);
    const last = this.ctx.db.get<{ slug: string; asset: string; start_utc: string; end_utc: string | null; best_cost: number }>('SELECT slug, asset, start_utc, end_utc, best_cost FROM arb_events WHERE data_mode = ? ORDER BY start_utc DESC LIMIT 1', [this.dataMode]);
    const startedSec = cfg.started_at_utc ? Date.parse(cfg.started_at_utc) / 1000 : null;
    return {
      data_mode: this.dataMode, enabled: cfg.enabled, asset: this.assetOf(), started_at_utc: cfg.started_at_utc,
      days_running: startedSec ? Math.floor((this.ctx.provider.nowSec() - startedSec) / 86400) : 0,
      pilots, recent,
      arb: { events: Number(arbN?.n ?? 0), total_seconds: Math.round(Number(arbN?.secs ?? 0)), last: last ? { slug: last.slug, asset: last.asset as TournamentTrade['asset'], start_utc: last.start_utc, end_utc: last.end_utc, seconds: last.end_utc ? Math.round((Date.parse(last.end_utc) - Date.parse(last.start_utc)) / 1000) : 0, best_cost: last.best_cost } : null },
      needed_days: TOURNAMENT_NEEDED_DAYS, needed_trades: TOURNAMENT_NEEDED_TRADES,
    };
  }
}
