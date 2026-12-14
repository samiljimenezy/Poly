/**
 * Backtesting honesto y reproducible.
 *  - Estrategia declarada ANTES de evaluar (objeto Strategy, con hash).
 *  - Vista "punto en el tiempo": un punto de precio con inicio de bucket t y duración r sólo está
 *    disponible en t + r. La señal nunca ve datos disponibles después del instante de decisión;
 *    cualquier intento de leerlos lanza LookaheadError y el mercado se excluye con motivo.
 *  - Sin libro histórico: el precio de entrada es el último precio histórico disponible + deslizamiento
 *    declarado. Toda corrida se marca como APROXIMADA.
 *  - Determinista: misma estrategia + mismo dataset + misma semilla ⇒ mismo result_hash.
 */
import crypto from 'node:crypto';
import Decimal from 'decimal.js';
import { Dec, round5, takerFee } from '../analytics/engine';
import { mulberry32 } from '../shared/rng';
import { predictFromSeries, recommend, UPDOWN_MODEL_VERSION } from '../analytics/updownModel';
import { calibration, type CalibrationReport } from '../domain/journal';
import type { PricePoint } from '../shared/contracts';

export const ENGINE_VERSION = 'poly-backtest-1.4.0';
/** Segundos tras el inicio de ventana en que se considera publicado el price to beat (conservador). */
export const PTB_AVAILABLE_AFTER_SECONDS = 10;
/**
 * Up/Down: antigüedad máxima (s) del precio del token en la decisión. En ventanas de minutos, comprar a un precio
 * de hace 60 s inventa ganancias: si no hay precio del momento, la ventana se excluye.
 */
export const UPDOWN_MAX_PRICE_AGE_SECONDS = 5;

export interface DatasetOutcome {
  token_id: string;
  label: string;
  series: PricePoint[];
}

export interface UpDownReference {
  kind: 'updown';
  asset: string;
  interval: string;
  price_to_beat?: number;
  price_to_beat_source: 'gamma-eventMetadata' | 'binance-proxy' | 'simulado' | 'ausente';
  final_price?: number;
  /** Duración del TWAP de resolución (s). */
  twap_seconds?: number;
  /** Promedio del subyacente en los twap_seconds previos al inicio: price to beat en la escala de la referencia. */
  opening_average?: number;
  /** Subyacente por segundo en el tramo final (disponible en t + 1). */
  final_seconds?: PricePoint[];
  /** Subyacente (velas 1 min: t = inicio, price = cierre, disponible en t + 60). Aproximación, no fuente de resolución. */
  underlying?: { source: 'binance' | 'simulado'; series: PricePoint[] };
}

export interface DatasetMarket {
  market_id: string;
  question: string;
  category?: string;
  /** Inicio de la ventana (mercados Up/Down). */
  start_at_utc?: string;
  reference?: UpDownReference;
  close_at_utc: string;
  /** Momento en que la resolución pasó a ser conocida (closedTime o equivalente). */
  resolved_at_utc: string;
  rules_captured_at_utc: string;
  outcomes: DatasetOutcome[];
  resolution: { kind: 'token' | '50-50' | 'unknown'; winner_token_id?: string };
}

export interface Dataset {
  name: string;
  source: 'fixture-simulado' | 'api-publica';
  created_at_utc: string;
  notes: string[];
  markets: DatasetMarket[];
}

export type OutcomePick = 'YES' | 'NO' | 'favorite' | 'underdog';

export type Signal =
  | { kind: 'price_band'; outcome: OutcomePick; min_price: number; max_price: number }
  | { kind: 'momentum'; outcome: 'YES' | 'NO'; lookback_hours: number; min_change: number }
  /** Up/Down: movimiento del subyacente desde el price to beat hasta la decisión. follow = comprar el lado del movimiento. */
  | { kind: 'underlying_move'; direction: 'follow' | 'fade'; min_move_bps: number; max_entry_price: number; ptb_policy: 'official_only' | 'allow_proxy' }
  /** Up/Down: el modelo de POLY predice P(Up) y opera sólo si la ventaja tras comisión ≥ min_edge. */
  | { kind: 'model'; min_edge: number; ptb_policy: 'official_only' | 'allow_proxy' };

export type DecisionRule =
  | { rule: 'hours_before_close'; hours: number }
  | { rule: 'seconds_after_start'; seconds: number }
  | { rule: 'seconds_before_close'; seconds: number };

export interface Strategy {
  name: string;
  version: string;
  universe: { categories: string[]; min_points_before_decision: number; max_staleness_hours: number; exclude_extreme_prices: boolean };
  decision: DecisionRule;
  signal: Signal;
  sizing: { stake: string };
  costs: { fee_rate: string; slippage: string };
  split: { evaluation_start_utc: string };
  seed: number;
  /** Opcional: simulación de una cuenta con capital (dinero ficticio). */
  capital?: { initial: string; mode: 'fixed' | 'percent'; percent: number };
}

