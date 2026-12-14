/** Casos de uso Up/Down: ventana en vivo y construcción de datasets históricos para backtest. */
import { datasetHash, type Dataset, type DatasetMarket } from '../backtest/engine';
import { applyBook, normalizeBook, normalizePriceHistory } from '../connectors/normalize';
import {
  ASSET_LABEL, normalizeUpDownEvent, UPDOWN_INTERVALS, updownSlug, windowStartFor,
  type Kline, type UpDownAsset, type UpDownInterval, type UpDownWindow,
} from '../connectors/updown';
import type { OrderBook, OutcomeQuote, PricePoint } from '../shared/contracts';
import { Cache, nowIso, type ServiceContext } from './context';
import type { MarketProvider } from '../connectors/polymarket';
import { averageSeconds, marketProbUp, predictFromSeries, recommend, type SecondPrice, type ModelOutput, type Recommendation } from '../analytics/updownModel';

/** Tasa de comisión para cripto según docs (trading/fees.md) si el mercado no publica feeSchedule. */
export const CRYPTO_FEE_RATE_DOCS = 0.07;

export interface LivePrediction {
  ok: boolean;
  error?: string;
  output?: ModelOutput;
  sigma?: number;
  vol_returns?: number;
  price_used?: number;
  price_time_sec?: number;
  ptb_source?: 'gamma-eventMetadata' | 'binance-proxy' | 'simulado';
  /** Diferencia Binance − Chainlink medida al inicio de la ventana (pb). El modelo la descuenta. */
  basis_bps?: number;
  market_p_up?: number | null;
  fee_rate: number;
  fee_status: 'verificada' | 'categoria-docs';
  min_edge: number;
  recommendation?: Recommendation;
  computed_at_sec: number;
}

/** Promedios de la referencia que reproducen el TWAP de resolución. */
export interface TwapReference {
  opening_average?: number;
  final_seconds?: SecondPrice[];
}

export const twapSecondsOf = (w: Pick<UpDownWindow, 'twap_lookback_seconds'>) => w.twap_lookback_seconds ?? 60;

type SecondsFetcher = (from: number, to: number) => Promise<SecondPrice[]>;

/** Descarga lo necesario para la ventana con lo disponible en `now`: promedio previo al inicio y tramo final transcurrido. */
export async function loadTwapReference(provider: MarketProvider, w: UpDownWindow, now: number, fetchSeconds: SecondsFetcher = (a, b) => provider.getReferenceSeconds(w.asset, a, b)): Promise<TwapReference> {
  const L = twapSecondsOf(w);
  if (!(L > 0) || now < w.start_sec) return {};
  const from = w.end_sec - L;
  const [openingSeconds, final_seconds] = await Promise.all([
    fetchSeconds(w.start_sec - L, w.start_sec),
    now > from ? fetchSeconds(from, Math.min(now, w.end_sec)) : undefined,
  ]);
  const opening = averageSeconds(openingSeconds, w.start_sec - L, w.start_sec);
  return { opening_average: opening ?? undefined, final_seconds };
}

