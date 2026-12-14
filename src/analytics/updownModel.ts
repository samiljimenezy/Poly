/**
 * Modelo de predicción Up/Down de POLY — versión UPDOWN_MODEL_VERSION.
 *
 * Idea (paseo aleatorio sin deriva, transparente y verificable):
 *   El mercado resuelve Up si el precio final F ≥ price to beat K. F y K son promedios (TWAP) de L segundos de
 *   Chainlink, pero el precio disponible es el de Binance, que cotiza con una diferencia de base persistente.
 *   Por eso K NO se compara con Binance: se usa K_ref = promedio de Binance en los mismos L segundos previos al
 *   inicio de la ventana (los que fijan K). La base se cancela al comparar Binance con Binance.
 *   Con precio actual S, volatilidad σ (por √segundo) y tiempo efectivo restante τ_ef:
 *       z = ln(F_esp / K_ref) / (σ · √τ_ef)        P(Up) = Φ(z)
 *       τ ≥ L:  F_esp = S       τ < L:  F_esp = (promedio transcurrido · (L − τ) + S · τ) / L
 *   τ_ef corrige que F es un TWAP de L segundos (60 s), no un precio puntual:
 *       τ ≥ L:  τ_ef = τ − 2L/3            τ < L:  τ_ef = τ³ / (3L²)
 *   σ: volatilidad realizada EWMA (λ = 0,94) de rendimientos logarítmicos de 1 minuto de los últimos 60 min.
 *
 * Recomendación (por participación, comprando al ask a con comisión f·a·(1−a)):
 *       VE(Up) = P(Up) − a_up − f·a_up·(1−a_up)      VE(Down) = P(Down) − a_down − f·a_down·(1−a_down)
 *   Si el mayor VE ≥ ventaja mínima ⇒ SUBE/BAJA; si no ⇒ NO OPERAR.
 *
 * Límites: no modela colas gruesas, saltos, noticias, microestructura ni CAMBIOS de la diferencia de base entre
 * Binance (referencia) y Chainlink (resolución) dentro de la ventana. Es una estimación, no una garantía.
 */
import type { PricePoint } from '../shared/contracts';

export const UPDOWN_MODEL_VERSION = 'poly-updown-model-1.1.0';
export const P_CAP = 0.995;

/** CDF normal estándar (erf de Abramowitz-Stegun 7.1.26, error < 1,5e-7). */
export function normalCdf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * a);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return 0.5 * (1 + s * erf);
}

/** Volatilidad EWMA por √segundo a partir de cierres de 1 minuto en orden cronológico. */
export function ewmaVolPerSqrtSec(closes: number[], lambda = 0.94, minReturns = 10): { sigma: number; n: number } | null {
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const a = closes[i - 1]!;
    const b = closes[i]!;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < minReturns) return null;
  let v = rets.slice(0, 5).reduce((x, r) => x + r * r, 0) / 5;
  for (const r of rets.slice(5)) v = lambda * v + (1 - lambda) * r * r;
  const sigma = Math.sqrt(Math.max(v, 1e-12) / 60);
  return { sigma, n: rets.length };
}

export function effectiveSeconds(remaining: number, twapSeconds = 60): number {
  const L = Math.max(twapSeconds, 0);
  if (remaining <= 0) return 0;
  if (L === 0) return remaining;
  return remaining >= L ? remaining - (2 * L) / 3 : remaining ** 3 / (3 * L * L);
}

export interface ModelInput {
  /** Referencia a superar, medida en la MISMA fuente que current_price. */
  price_to_beat: number;
  current_price: number;
  seconds_remaining: number;
  sigma_per_sqrt_sec: number;
  twap_seconds?: number;
  /** Promedio de la parte ya transcurrida del TWAP final (sólo si seconds_remaining < twap_seconds). */
  average_so_far?: number;
}