export class LookaheadError extends Error {
  constructor(public requestedTs: number, public decisionTs: number) {
    super(`Uso de información futura: se pidió t=${requestedTs} con decisión en t=${decisionTs}`);
    this.name = 'LookaheadError';
  }
}

export const availableAt = (p: PricePoint) => p.t + p.resolution_seconds;

/** Serie vista desde el instante de decisión. No expone datos posteriores. */
export class PointInTimeSeries {
  private visible: PricePoint[];
  public hiddenFuturePoints: number;
  constructor(series: PricePoint[], public readonly decisionTs: number) {
    const sorted = [...series].sort((a, b) => availableAt(a) - availableAt(b) || a.t - b.t);
    this.visible = sorted.filter((p) => availableAt(p) <= decisionTs);
    this.hiddenFuturePoints = sorted.length - this.visible.length;
  }
  get length() {
    return this.visible.length;
  }
  /** Último precio disponible en `ts` (≤ decisión). */
  at(ts: number): PricePoint | undefined {
    if (ts > this.decisionTs) throw new LookaheadError(ts, this.decisionTs);
    let best: PricePoint | undefined;
    for (const p of this.visible) if (availableAt(p) <= ts) best = p;
    return best;
  }
  latest(): PricePoint | undefined {
    return this.at(this.decisionTs);
  }
  /** Copia de los puntos visibles en la decisión. */
  points(): PricePoint[] {
    return this.visible.slice();
  }
}

export interface Trade {
  market_id: string;
  question: string;
  segment: 'desarrollo' | 'evaluacion';
  decision_at_utc: string;
  data_used_until_utc: string;
  outcome_label: string;
  token_id: string;
  observed_price: string;
  entry_price: string;
  shares: string;
  fee: string;
  cost: string;
  resolution: string;
  payout: string;
  pnl: string;
  resolved_at_utc: string;
}

export interface Exclusion {
  market_id: string;
  reason: string;
}

export interface SegmentMetrics {
  n: number;
  total_cost: string;
  pnl: string;
  roi: string | null;
  hit_rate: number | null;
  max_drawdown: string;
  brier_entry_price: number | null;
  avg_entry_price: number | null;
}

export interface BacktestReport {
  engine_version: string;
  strategy_hash: string;
  dataset_hash: string;
  dataset_name: string;
  dataset_source: string;
  seed: number;
  approximate: true;
  coverage: {
    markets_total: number;
    in_universe: number;
    traded: number;
    no_signal: number;
    excluded: number;
    excluded_by_reason: Record<string, number>;
    hidden_future_points: number;
    rules_captured_after_decision: number;
    period_from_utc?: string;
    period_to_utc?: string;
  };
  segments: { desarrollo: SegmentMetrics; evaluacion: SegmentMetrics; total: SegmentMetrics };
  benchmarks: { name: string; description: string; metrics: SegmentMetrics }[];
  sensitivity: { fee_multiplier: string; slippage: string; pnl: string; roi: string | null; n: number }[];
  capital?: CapitalReport;
  /** Sólo con señal 'model': calidad de la predicción en TODAS las ventanas evaluadas (opere o no). */
  model_eval?: ModelEvaluation;
  equity: { t: string; cum_pnl: string }[];
  trades: Trade[];
  exclusions: Exclusion[];
  warnings: string[];
  limitations: string[];
  result_hash: string;
}

function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
export const strategyHash = (s: Strategy) => sha256(canon(s));
export const datasetHash = (d: Dataset) => sha256(canon({ markets: [...d.markets].sort((a, b) => a.market_id.localeCompare(b.market_id)) }));

const isYes = (l: string) => /^(yes|sí|si|up)$/i.test(l.trim());
const isNo = (l: string) => /^(no|down)$/i.test(l.trim());

export function decisionTime(m: DatasetMarket, d: DecisionRule): number | null {
  const close = Date.parse(m.close_at_utc) / 1000;
  if (d.rule === 'hours_before_close') return close - d.hours * 3600;
  if (d.rule === 'seconds_before_close') return close - d.seconds;
  if (!m.start_at_utc) return null;
  return Date.parse(m.start_at_utc) / 1000 + d.seconds;
}

export function describeDecision(d: DecisionRule): string {
  if (d.rule === 'hours_before_close') return `${d.hours} h antes del cierre programado`;
  if (d.rule === 'seconds_before_close') return `${d.seconds} s antes del cierre de la ventana`;
  return `${d.seconds} s después del inicio de la ventana`;
}

const STALE_PRICE_REASON = `precio del mercado con más de ${UPDOWN_MAX_PRICE_AGE_SECONDS} s de antigüedad en la decisión`;

/** Nivel a superar en la escala del subyacente: con TWAP, el promedio de inicio de la MISMA fuente; sin TWAP, el price to beat. */
const comparableToBeat = (ref: UpDownReference) => ((ref.twap_seconds ?? 60) > 0 ? ref.opening_average : ref.price_to_beat);

