/**
 * Fábrica de señales de POLY — la MISMA para la historia (Laboratorio) y para el vivo (pronóstico).
 *
 * Regla de oro (AGENTS.md §9): en el instante de decisión t sólo se usan velas que ya cerraron en t.
 * La vela de 1 s que empieza en t−1 cierra en t: es el último precio conocido. Nada posterior entra.
 *
 * Ventana Up/Down de 5 min [inicio, fin): K = promedio de los 60 s previos al inicio (como el «price to beat»,
 * medido en la misma fuente); final F = promedio de los últimos 60 s. Up si F ≥ K.
 * Las señales de rendimiento se expresan en desviaciones típicas (z), para comparar monedas y épocas.
 */
import { ewmaVolPerSqrtSec, predictUp } from './updownModel';

/** Serie regular de velas (paso 1 s o 60 s) desde t0. Precio relleno hacia delante. */
export interface Series { t0: number; step: number; close: Float64Array; vol: Float64Array; buy: Float64Array }

export const WINDOW_SECONDS = 300;
export const TWAP_SECONDS = 60;
/** Momentos medidos: segundos antes del cierre. */
export const CHECKPOINTS = [300, 240, 180, 120, 60, 30] as const;
export type Checkpoint = (typeof CHECKPOINTS)[number];

export const BASE_FEATURES = ['logit_base', 'z_ret_10', 'z_ret_30', 'z_ret_60', 'z_ret_300', 'flow_30', 'flow_60', 'flow_300', 'vol_ratio', 'hour_sin', 'hour_cos'] as const;
export const PEER_FEATURES = ['peer_ret_60', 'peer_flow_60'] as const;
export const FUT_FEATURES = ['basis_bps', 'fut_flow_5m'] as const;
export const ALL_FEATURES = [...BASE_FEATURES, ...PEER_FEATURES, ...FUT_FEATURES] as const;
export type FeatureName = (typeof ALL_FEATURES)[number];

export const FEATURE_LABEL: Record<FeatureName, string> = {
  logit_base: 'distancia al precio a superar (modelo base)',
  z_ret_10: 'impulso 10 s', z_ret_30: 'impulso 30 s', z_ret_60: 'impulso 1 min', z_ret_300: 'impulso 5 min',
  flow_30: 'flujo comprador 30 s', flow_60: 'flujo comprador 1 min', flow_300: 'flujo comprador 5 min',
  vol_ratio: 'volatilidad reciente / habitual', hour_sin: 'hora del día (sen)', hour_cos: 'hora del día (cos)',
  peer_ret_60: 'impulso 1 min de las otras monedas', peer_flow_60: 'flujo de las otras monedas',
  basis_bps: 'diferencia futuros − contado', fut_flow_5m: 'flujo comprador en futuros 5 min',
};

const P_MIN = 0.005;
export const logit = (p: number) => { const q = Math.min(1 - P_MIN, Math.max(P_MIN, p)); return Math.log(q / (1 - q)); };
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Índice de la vela que empieza en t (o −1 si está fuera). */
export function idx(s: Series, t: number): number {
  const i = Math.floor((t - s.t0) / s.step);
  return i >= 0 && i < s.close.length ? i : -1;
}

/** Último precio conocido en t (cierre de la vela que empieza en t − paso). */
export function priceAt(s: Series, t: number): number | null {
  const i = idx(s, t - s.step);
  return i >= 0 ? s.close[i]! : null;
}

/** Promedio de los cierres de las velas que empiezan en [from, to). null si falta algo. */
export function avgClose(s: Series, from: number, to: number): number | null {
  const a = idx(s, from);
  const b = idx(s, to - s.step);
  if (a < 0 || b < 0 || b < a) return null;
  let sum = 0;
  for (let i = a; i <= b; i++) sum += s.close[i]!;
  return sum / (b - a + 1);
}

/** Flujo neto comprador en [t − h, t): (compras − ventas agresivas) / volumen ∈ [−1, 1]; 0 si no hubo operaciones. */
export function flow(s: Series, t: number, h: number): number | null {
  const a = idx(s, t - h);
  const b = idx(s, t - s.step);
  if (a < 0 || b < 0) return null;
  let v = 0;
  let bq = 0;
  for (let i = a; i <= b; i++) { v += s.vol[i]!; bq += s.buy[i]!; }
  return v > 0 ? (2 * bq - v) / v : 0;
}

/** Volatilidad EWMA por √s con los cierres de 1 min de la última hora (como el modelo en vivo). */
export function sigmaAt(s: Series, t: number): number | null {
  const lastMin = Math.floor(t / 60) * 60;
  const closes: number[] = [];
  for (let m = lastMin - 60 * 60; m <= lastMin; m += 60) {
    const p = priceAt(s, m);
    if (p !== null) closes.push(p);
  }
  return ewmaVolPerSqrtSec(closes)?.sigma ?? null;
}

function zret(s: Series, t: number, h: number, sigma: number): number | null {
  const a = priceAt(s, t);
  const b = priceAt(s, t - h);
  if (a === null || b === null || !(sigma > 0)) return null;
  return Math.log(a / b) / (sigma * Math.sqrt(h));
}