export interface ModelOutput {
  model_version: string;
  p_up: number;
  p_down: number;
  z: number;
  /** Diferencia entre el cierre esperado y la referencia a superar, en pb. */
  move_bps: number;
  /** Precio final esperado (incluye la parte ya fija del promedio en el último minuto). */
  expected_final: number;
  effective_seconds: number;
  /** Desviación esperada del precio hasta el cierre, en puntos básicos. */
  expected_move_bps: number;
  direction: 'up' | 'down';
  confidence: number; // |P − 0,5| × 2
}

export function predictUp(i: ModelInput): ModelOutput {
  const L = i.twap_seconds ?? 60;
  const tauEff = effectiveSeconds(i.seconds_remaining, L);
  const left = Math.max(i.seconds_remaining, 0);
  const expectedFinal = left < L && i.average_so_far !== undefined ? (i.average_so_far * (L - left) + i.current_price * left) / L : i.current_price;
  const lnRatio = Math.log(expectedFinal / i.price_to_beat);
  const sd = i.sigma_per_sqrt_sec * Math.sqrt(Math.max(tauEff, 0));
  let p: number;
  let z: number;
  if (sd <= 1e-12) {
    p = lnRatio >= 0 ? P_CAP : 1 - P_CAP;
    z = lnRatio >= 0 ? Infinity : -Infinity;
  } else {
    z = lnRatio / sd;
    p = normalCdf(z);
  }
  p = Math.min(P_CAP, Math.max(1 - P_CAP, p));
  return {
    model_version: UPDOWN_MODEL_VERSION,
    p_up: p,
    p_down: 1 - p,
    z,
    move_bps: lnRatio * 10000,
    expected_final: expectedFinal,
    effective_seconds: tauEff,
    expected_move_bps: sd * 10000,
    direction: p >= 0.5 ? 'up' : 'down',
    confidence: Math.abs(p - 0.5) * 2,
  };
}

export interface SideQuote {
  ask?: number;
}

export interface SideEval {
  ask: number;
  fee_per_share: number;
  cost_per_share: number;
  prob: number;
  ev_per_share: number;
}

export interface Recommendation {
  action: 'up' | 'down' | 'none';
  up: SideEval | null;
  down: SideEval | null;
  best_ev: number | null;
  min_edge: number;
  reason: string;
}

const c1 = (v: number) => (v * 100).toFixed(1).replace('.', ',');

const evalSide = (prob: number, ask: number | undefined, fee: number): SideEval | null => {
  if (ask === undefined || !(ask > 0 && ask < 1)) return null;
  const f = fee * ask * (1 - ask);
  return { ask, fee_per_share: f, cost_per_share: ask + f, prob, ev_per_share: prob - ask - f };
};

export function recommend(m: Pick<ModelOutput, 'p_up' | 'p_down'>, up: SideQuote, down: SideQuote, feeRate: number, minEdge: number): Recommendation {
  const u = evalSide(m.p_up, up.ask, feeRate);
  const d = evalSide(m.p_down, down.ask, feeRate);
  if (!u && !d) return { action: 'none', up: u, down: d, best_ev: null, min_edge: minEdge, reason: 'No hay precio ejecutable (ask) en ningún lado.' };
  const best = !d || (u && u.ev_per_share >= d.ev_per_share) ? { side: 'up' as const, e: u! } : { side: 'down' as const, e: d! };
  if (best.e.ev_per_share >= minEdge) {
    return {
      action: best.side, up: u, down: d, best_ev: best.e.ev_per_share, min_edge: minEdge,
      reason: `El modelo estima ${c1(best.e.prob)} % y el mercado cobra ${c1(best.e.cost_per_share)} ¢ (ask + comisión): ventaja ${c1(best.e.ev_per_share)} ¢ por participación ≥ mínimo ${c1(minEdge)} ¢.`,
    };
  }
  return {
    action: 'none', up: u, down: d, best_ev: best.e.ev_per_share, min_edge: minEdge,
    reason: `Mejor lado (${best.side === 'up' ? 'Up' : 'Down'}): ventaja ${c1(best.e.ev_per_share)} ¢ por participación, menor que el mínimo ${c1(minEdge)} ¢. El mercado ya descuenta lo que ve el modelo.`,
  };
}