type View = { o: DatasetOutcome; v: PointInTimeSeries };
interface ModelEval { market_id: string; p_up: number; market_p_up: number | null; outcome: number }
interface PickCtx { m: DatasetMarket; decisionTs: number; underlying?: PointInTimeSeries; feeRate: number; slippage: number; evals?: ModelEval[] }
type Pick = (views: View[], rnd: () => number, c: PickCtx) => View | null | 'no_signal' | { exclude: string };

interface RunCtx {
  feeRate: Decimal;
  slippage: Decimal;
  pick?: Pick;
  evals?: ModelEval[];
}

/** Ejecuta la estrategia. `override` permite referencias (benchmarks) y sensibilidad con el mismo motor. */
function simulate(ds: Dataset, st: Strategy, ctx: RunCtx) {
  const trades: Trade[] = [];
  const exclusions: Exclusion[] = [];
  let noSignal = 0;
  let inUniverse = 0;
  let hidden = 0;
  let rulesAfter = 0;
  const rnd = mulberry32(st.seed);
  const markets = [...ds.markets].sort((a, b) => a.market_id.localeCompare(b.market_id));
  const evalStart = Date.parse(st.split.evaluation_start_utc) / 1000;

  for (const m of markets) {
    if (st.universe.categories.length && !st.universe.categories.includes(m.category ?? '')) continue;
    inUniverse++;
    const closeTs = Date.parse(m.close_at_utc) / 1000;
    const resolvedTs = Date.parse(m.resolved_at_utc) / 1000;
    const decisionTs = decisionTime(m, st.decision);
    if (decisionTs === null) { exclusions.push({ market_id: m.market_id, reason: 'regla de decisión requiere inicio de ventana' }); continue; }
    if (!Number.isFinite(decisionTs)) { exclusions.push({ market_id: m.market_id, reason: 'fecha de cierre no válida' }); continue; }
    if (decisionTs >= closeTs || (m.start_at_utc && decisionTs < Date.parse(m.start_at_utc) / 1000 && st.decision.rule !== 'hours_before_close')) {
      exclusions.push({ market_id: m.market_id, reason: 'instante de decisión fuera de la ventana' });
      continue;
    }
    if (m.resolution.kind === 'unknown') { exclusions.push({ market_id: m.market_id, reason: 'resolución no determinable' }); continue; }
    if (Number.isFinite(resolvedTs) && resolvedTs <= decisionTs) { exclusions.push({ market_id: m.market_id, reason: 'resuelto antes del instante de decisión' }); continue; }
    if (Date.parse(m.rules_captured_at_utc) / 1000 > decisionTs) rulesAfter++;
    const views = m.outcomes.map((o) => ({ o, v: new PointInTimeSeries(o.series, decisionTs) }));
    const underlying = m.reference?.underlying ? new PointInTimeSeries(m.reference.underlying.series, decisionTs) : undefined;
    hidden += views.reduce((a, x) => a + x.v.hiddenFuturePoints, 0) + (underlying?.hiddenFuturePoints ?? 0);
    if (views.length < 2) { exclusions.push({ market_id: m.market_id, reason: 'mercado sin dos resultados' }); continue; }
    if (views.some((x) => x.v.length < st.universe.min_points_before_decision)) { exclusions.push({ market_id: m.market_id, reason: 'datos insuficientes antes de la decisión' }); continue; }
    const stale = views.some((x) => {
      const l = x.v.latest();
      return !l || decisionTs - availableAt(l) > st.universe.max_staleness_hours * 3600;
    });
    if (stale) { exclusions.push({ market_id: m.market_id, reason: 'último dato demasiado antiguo' }); continue; }
    if (m.reference?.kind === 'updown' && views.some((x) => decisionTs - x.v.latest()!.t > UPDOWN_MAX_PRICE_AGE_SECONDS)) {
      exclusions.push({ market_id: m.market_id, reason: STALE_PRICE_REASON });
      continue;
    }
    if (st.universe.exclude_extreme_prices && views.some((x) => { const p = x.v.latest()!.price; return p <= 0.02 || p >= 0.98; })) {
      exclusions.push({ market_id: m.market_id, reason: 'precio extremo (mercado prácticamente decidido)' });
      continue;
    }

    let chosen: View | null | 'no_signal' | { exclude: string };
    try {
      chosen = (ctx.pick ?? defaultPick(st.signal, st.universe.max_staleness_hours))(views, rnd, { m, decisionTs, underlying, feeRate: ctx.feeRate.toNumber(), slippage: ctx.slippage.toNumber(), evals: ctx.evals });
    } catch (e) {
      if (e instanceof LookaheadError) { exclusions.push({ market_id: m.market_id, reason: 'intento de uso de información futura (bloqueado)' }); continue; }
      throw e;
    }
    if (chosen === 'no_signal') { noSignal++; continue; }
    if (chosen === null) { exclusions.push({ market_id: m.market_id, reason: 'sin resultado YES/NO (Up/Down) identificable' }); continue; }
    if ('exclude' in chosen) { exclusions.push({ market_id: m.market_id, reason: chosen.exclude }); continue; }

    const last = chosen.v.latest()!;
    const observed = new Dec(last.price);
    const entry = observed.plus(ctx.slippage);
    if (entry.lte(0) || entry.gte(1)) { exclusions.push({ market_id: m.market_id, reason: 'precio fuera de rango tras deslizamiento' }); continue; }
    const stake = new Dec(st.sizing.stake);
    const shares = stake.div(entry);
    const fee = round5(takerFee(shares, entry, ctx.feeRate));
    const cost = stake.plus(fee);
    let payout: Decimal;
    let resolution: string;
    if (m.resolution.kind === '50-50') { payout = shares.mul('0.5'); resolution = '50-50'; }
    else if (m.resolution.winner_token_id === chosen.o.token_id) { payout = shares; resolution = 'gana'; }
    else { payout = new Dec(0); resolution = 'pierde'; }
    trades.push({
      market_id: m.market_id,
      question: m.question,
      segment: decisionTs >= evalStart ? 'evaluacion' : 'desarrollo',
      decision_at_utc: new Date(decisionTs * 1000).toISOString(),
      data_used_until_utc: new Date(availableAt(last) * 1000).toISOString(),
      outcome_label: chosen.o.label,
      token_id: chosen.o.token_id,
      observed_price: observed.toFixed(),
      entry_price: entry.toFixed(),
      shares: shares.toDecimalPlaces(6).toFixed(),
      fee: fee.toFixed(),
      cost: cost.toDecimalPlaces(6).toFixed(),
      resolution,
      payout: payout.toDecimalPlaces(6).toFixed(),
      pnl: payout.minus(cost).toDecimalPlaces(6).toFixed(),
      resolved_at_utc: m.resolved_at_utc,
    });
  }
  return { trades, exclusions, noSignal, inUniverse, hidden, rulesAfter };
}