function realizedSigma(s: Series, t: number, h: number): number | null {
  const a = idx(s, t - h);
  const b = idx(s, t - s.step);
  if (a < 1 || b < 0) return null;
  let ss = 0;
  for (let i = a; i <= b; i++) { const r = Math.log(s.close[i]! / s.close[i - 1]!); ss += r * r; }
  return Math.sqrt(ss / ((b - a + 1) * s.step));
}

export interface FeatureInput {
  spot: Series;
  /** Otras monedas (contado, 1 s), si están disponibles. */
  peers?: Series[];
  /** Futuros de la misma moneda (1 min), si están disponibles. */
  futures?: Series | null;
}

export interface FeatureRow {
  t: number;
  seconds_left: number;
  /** Probabilidad de SUBE del modelo base (paseo aleatorio sin tendencia). */
  p_base: number;
  sigma: number;
  price: number;
  ref_price: number;
  /** Valores alineados con ALL_FEATURES (NaN = no disponible). */
  x: number[];
}

/** Señales en el instante t para la ventana [start, start + 300). null si faltan datos esenciales. */
export function computeFeatures(inp: FeatureInput, start: number, t: number): FeatureRow | null {
  const end = start + WINDOW_SECONDS;
  const s = inp.spot;
  const K = avgClose(s, start - TWAP_SECONDS, start);
  const S = priceAt(s, t);
  const sigma = sigmaAt(s, t);
  if (K === null || S === null || sigma === null) return null;
  const left = end - t;
  const avgSoFar = left < TWAP_SECONDS ? avgClose(s, end - TWAP_SECONDS, t) ?? undefined : undefined;
  const base = predictUp({ price_to_beat: K, current_price: S, seconds_remaining: left, sigma_per_sqrt_sec: sigma, twap_seconds: TWAP_SECONDS, average_so_far: avgSoFar });
  const x: number[] = new Array(ALL_FEATURES.length).fill(NaN);
  const set = (name: FeatureName, v: number | null) => { x[ALL_FEATURES.indexOf(name)] = v === null || !Number.isFinite(v) ? NaN : v; };
  set('logit_base', logit(base.p_up));
  set('z_ret_10', zret(s, t, 10, sigma));
  set('z_ret_30', zret(s, t, 30, sigma));
  set('z_ret_60', zret(s, t, 60, sigma));
  set('z_ret_300', zret(s, t, 300, sigma));
  set('flow_30', flow(s, t, 30));
  set('flow_60', flow(s, t, 60));
  set('flow_300', flow(s, t, 300));
  const rs = realizedSigma(s, t, 300);
  set('vol_ratio', rs === null ? null : rs / sigma);
  const ang = ((t % 86400) / 86400) * 2 * Math.PI;
  set('hour_sin', Math.sin(ang));
  set('hour_cos', Math.cos(ang));
  if (inp.peers?.length) {
    const rets: number[] = [];
    const flows: number[] = [];
    for (const p of inp.peers) {
      const sg = sigmaAt(p, t);
      const r = sg === null ? null : zret(p, t, 60, sg);
      const f = flow(p, t, 60);
      if (r !== null) rets.push(r);
      if (f !== null) flows.push(f);
    }
    set('peer_ret_60', rets.length === inp.peers.length ? rets.reduce((a, b) => a + b, 0) / rets.length : null);
    set('peer_flow_60', flows.length === inp.peers.length ? flows.reduce((a, b) => a + b, 0) / flows.length : null);
  }
  if (inp.futures) {
    const m = Math.floor(t / 60) * 60; // sólo minutos de futuros ya cerrados
    const fp = priceAt(inp.futures, m);
    const sp = priceAt(s, m);
    set('basis_bps', fp !== null && sp !== null ? (fp / sp - 1) * 10000 : null);
    set('fut_flow_5m', flow(inp.futures, m, 300));
  }
  return { t, seconds_left: left, p_base: base.p_up, sigma, price: S, ref_price: K, x };
}

/** Resultado de la ventana con la misma fuente: F = promedio de los últimos 60 s; Up si F ≥ K. */
export function windowOutcome(s: Series, start: number): { up: boolean; move_bps: number } | null {
  const end = start + WINDOW_SECONDS;
  const K = avgClose(s, start - TWAP_SECONDS, start);
  const F = avgClose(s, end - TWAP_SECONDS, end);
  if (K === null || F === null) return null;
  return { up: F >= K, move_bps: Math.log(F / K) * 10000 };
}

/** Une días consecutivos (mismo paso) en una sola serie. */
export function joinSeries(parts: Series[]): Series {
  const step = parts[0]!.step;
  const n = parts.reduce((a, p) => a + p.close.length, 0);
  const close = new Float64Array(n);
  const vol = new Float64Array(n);
  const buy = new Float64Array(n);
  let o = 0;
  for (const p of parts) {
    if (p.step !== step) throw new Error('series con pasos distintos');
    if (o > 0 && p.t0 !== parts[0]!.t0 + o * step) throw new Error('series no consecutivas');
    close.set(p.close, o); vol.set(p.vol, o); buy.set(p.buy, o);
    o += p.close.length;
  }
  return { t0: parts[0]!.t0, step, close, vol, buy };
}