/** Calcula la predicción con lo disponible en `now` (sin datos posteriores). */
export function computePrediction(w: UpDownWindow, up: OutcomeQuote | undefined, down: OutcomeQuote | undefined, klines: Kline[], now: number, minEdge: number, isSim: boolean, ref: TwapReference = {}): LivePrediction {
  const feeVerified = w.fee.status === 'verified' && w.fee.rate !== undefined;
  const fee_rate = feeVerified ? Number(w.fee.rate) : CRYPTO_FEE_RATE_DOCS;
  const base = { fee_rate, fee_status: (feeVerified ? 'verificada' : 'categoria-docs') as LivePrediction['fee_status'], min_edge: minEdge, computed_at_sec: now };
  const opening = klines.find((k) => k.t === w.start_sec);
  const ptb = w.price_to_beat ?? (opening && now >= w.start_sec + 60 ? opening.open : undefined);
  if (now < w.start_sec) return { ...base, ok: false, error: 'La ventana aún no empieza: no hay price to beat.' };
  if (ptb === undefined) return { ...base, ok: false, error: 'Price to beat aún no disponible.' };
  const ptb_source: LivePrediction['ptb_source'] = w.price_to_beat !== undefined ? (isSim ? 'simulado' : 'gamma-eventMetadata') : 'binance-proxy';
  const closed = klines.filter((k) => k.t + 60 <= now).map((k) => ({ t: k.t, price: k.close, resolution_seconds: 60 }));
  const live = klines.filter((k) => k.t + 60 > now && k.t <= now).pop();
  const r = predictFromSeries({ price_to_beat: ptb, closed, now_sec: now, end_sec: w.end_sec, now_price: live?.close, twap_seconds: twapSecondsOf(w), ...ref });
  if ('error' in r) return { ...base, ok: false, error: r.error };
  const n = (x?: string) => (x !== undefined && x !== '' ? Number(x) : undefined);
  return {
    ...base,
    ok: true,
    output: r.output,
    sigma: r.sigma,
    vol_returns: r.vol_returns,
    price_used: r.price_used,
    price_time_sec: r.price_time,
    ptb_source,
    basis_bps: ref.opening_average && w.price_to_beat ? (ref.opening_average / w.price_to_beat - 1) * 10000 : undefined,
    // Sin vendedores (o compradores) no hay punto medio: vale el mejor precio que queda, no el indicativo, que llega atrasado.
    market_p_up: marketProbUp(n(up?.mid ?? up?.bid ?? up?.ask), n(up?.indicative_price ?? w.up_indicative)),
    recommendation: recommend(r.output, { ask: n(up?.ask) }, { ask: n(down?.ask) }, fee_rate, minEdge),
  };
}

type Raw = Record<string, unknown>;

export interface LiveWindow extends UpDownWindow {
  up?: OutcomeQuote;
  down?: OutcomeQuote;
  books: OrderBook[];
  up_series: PricePoint[];
  underlying: Kline[];
  underlying_last?: { t: number; price: number };
  /** Price to beat expresado en la escala de la referencia (Binance): nivel comparable con `underlying`. */
  reference_to_beat?: number;
  move_bps?: number;
  prediction?: LivePrediction;
}

export interface UpDownLive {
  asset: UpDownAsset;
  asset_label: string;
  interval: UpDownInterval;
  now_sec: number;
  captured_at_utc: string;
  source: string;
  current: LiveWindow | null;
  next: UpDownWindow | null;
  previous: UpDownWindow[];
  stats: { n: number; up: number; down: number };
  reference: { source: 'binance' | 'simulado'; note: string; error?: string };
  errors: string[];
}

export interface BuildUpDownRequest {
  asset: UpDownAsset;
  interval: UpDownInterval;
  from_utc: string;
  to_utc: string;
  max_windows: number;
  with_reference: boolean;
  name?: string;
}

export class UpDownService {
  private cache: Cache;
  constructor(private ctx: ServiceContext, private onProgress?: (done: number, total: number) => void) {
    this.cache = new Cache(ctx);
  }

  private async window(asset: UpDownAsset, interval: UpDownInterval, start: number, now: number): Promise<UpDownWindow | null> {
    const slug = updownSlug(asset, interval, start);
    const end = start + UPDOWN_INTERVALS[interval];
    const ttl = end < now - 120 ? 3600 : start > now ? 30 : 5;
    const r = await this.cache.fetch(`ud:${slug}`, ttl, () => this.ctx.provider.getEventBySlug(slug));
    // Ventanas cerradas sin resolución aún: no cachear tanto tiempo.
    const w = r.data ? normalizeUpDownEvent(r.data as Raw, slug, now) : null;
    if (w && ttl === 3600 && !w.winner) this.ctx.db.run('DELETE FROM http_cache WHERE key LIKE ?', [`%|ud:${slug}`]);
    return w;
  }