function selectOutcome(views: View[], pick: OutcomePick) {
  if (pick === 'YES') return views.find((x) => isYes(x.o.label)) ?? null;
  if (pick === 'NO') return views.find((x) => isNo(x.o.label)) ?? null;
  const sorted = [...views].sort((a, b) => b.v.latest()!.price - a.v.latest()!.price || a.o.token_id.localeCompare(b.o.token_id));
  return pick === 'favorite' ? sorted[0]! : sorted[sorted.length - 1]!;
}

function defaultPick(sig: Signal, maxStaleHours: number): Pick {
  return (views, _rnd, c) => {
    if (sig.kind === 'model') {
      const ref = c.m.reference;
      if (!ref || !c.m.start_at_utc) return { exclude: 'sin datos Up/Down (inicio/price to beat)' };
      if (ref.price_to_beat === undefined) return { exclude: 'price to beat ausente' };
      if (ref.price_to_beat_source === 'binance-proxy' && sig.ptb_policy === 'official_only') return { exclude: 'price to beat sólo aproximado (política: oficial)' };
      const start = Date.parse(c.m.start_at_utc) / 1000;
      if (c.decisionTs < start + PTB_AVAILABLE_AFTER_SECONDS) return { exclude: 'price to beat aún no publicado en la decisión' };
      if (!c.underlying) return { exclude: 'sin serie del subyacente' };
      const u = c.underlying.latest();
      if (!u || c.decisionTs - availableAt(u) > maxStaleHours * 3600) return { exclude: 'subyacente sin dato reciente' };
      const pred = predictFromSeries({ price_to_beat: ref.price_to_beat, closed: c.underlying.points(), now_sec: c.decisionTs, end_sec: Date.parse(c.m.close_at_utc) / 1000, twap_seconds: ref.twap_seconds ?? 60, opening_average: ref.opening_average, final_seconds: new PointInTimeSeries(ref.final_seconds ?? [], c.decisionTs).points() });
      if ('error' in pred) return { exclude: `modelo: ${pred.error}` };
      const upV = views.find((x) => isYes(x.o.label));
      const downV = views.find((x) => isNo(x.o.label));
      if (!upV || !downV) return null;
      const upPx = upV.v.latest()!.price;
      const downPx = downV.v.latest()!.price;
      const winner = c.m.resolution.kind === 'token' ? c.m.resolution.winner_token_id : undefined;
      c.evals?.push({ market_id: c.m.market_id, p_up: pred.output.p_up, market_p_up: upPx > 0 && upPx < 1 ? upPx : null, outcome: winner === upV.o.token_id ? 1 : c.m.resolution.kind === '50-50' ? 0.5 : 0 });
      const rec = recommend(pred.output, { ask: upPx + c.slippage }, { ask: downPx + c.slippage }, c.feeRate, sig.min_edge);
      if (rec.action === 'none') return 'no_signal';
      return rec.action === 'up' ? upV : downV;
    }
    if (sig.kind === 'underlying_move') {
      const ref = c.m.reference;
      if (!ref || !c.m.start_at_utc) return { exclude: 'sin datos Up/Down (inicio/price to beat)' };
      if (ref.price_to_beat === undefined) return { exclude: 'price to beat ausente' };
      if (ref.price_to_beat_source === 'binance-proxy' && sig.ptb_policy === 'official_only') return { exclude: 'price to beat sólo aproximado (política: oficial)' };
      const start = Date.parse(c.m.start_at_utc) / 1000;
      if (c.decisionTs < start + PTB_AVAILABLE_AFTER_SECONDS) return { exclude: 'price to beat aún no publicado en la decisión' };
      if (!c.underlying) return { exclude: 'sin serie del subyacente' };
      const u = c.underlying.latest();
      if (!u || c.decisionTs - availableAt(u) > maxStaleHours * 3600) return { exclude: 'subyacente sin dato reciente' };
      if (availableAt(u) <= start) return { exclude: 'aún no hay velas del subyacente dentro de la ventana' };
      const toBeat = comparableToBeat(ref);
      if (toBeat === undefined) return { exclude: 'sin promedio de la referencia al inicio (reconstruye el dataset)' };
      const moveBps = (u.price / toBeat - 1) * 10000;
      if (Math.abs(moveBps) < sig.min_move_bps) return 'no_signal';
      const upSide = moveBps > 0 ? sig.direction === 'follow' : sig.direction === 'fade';
      const x = selectOutcome(views, upSide ? 'YES' : 'NO');
      if (!x) return null;
      return x.v.latest()!.price <= sig.max_entry_price ? x : 'no_signal';
    }
    if (sig.kind === 'price_band') {
      const x = selectOutcome(views, sig.outcome);
      if (!x) return null;
      const p = x.v.latest()!.price;
      return p >= sig.min_price && p <= sig.max_price ? x : 'no_signal';
    }
    const x = selectOutcome(views, sig.outcome);
    if (!x) return null;
    const now = x.v.latest()!;
    const before = x.v.at(x.v.decisionTs - sig.lookback_hours * 3600);
    if (!before) return 'no_signal';
    return now.price - before.price >= sig.min_change ? x : 'no_signal';
  };
}