/** Precio que el mercado asigna a Up (medio si hay libro; si no, indicativo). */
export function marketProbUp(upMid?: number, upIndicative?: number): number | null {
  const v = upMid ?? upIndicative;
  return v !== undefined && v > 0 && v < 1 ? v : null;
}

/** Precio de cierre del segundo que empieza en t (disponible en t + 1). */
export interface SecondPrice {
  t: number;
  price: number;
}

/**
 * Promedio de los precios por segundo en [from, to). null si falta más del 20 % de los segundos
 * (se toleran hasta 5 s por el retardo de la fuente).
 */
export function averageSeconds(points: SecondPrice[], from: number, to: number): number | null {
  const xs = points.filter((p) => p.t >= from && p.t < to);
  const span = to - from;
  if (!xs.length || span - xs.length > Math.max(5, span * 0.2)) return null;
  return xs.reduce((a, p) => a + p.price, 0) / xs.length;
}

/**
 * Predicción desde series "punto en el tiempo": `closed` son velas de 1 min CERRADAS disponibles en t
 * (PricePoint.t = inicio, price = cierre). `nowPrice` opcional = último precio (si no, el último cierre).
 * Con TWAP (twap_seconds > 0) exige `opening_average` y, en el último tramo, los precios por segundo:
 * sin ellos devuelve error en vez de una predicción sesgada.
 */
export function predictFromSeries(args: {
  price_to_beat: number;
  closed: PricePoint[];
  now_sec: number;
  end_sec: number;
  now_price?: number;
  twap_seconds?: number;
  /** Promedio de la referencia en los twap_seconds previos al inicio de la ventana. */
  opening_average?: number;
  /** Precios por segundo del tramo final; los posteriores a now_sec se ignoran. */
  final_seconds?: SecondPrice[];
}): { output: ModelOutput; sigma: number; vol_returns: number; price_used: number; price_time: number } | { error: string } {
  const closes = args.closed.filter((k) => k.t + 60 <= args.now_sec).sort((a, b) => a.t - b.t);
  const last = closes[closes.length - 1];
  if (!last) return { error: 'sin velas del subyacente' };
  const vol = ewmaVolPerSqrtSec(closes.slice(-61).map((k) => k.price));
  if (!vol) return { error: 'historial de volatilidad insuficiente (< 10 rendimientos de 1 min)' };
  const L = args.twap_seconds ?? 60;
  if (L > 0 && !(args.opening_average! > 0)) return { error: 'falta el promedio de la referencia al inicio de la ventana (necesario para comparar Binance con Chainlink)' };
  const secs = (args.final_seconds ?? []).filter((p) => p.t + 1 <= args.now_sec).sort((a, b) => a.t - b.t);
  const lastSec = secs[secs.length - 1];
  let price = last.price;
  let priceTime = last.t + 60;
  if (lastSec && lastSec.t + 1 > priceTime) { price = lastSec.price; priceTime = lastSec.t + 1; }
  if (args.now_price !== undefined) { price = args.now_price; priceTime = args.now_sec; }
  const finalStart = args.end_sec - L;
  let averageSoFar: number | undefined;
  if (L > 0 && args.now_sec > finalStart) {
    const avg = averageSeconds(secs, finalStart, args.now_sec);
    if (avg !== null) averageSoFar = avg;
    else if (args.now_sec - finalStart > 5) return { error: 'faltan precios por segundo del tramo final (parte del promedio de cierre ya es fija)' };
  }
  const output = predictUp({
    price_to_beat: L > 0 ? args.opening_average! : args.price_to_beat,
    average_so_far: averageSoFar,
    current_price: price,
    // El precio evoluciona desde el instante en que se observó: τ = fin − instante del precio.
    seconds_remaining: args.end_sec - priceTime,
    sigma_per_sqrt_sec: vol.sigma,
    twap_seconds: L,
  });
  return { output, sigma: vol.sigma, vol_returns: vol.n, price_used: price, price_time: priceTime };
}