  async live(asset: UpDownAsset, interval: UpDownInterval, historyCount = 8, minEdge = 0.03): Promise<UpDownLive> {
    const now = this.ctx.provider.nowSec();
    const len = UPDOWN_INTERVALS[interval];
    const start = windowStartFor(now, interval);
    const errors: string[] = [];
    const isSim = this.ctx.provider.source === 'fixture-simulado';
    const safe = async <T>(label: string, p: Promise<T>): Promise<T | null> => {
      try {
        return await p;
      } catch (e) {
        errors.push(`${label}: ${(e as Error).message}`);
        return null;
      }
    };

    const cur = await this.window(asset, interval, start, now); // errores de red aquí se propagan (pantalla sin conexión)
    const next = await safe('ventana siguiente', this.window(asset, interval, start + len, now));
    const previous: UpDownWindow[] = [];
    for (let i = 1; i <= historyCount; i++) {
      const w = await safe(`ventana -${i}`, this.window(asset, interval, start - i * len, now));
      if (w) previous.push(w);
    }

    let current: LiveWindow | null = null;
    let refError: string | undefined;
    let twap: TwapReference = {};
    if (cur) {
      current = { ...cur, books: [], up_series: [], underlying: [] };
      const toks = [cur.up_token_id, cur.down_token_id].filter(Boolean) as string[];
      if (toks.length === 2 && cur.status === 'abierta') {
        const br = await safe('libro', this.cache.fetch(`udbooks:${toks.join(',')}`, 4, () => this.ctx.provider.getBooks(toks)));
        if (br) {
          current.books = (br.data as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), br.fetched_at_utc, isSim ? 'fixture-simulado' : 'clob'));
          current.up = applyBook({ outcome_token_id: toks[0]!, outcome_label: 'Up', indicative_price: cur.up_indicative }, current.books.find((b) => b.token_id === toks[0]));
          current.down = applyBook({ outcome_token_id: toks[1]!, outcome_label: 'Down', indicative_price: cur.down_indicative }, current.books.find((b) => b.token_id === toks[1]));
        }
      }
      if (cur.up_token_id) {
        const hr = await safe('histórico del token', this.cache.fetch(`udhist:${cur.up_token_id}`, 15, () => this.ctx.provider.getPriceHistoryRange(cur.up_token_id!, cur.start_sec - 300, Math.min(now, cur.end_sec), 60)));
        if (hr) current.up_series = normalizePriceHistory(hr.data as Raw).points;
      }
      try {
        const kr = await this.cache.fetch(`udref:${asset}:${cur.start_sec}`, 5, () => this.ctx.provider.getReferenceKlines(asset, cur.start_sec - 3660, Math.min(now, cur.end_sec)));
        current.underlying = kr.data as Kline[];
        // El promedio de inicio ya no cambia pasados unos segundos; el tramo final crece cada segundo.
        twap = await loadTwapReference(this.ctx.provider, cur, now, async (a, b) => {
          const ttl = b <= now - 10 ? 3600 : 2;
          const r = await this.cache.fetch(`udsec:${asset}:${a}${ttl === 2 ? ':parcial' : ''}`, ttl, () => this.ctx.provider.getReferenceSeconds(asset, a, b));
          return r.data as SecondPrice[];
        });
        current.reference_to_beat = twapSecondsOf(cur) > 0 ? twap.opening_average : cur.price_to_beat;
        const last = current.underlying[current.underlying.length - 1];
        if (last) {
          current.underlying_last = { t: last.t + 60, price: last.close };
          if (current.reference_to_beat) current.move_bps = (last.close / current.reference_to_beat - 1) * 10000;
        }
      } catch (e) {
        refError = (e as Error).message;
      }
      current.prediction = refError
        ? { ok: false, error: `Sin referencia del subyacente: ${refError}`, fee_rate: CRYPTO_FEE_RATE_DOCS, fee_status: 'categoria-docs', min_edge: minEdge, computed_at_sec: now }
        : computePrediction(cur, current.up, current.down, current.underlying, now, minEdge, isSim, twap);
      // Para los gráficos basta la ventana (los 60 min previos sólo sirven para la volatilidad).
      current.underlying = current.underlying.filter((k) => k.t >= cur.start_sec - 600);
    }

    const resolved = previous.filter((w) => w.winner);
    return {
      asset,
      asset_label: ASSET_LABEL[asset],
      interval,
      now_sec: now,
      captured_at_utc: nowIso(this.ctx),
      source: this.ctx.provider.source,
      current,
      next,
      previous,
      stats: { n: resolved.length, up: resolved.filter((w) => w.winner === 'Up').length, down: resolved.filter((w) => w.winner === 'Down').length },
      reference: {
        source: isSim ? 'simulado' : 'binance',
        note: isSim ? 'Subyacente SIMULADO.' : 'Referencia: velas de 1 min de Binance (cierre de vela). NO es la fuente de resolución (TWAP de Chainlink).',
        error: refError,
      },
      errors,
    };
  }

  /** Dataset histórico de ventanas Up/Down resueltas (para backtesting). */
  async buildDataset(req: BuildUpDownRequest) {
    const now = this.ctx.provider.nowSec();
    const len = UPDOWN_INTERVALS[req.interval];
    const from = Math.floor(Date.parse(req.from_utc) / 1000);
    const to = Math.min(Math.floor(Date.parse(req.to_utc) / 1000), now - len - 60);
    if (!(from < to)) throw new Error('Rango de fechas inválido (o aún no hay ventanas cerradas en ese rango).');
    const starts: number[] = [];
    for (let s = windowStartFor(to, req.interval) - len; s >= from && starts.length < Math.min(req.max_windows, 1000); s -= len) starts.push(s);
    if (!starts.length) throw new Error('No hay ventanas en el rango.');
    starts.reverse();
    const capturedAt = nowIso(this.ctx);
    const skipped: { market_id: string; reason: string }[] = [];

    // Subyacente en bloque (una sola descarga paginada para todo el rango).
    let klines: Kline[] = [];
    let refErr: string | undefined;
    if (req.with_reference) {
      try {
        klines = await this.ctx.provider.getReferenceKlines(req.asset, starts[0]! - 3660, starts[starts.length - 1]! + len);
      } catch (e) {
        refErr = (e as Error).message;
      }
    }
    // Precios por segundo de los promedios de inicio y cierre. El cierre de una ventana es el inicio de la siguiente.
    const minuteCache = new Map<number, SecondPrice[]>();
    const seconds: SecondsFetcher = async (a, b) => {
      const hit = minuteCache.get(a);
      if (hit) return hit;
      const r = await this.ctx.provider.getReferenceSeconds(req.asset, a, b);
      if (minuteCache.size > 4) minuteCache.delete(minuteCache.keys().next().value!);
      minuteCache.set(a, r);
      return r;
    };
    let noTwap = 0;
    const markets: DatasetMarket[] = [];
    let i = 0;
    for (const s of starts) {
      this.onProgress?.(++i, starts.length);
      const slug = updownSlug(req.asset, req.interval, s);
      let ev: Raw | null;
      try {
        ev = await this.ctx.provider.getEventBySlug(slug);
      } catch (e) {
        skipped.push({ market_id: slug, reason: `error de red: ${(e as Error).message}` });
        continue;
      }
      if (!ev) { skipped.push({ market_id: slug, reason: 'ventana no publicada por la fuente' }); continue; }
      const w = normalizeUpDownEvent(ev, slug, now);
      if (!w || !w.up_token_id || !w.down_token_id) { skipped.push({ market_id: slug, reason: 'tokens Up/Down no identificables' }); continue; }
      if (!w.winner) { skipped.push({ market_id: slug, reason: 'sin resolución 1/0 en la fuente' }); continue; }
      // Retención documentada: 1 min ≥ 7 días; 5 min ≥ 60 días.
      const bucket = w.end_sec > now - 7 * 86400 ? 60 : 300;
      const series: Record<string, PricePoint[]> = {};
      let histErr = false;
      for (const tok of [w.up_token_id, w.down_token_id]) {
        try {
          const pts = normalizePriceHistory((await this.ctx.provider.getPriceHistoryRange(tok, w.start_sec - 600, w.end_sec, bucket)) as Raw).points;
          // resolution_seconds = 0 ⇒ último tick y punto de LIQUIDACIÓN (0/1 = resultado), que puede llevar una hora
          // anterior al cierre: se descartan para no filtrar el resultado. El resto es el precio al INICIO del bucket
          // (comprobado contra la API real, ver docs/API_SOURCES.md) ⇒ observado y disponible en t.
          series[tok] = pts.filter((p) => p.resolution_seconds > 0).map((p) => ({ ...p, resolution_seconds: 0 }));
        } catch {
          histErr = true;
        }
      }
      if (histErr) { skipped.push({ market_id: slug, reason: 'histórico de precios no disponible' }); continue; }
      const under = klines.filter((k) => k.t >= w.start_sec - 3660 && k.t < w.end_sec).map((k) => ({ t: k.t, price: k.close, resolution_seconds: 60 }));
      const openK = klines.find((k) => k.t === w.start_sec);
      const isSim = this.ctx.provider.source === 'fixture-simulado';
      const ptbSource = w.price_to_beat !== undefined ? (isSim ? 'simulado' : 'gamma-eventMetadata') : openK ? 'binance-proxy' : 'ausente';
      let twap: TwapReference = {};
      if (under.length) {
        try {
          twap = await loadTwapReference(this.ctx.provider, w, w.end_sec, seconds);
        } catch { /* se declara abajo: la ventana queda sin promedio y el modelo la excluye */ }
        if (twapSecondsOf(w) > 0 && twap.opening_average === undefined) noTwap++;
      }
      const closedTime = (Array.isArray(ev.markets) ? (ev.markets as Raw[])[0]?.closedTime : undefined) as string | undefined;
      markets.push({
        market_id: w.market_id || slug,
        question: w.title,
        category: 'Crypto',
        start_at_utc: w.start_utc,
        close_at_utc: w.end_utc,
        resolved_at_utc: closedTime && !Number.isNaN(Date.parse(closedTime)) ? new Date(closedTime).toISOString() : w.end_utc,
        rules_captured_at_utc: capturedAt,
        reference: {
          kind: 'updown',
          asset: req.asset,
          interval: req.interval,
          price_to_beat: w.price_to_beat ?? openK?.open,
          price_to_beat_source: ptbSource,
          twap_seconds: twapSecondsOf(w),
          opening_average: twap.opening_average,
          final_seconds: twap.final_seconds?.map((p) => ({ t: p.t, price: p.price, resolution_seconds: 1 })),
          final_price: w.final_price,
          underlying: under.length ? { source: isSim ? 'simulado' : 'binance', series: under } : undefined,
        },
        outcomes: [
          { token_id: w.up_token_id, label: 'Up', series: series[w.up_token_id] ?? [] },
          { token_id: w.down_token_id, label: 'Down', series: series[w.down_token_id] ?? [] },
        ],
        resolution: { kind: 'token', winner_token_id: w.winner === 'Up' ? w.up_token_id : w.down_token_id },
      });
    }
    const ds: Dataset = {
      name: req.name?.trim() || `${ASSET_LABEL[req.asset]} Up/Down ${req.interval} · ${new Date(starts[0]! * 1000).toISOString().slice(0, 16)} → ${new Date((starts[starts.length - 1]! + len) * 1000).toISOString().slice(0, 16)} UTC`,
      source: this.ctx.provider.source === 'fixture-simulado' ? 'fixture-simulado' : 'api-publica',
      created_at_utc: capturedAt,
      notes: [
        `Up/Down ${req.asset.toUpperCase()} ${req.interval}: ${starts.length} ventanas pedidas, ${markets.length} incluidas.`,
        'Histórico de tokens: data-api /v2/prices-history (start/end, buckets de 60 s si la ventana es de los últimos 7 días; 300 s si es más antigua).',
        req.with_reference ? (refErr ? `Subyacente NO disponible: ${refErr}` : 'Subyacente: velas de 1 min (referencia, no fuente de resolución).') : 'Sin subyacente.',
        ...(noTwap ? [`${noTwap} ventana(s) sin precios por segundo de la referencia: el modelo no las evalúa.`] : []),
        ...(skipped.length ? [`Omitidas: ${Object.entries(skipped.reduce<Record<string, number>>((a, s) => ({ ...a, [s.reason]: (a[s.reason] ?? 0) + 1 }), {})).map(([k, v]) => `${v} × ${k}`).join('; ')}.`] : []),
      ],
      markets,
    };
    const id = this.ctx.newId();
    this.ctx.db.run('INSERT INTO datasets(id, name, source, content_hash, market_count, payload, created_at_utc) VALUES (?,?,?,?,?,?,?)', [
      id, ds.name, ds.source, datasetHash(ds), markets.length, JSON.stringify(ds), capturedAt,
    ]);
    return { id, market_count: markets.length, skipped, notes: ds.notes };
  }
}