export function metrics(trades: Trade[]): SegmentMetrics {
  if (trades.length === 0) return { n: 0, total_cost: '0', pnl: '0', roi: null, hit_rate: null, max_drawdown: '0', brier_entry_price: null, avg_entry_price: null };
  const ordered = [...trades].sort((a, b) => a.resolved_at_utc.localeCompare(b.resolved_at_utc) || a.market_id.localeCompare(b.market_id));
  let cum = new Dec(0);
  let peak = new Dec(0);
  let mdd = new Dec(0);
  for (const t of ordered) {
    cum = cum.plus(t.pnl);
    if (cum.gt(peak)) peak = cum;
    const dd = peak.minus(cum);
    if (dd.gt(mdd)) mdd = dd;
  }
  const cost = trades.reduce((a, t) => a.plus(t.cost), new Dec(0));
  const wins = trades.filter((t) => t.resolution === 'gana').length;
  const outcomeVal = (t: Trade) => (t.resolution === 'gana' ? 1 : t.resolution === '50-50' ? 0.5 : 0);
  const brier = trades.reduce((a, t) => a + (Number(t.observed_price) - outcomeVal(t)) ** 2, 0) / trades.length;
  return {
    n: trades.length,
    total_cost: cost.toDecimalPlaces(2).toFixed(),
    pnl: cum.toDecimalPlaces(2).toFixed(),
    roi: cost.gt(0) ? cum.div(cost).toDecimalPlaces(6).toFixed() : null,
    hit_rate: wins / trades.length,
    max_drawdown: mdd.toDecimalPlaces(2).toFixed(),
    brier_entry_price: Number(brier.toFixed(6)),
    avg_entry_price: Number((trades.reduce((a, t) => a + Number(t.entry_price), 0) / trades.length).toFixed(6)),
  };
}

export function validateStrategy(st: Strategy): string[] {
  const e: string[] = [];
  if (!st.name.trim()) e.push('La estrategia necesita nombre.');
  if (st.decision.rule === 'hours_before_close' && !(st.decision.hours > 0 && st.decision.hours <= 24 * 365)) e.push('Horas antes del cierre: entre 0 y 8760.');
  if (st.decision.rule !== 'hours_before_close' && !(st.decision.seconds > 0 && st.decision.seconds <= 86400)) e.push('Segundos de decisión: entre 1 y 86400.');
  if (st.signal.kind === 'model' && !(st.signal.min_edge >= 0 && st.signal.min_edge < 1)) e.push('Ventaja mínima entre 0 y 1.');
  if (st.signal.kind === 'underlying_move' && !(st.signal.min_move_bps >= 0 && st.signal.max_entry_price > 0 && st.signal.max_entry_price < 1)) e.push('Movimiento mínimo ≥ 0 y precio máximo de entrada entre 0 y 1.');
  if (st.signal.kind === 'price_band' && !(st.signal.min_price >= 0 && st.signal.max_price <= 1 && st.signal.min_price < st.signal.max_price)) e.push('Banda de precio inválida (0 ≤ mín < máx ≤ 1).');
  if (st.signal.kind === 'momentum' && !(st.signal.lookback_hours > 0)) e.push('Ventana de momentum debe ser > 0 horas.');
  for (const [k, v] of [['Importe', st.sizing.stake], ['Comisión', st.costs.fee_rate], ['Deslizamiento', st.costs.slippage]] as const) {
    if (!/^\d+(\.\d+)?$/.test(v)) e.push(`${k}: número decimal no negativo requerido.`);
  }
  if (Number(st.sizing.stake) <= 0) e.push('Importe por operación debe ser > 0.');
  if (Number(st.costs.slippage) > 0.2) e.push('Deslizamiento máximo 0,2.');
  if (Number.isNaN(Date.parse(st.split.evaluation_start_utc))) e.push('Fecha de inicio de evaluación inválida.');
  if (!Number.isInteger(st.seed)) e.push('La semilla debe ser un entero.');
  if (st.capital) {
    if (!/^\d+(\.\d+)?$/.test(st.capital.initial) || Number(st.capital.initial) <= 0) e.push('Capital inicial: número > 0.');
    if (st.capital.mode === 'percent' && !(st.capital.percent > 0 && st.capital.percent <= 100)) e.push('Porcentaje por operación entre 0 y 100.');
  }
  return e;
}

export function runBacktest(ds: Dataset, st: Strategy): BacktestReport {
  const errs = validateStrategy(st);
  if (errs.length) throw new Error(errs.join(' '));
  const feeRate = new Dec(st.costs.fee_rate);
  const slippage = new Dec(st.costs.slippage);
  const evals: ModelEval[] = [];
  const main = simulate(ds, st, { feeRate, slippage, evals });
  const byReason: Record<string, number> = {};
  for (const x of main.exclusions) byReason[x.reason] = (byReason[x.reason] ?? 0) + 1;

  const dev = main.trades.filter((t) => t.segment === 'desarrollo');
  const evl = main.trades.filter((t) => t.segment === 'evaluacion');

  const fav = simulate(ds, st, { feeRate, slippage, pick: (v) => selectOutcome(v, 'favorite') });
  const always = simulate(ds, st, { feeRate, slippage, pick: (v) => selectOutcome(v, 'YES') });
  const rand = simulate(ds, st, { feeRate, slippage, pick: (v, r) => v[Math.floor(r() * v.length)] ?? null });

  const sensitivity: BacktestReport['sensitivity'] = [];
  for (const fm of ['0', '1', '2']) {
    for (const sm of ['0', '1', '2']) {
      const r = simulate(ds, st, { feeRate: feeRate.mul(fm), slippage: slippage.mul(sm) });
      const mm = metrics(r.trades);
      sensitivity.push({ fee_multiplier: fm, slippage: slippage.mul(sm).toFixed(), pnl: mm.pnl, roi: mm.roi, n: mm.n });
    }
  }

  const ordered = [...main.trades].sort((a, b) => a.resolved_at_utc.localeCompare(b.resolved_at_utc) || a.market_id.localeCompare(b.market_id));
  let cum = new Dec(0);
  const equity = ordered.map((t) => ({ t: t.resolved_at_utc, cum_pnl: (cum = cum.plus(t.pnl)).toDecimalPlaces(2).toFixed() }));

  const total = metrics(main.trades);
  const warnings: string[] = [
    'Simulación APROXIMADA: no hay libro de órdenes histórico; la entrada usa el último precio histórico disponible + deslizamiento declarado.',
  ];
  if (total.n < 30) warnings.push(`Muestra pequeña (N=${total.n}): ningún resultado es concluyente.`);
  if (evl.length < 30) warnings.push(`Segmento de evaluación con N=${evl.length}: insuficiente para validar la estrategia.`);
  if (ds.source === 'fixture-simulado') warnings.push('Dataset SIMULADO: los resultados no dicen nada del mercado real.');
  if (st.signal.kind === 'underlying_move' || st.signal.kind === 'model') warnings.push('El subyacente es una referencia (velas de 1 min de Binance o simuladas); la resolución oficial usa el TWAP de Chainlink. Se descuenta la diferencia de base medida al inicio de cada ventana, no sus cambios posteriores.');
  const staleN = byReason[STALE_PRICE_REASON] ?? 0;
  if (staleN) warnings.push(`${staleN} ventana(s) excluidas por no tener precio del mercado en el instante de decisión. El histórico tiene un punto por minuto (cada 5 min en ventanas de más de 7 días): decide en múltiplos de 60 s y reconstruye los datasets creados antes del motor 1.4.0.`);
  const proxies = ds.markets.filter((x) => x.reference?.price_to_beat_source === 'binance-proxy').length;
  if (proxies) warnings.push(`${proxies} ventana(s) usan price to beat APROXIMADO (apertura Binance) porque la fuente no lo publicó.`);
  if (main.hidden > 0) warnings.push(`${main.hidden} punto(s) de precio posteriores a la decisión fueron ocultados a la señal (control anti-futuro).`);

  const times = main.trades.map((t) => t.decision_at_utc).sort();
  const core = {
    engine_version: ENGINE_VERSION,
    strategy_hash: strategyHash(st),
    dataset_hash: datasetHash(ds),
    dataset_name: ds.name,
    dataset_source: ds.source,
    seed: st.seed,
    approximate: true as const,
    coverage: {
      markets_total: ds.markets.length,
      in_universe: main.inUniverse,
      traded: main.trades.length,
      no_signal: main.noSignal,
      excluded: main.exclusions.length,
      excluded_by_reason: byReason,
      hidden_future_points: main.hidden,
      rules_captured_after_decision: main.rulesAfter,
      period_from_utc: times[0],
      period_to_utc: times[times.length - 1],
    },
    segments: { desarrollo: metrics(dev), evaluacion: metrics(evl), total },
    benchmarks: [
      { name: 'Favorito', description: 'Comprar siempre el resultado más caro en el mismo instante y con los mismos costes.', metrics: metrics(fav.trades) },
      { name: 'Siempre YES / Up', description: 'Comprar siempre YES (o Up) en el mismo instante.', metrics: metrics(always.trades) },
      { name: `Aleatorio (semilla ${st.seed})`, description: 'Elegir un resultado al azar con PRNG determinista.', metrics: metrics(rand.trades) },
      { name: 'No operar', description: 'Referencia nula.', metrics: metrics([]) },
    ],
    sensitivity,
    model_eval: st.signal.kind === 'model' ? modelEvaluation(evals) : undefined,
    capital: st.capital ? simulateCapital(main.trades, st) : undefined,
    equity,
    trades: main.trades,
    exclusions: main.exclusions,
    warnings,
    limitations: [
      'Sin profundidad ni spread históricos: no se simula impacto en el libro.',
      'Comisión aplicada con la tasa declarada en la estrategia, no con la histórica real.',
      main.rulesAfter > 0 ? `${main.rulesAfter} mercado(s) con texto de reglas capturado después de la decisión: la señal no usa reglas, pero el universo puede tener sesgo de supervivencia.` : 'Reglas capturadas antes de la decisión o no usadas por la señal.',
      'Mercados cancelados: no modelados (excluidos si la resolución no es determinable).',
    ],
  };
  const result_hash = sha256(canon({ segments: core.segments, trades: core.trades, exclusions: core.exclusions, sensitivity: core.sensitivity, benchmarks: core.benchmarks, model_eval: core.model_eval ?? null, capital: core.capital ?? null }));
  return { ...core, result_hash };
}

export const DEFAULT_STRATEGY: Strategy = {
  name: 'Banda de precio YES 0,20–0,45',
  version: '1',
  universe: { categories: [], min_points_before_decision: 4, max_staleness_hours: 48, exclude_extreme_prices: true },
  decision: { rule: 'hours_before_close', hours: 72 },
  signal: { kind: 'price_band', outcome: 'YES', min_price: 0.2, max_price: 0.45 },
  sizing: { stake: '100' },
  costs: { fee_rate: '0.05', slippage: '0.01' },
  split: { evaluation_start_utc: '2026-10-15T00:00:00Z' },
  seed: 42,
  capital: { initial: '1000', mode: 'fixed', percent: 2 },
};

/** Estrategia de ejemplo para Up/Down (se declara antes de evaluar; ajustable en la UI). */
export const DEFAULT_UPDOWN_STRATEGY: Strategy = {
  name: 'Up/Down: seguir movimiento ≥ 5 pb a 2 min del cierre',
  version: '1',
  universe: { categories: [], min_points_before_decision: 1, max_staleness_hours: 0.05, exclude_extreme_prices: false },
  decision: { rule: 'seconds_before_close', seconds: 120 },
  signal: { kind: 'underlying_move', direction: 'follow', min_move_bps: 5, max_entry_price: 0.85, ptb_policy: 'official_only' },
  sizing: { stake: '10' },
  costs: { fee_rate: '0.07', slippage: '0.01' },
  split: { evaluation_start_utc: '2026-12-12T00:00:00Z' },
  seed: 42,
  capital: { initial: '1000', mode: 'fixed', percent: 2 },
};

export interface ModelEvaluation {
  model_version: string;
  n: number;
  accuracy_model: number | null;
  accuracy_market: number | null;
  brier_model: number | null;
  brier_market: number | null;
  calibration: CalibrationReport;
  note: string;
}

function modelEvaluation(ev: ModelEval[]): ModelEvaluation {
  const n = ev.length;
  const withM = ev.filter((e) => e.market_p_up !== null);
  const brier = (xs: [number, number][]) => (xs.length ? Number((xs.reduce((a, [p, o]) => a + (p - o) ** 2, 0) / xs.length).toFixed(6)) : null);
  return {
    model_version: UPDOWN_MODEL_VERSION,
    n,
    accuracy_model: n ? ev.filter((e) => (e.p_up >= 0.5 ? 1 : 0) === e.outcome).length / n : null,
    accuracy_market: withM.length ? withM.filter((e) => (e.market_p_up! >= 0.5 ? 1 : 0) === e.outcome).length / withM.length : null,
    brier_model: brier(ev.map((e) => [e.p_up, e.outcome])),
    brier_market: brier(withM.map((e) => [e.market_p_up!, e.outcome])),
    calibration: calibration(ev.map((e) => ({ forecast: e.p_up, market: e.market_p_up, outcome: e.outcome })), 5),
    note: 'Brier menor = mejor. Si el modelo no tiene Brier menor que el mercado de forma sostenida, no aporta información que el mercado no tenga.',
  };
}

/** Estrategia que sigue la recomendación del modelo de POLY. */
export const DEFAULT_MODEL_STRATEGY: Strategy = {
  name: 'Modelo POLY (Up/Down) · ventaja ≥ 3 ¢ a 2 min del cierre',
  version: '1',
  universe: { categories: [], min_points_before_decision: 1, max_staleness_hours: 0.05, exclude_extreme_prices: false },
  decision: { rule: 'seconds_before_close', seconds: 120 },
  signal: { kind: 'model', min_edge: 0.03, ptb_policy: 'official_only' },
  sizing: { stake: '10' },
  costs: { fee_rate: '0.07', slippage: '0.01' },
  split: { evaluation_start_utc: '2026-12-12T00:00:00Z' },
  seed: 42,
  capital: { initial: '1000', mode: 'fixed', percent: 2 },
};

export interface CapitalReport {
  initial: string;
  final: string;
  pnl: string;
  roi: number;
  mode: 'fixed' | 'percent';
  percent?: number;
  taken: number;
  skipped_insufficient: number;
  max_drawdown: string;
  max_drawdown_pct: number;
  min_balance: string;
  equity: { t: string; equity: string }[];
}

/**
 * Cuenta con capital: recorre las operaciones por instante de decisión. Antes de cada una sólo se cobra lo
 * que ya se había RESUELTO (sin usar ganancias futuras). El importe es fijo o un % del capital en ese
 * momento (efectivo + coste de posiciones abiertas). P&L proporcional al importe (mismo precio y comisión).
 */
export function simulateCapital(trades: Trade[], st: Strategy): CapitalReport {
  const cap = st.capital!;
  const base = new Dec(st.sizing.stake);
  const ordered = [...trades].sort((a, b) => a.decision_at_utc.localeCompare(b.decision_at_utc) || a.market_id.localeCompare(b.market_id));
  let cash = new Dec(cap.initial);
  const open: { resolved: string; cost: Decimal; payout: Decimal }[] = [];
  const events: { t: string; equity: Decimal }[] = [{ t: ordered[0]?.decision_at_utc ?? new Date(0).toISOString(), equity: cash }];
  let taken = 0;
  let skipped = 0;
  let minBal = cash;
  const openCost = () => open.reduce((a, o) => a.plus(o.cost), new Dec(0));
  const release = (until: string) => {
    open.sort((a, b) => a.resolved.localeCompare(b.resolved));
    while (open.length && open[0]!.resolved <= until) {
      const o = open.shift()!;
      cash = cash.plus(o.payout);
      events.push({ t: o.resolved, equity: cash.plus(openCost()) });
    }
  };
  for (const t of ordered) {
    release(t.decision_at_utc);
    const equityNow = cash.plus(openCost());
    const stake = cap.mode === 'percent' ? equityNow.mul(cap.percent).div(100).toDecimalPlaces(2, Decimal.ROUND_DOWN) : base;
    const k = stake.div(base);
    const cost = new Dec(t.cost).mul(k);
    if (stake.lte(0) || cost.gt(cash)) { skipped++; continue; }
    cash = cash.minus(cost);
    if (cash.lt(minBal)) minBal = cash;
    open.push({ resolved: t.resolved_at_utc, cost, payout: new Dec(t.payout).mul(k) });
    taken++;
  }
  release('9999');
  let peak = new Dec(cap.initial);
  let mdd = new Dec(0);
  let mddPct = 0;
  for (const e of events) {
    if (e.equity.gt(peak)) peak = e.equity;
    const dd = peak.minus(e.equity);
    if (dd.gt(mdd)) mdd = dd;
    if (peak.gt(0)) mddPct = Math.max(mddPct, dd.div(peak).toNumber());
  }
  const init = new Dec(cap.initial);
  return {
    initial: init.toFixed(2),
    final: cash.toFixed(2),
    pnl: cash.minus(init).toFixed(2),
    roi: Number(cash.minus(init).div(init).toFixed(6)),
    mode: cap.mode,
    percent: cap.mode === 'percent' ? cap.percent : undefined,
    taken,
    skipped_insufficient: skipped,
    max_drawdown: mdd.toFixed(2),
    max_drawdown_pct: Number(mddPct.toFixed(6)),
    min_balance: minBal.toFixed(2),
    equity: events.map((e) => ({ t: e.t, equity: e.equity.toFixed(2) })),
  };
}
