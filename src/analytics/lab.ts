/**
 * Laboratorio: modelo pequeño y explicable (regresión logística con penalización L2), métricas honestas
 * (aciertos, Brier, pérdida logarítmica, calibración), simulación de compras con comisión y veredicto.
 * Sin dependencias: Newton-Raphson con resolución de Cholesky (las matrices son de ~15×15).
 */
import { logit, sigmoid } from './features';

export interface LogisticModel {
  features: string[];
  mean: number[];
  std: number[];
  /** beta[0] = intercepto; beta[i+1] = coeficiente de la señal i estandarizada. */
  beta: number[];
  n: number;
  lambda: number;
  iterations: number;
}

function cholSolve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const L = A.map(() => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i]![j]!;
      for (let k = 0; k < j; k++) s -= L[i]![k]! * L[j]![k]!;
      if (i === j) L[i]![j] = Math.sqrt(Math.max(s, 1e-12));
      else L[i]![j] = s / L[j]![j]!;
    }
  }
  const y = new Array(n).fill(0);
  for (let i = 0; i < n; i++) { let s = b[i]!; for (let k = 0; k < i; k++) s -= L[i]![k]! * y[k]!; y[i] = s / L[i]![i]!; }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]!; for (let k = i + 1; k < n; k++) s -= L[k]![i]! * x[k]!; x[i] = s / L[i]![i]!; }
  return x;
}

/** Ajusta P(y=1|x). X: filas completas (sin NaN). λ penaliza los coeficientes (no el intercepto). */
export function fitLogistic(X: number[][], y: number[], features: string[], lambda = 1): LogisticModel {
  const n = X.length;
  const d = features.length;
  if (n < d + 10) throw new Error(`muy pocas filas para entrenar (${n})`);
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const r of X) for (let j = 0; j < d; j++) mean[j] += r[j]! / n;
  for (const r of X) for (let j = 0; j < d; j++) std[j] += (r[j]! - mean[j]) ** 2 / n;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j]) || 1;
  const Z = X.map((r) => [1, ...r.map((v, j) => (v - mean[j]) / std[j])]);
  let beta = new Array(d + 1).fill(0);
  let it = 0;
  for (; it < 30; it++) {
    const H = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    const g = new Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      const z = Z[i]!;
      let eta = 0;
      for (let j = 0; j <= d; j++) eta += beta[j] * z[j]!;
      const p = sigmoid(eta);
      const w = Math.max(p * (1 - p), 1e-9);
      const r = y[i]! - p;
      for (let j = 0; j <= d; j++) {
        g[j] += r * z[j]!;
        const wz = w * z[j]!;
        for (let k = 0; k <= j; k++) H[j]![k] += wz * z[k]!;
      }
    }
    for (let j = 0; j <= d; j++) for (let k = 0; k < j; k++) H[k]![j] = H[j]![k]!;
    for (let j = 1; j <= d; j++) { H[j]![j] += lambda; g[j] -= lambda * beta[j]; }
    const step = cholSolve(H, g);
    beta = beta.map((b, j) => b + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-7) { it++; break; }
  }
  return { features, mean, std, beta, n, lambda, iterations: it };
}

export function predictLogistic(m: LogisticModel, x: number[]): number {
  let eta = m.beta[0]!;
  for (let j = 0; j < m.features.length; j++) eta += m.beta[j + 1]! * ((x[j]! - m.mean[j]!) / m.std[j]!);
  return sigmoid(eta);
}

/** Aporte de cada señal (en logit) a una predicción: para explicar «por qué» en pantalla. */
export function contributions(m: LogisticModel, x: number[]): { feature: string; value: number }[] {
  return m.features.map((f, j) => ({ feature: f, value: m.beta[j + 1]! * ((x[j]! - m.mean[j]!) / m.std[j]!) })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

export interface Bucket { from: number; to: number; n: number; mean_forecast: number; observed: number }

export interface ScoreSet {
  n: number;
  /** Fracción de aciertos de dirección (p ≥ 0,5 → SUBE). */
  accuracy: number;
  accuracy_ci: number; // ± al 95 %
  brier: number;
  logloss: number;
  buckets: Bucket[];
}

export function score(p: number[], y: number[]): ScoreSet {
  const n = p.length;
  let hit = 0;
  let br = 0;
  let ll = 0;
  const B = Array.from({ length: 10 }, (_, i) => ({ from: i / 10, to: (i + 1) / 10, n: 0, sf: 0, so: 0 }));
  for (let i = 0; i < n; i++) {
    const q = Math.min(1 - 1e-6, Math.max(1e-6, p[i]!));
    const o = y[i]!;
    if ((q >= 0.5 ? 1 : 0) === o) hit++;
    br += (q - o) ** 2;
    ll -= o ? Math.log(q) : Math.log(1 - q);
    const b = B[Math.min(9, Math.floor(q * 10))]!;
    b.n++; b.sf += q; b.so += o;
  }
  const acc = n ? hit / n : 0;
  return {
    n,
    accuracy: acc,
    accuracy_ci: n ? 1.96 * Math.sqrt((acc * (1 - acc)) / n) : 0,
    brier: n ? br / n : 0,
    logloss: n ? ll / n : 0,
    buckets: B.filter((b) => b.n > 0).map((b) => ({ from: b.from, to: b.to, n: b.n, mean_forecast: b.sf / b.n, observed: b.so / b.n })),
  };
}

/** Diferencia de Brier (referencia − modelo) emparejada: media y z. Positiva = el modelo acierta mejor. */
export function brierGain(pRef: number[], pModel: number[], y: number[]): { gain: number; z: number } {
  const n = y.length;
  if (n < 2) return { gain: 0, z: 0 };
  const d = y.map((o, i) => (pRef[i]! - o) ** 2 - (pModel[i]! - o) ** 2);
  const m = d.reduce((a, b) => a + b, 0) / n;
  const v = d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const se = Math.sqrt(v / n);
  return { gain: m, z: se > 0 ? m / se : 0 };
}

export interface TradeSim {
  trades: number;
  wins: number;
  /** Ganancia media por dólar apostado (comisión incluida). */
  roi: number;
  roi_ci: number;
  /** Ganancia total apostando 1 USD por compra. */
  pnl: number;
  price_note: string;
}

/**
 * Compras simuladas de 1 USD: compra el lado cuyo (probabilidad − precio − comisión) ≥ ventaja mínima.
 * `price` = precio supuesto de SUBE en ese instante (el de BAJA es 1 − price). Sin libro histórico: APROXIMADA.
 */
export function simulateTrades(p: number[], price: number[], y: number[], feeRate: number, minEdge: number, note: string): TradeSim {
  const rois: number[] = [];
  let wins = 0;
  for (let i = 0; i < p.length; i++) {
    const a = Math.min(0.99, Math.max(0.01, price[i]!));
    const sides = [
      { up: true, prob: p[i]!, ask: a },
      { up: false, prob: 1 - p[i]!, ask: 1 - a },
    ].map((s) => ({ ...s, fee: feeRate * s.ask * (1 - s.ask) })).map((s) => ({ ...s, edge: s.prob - s.ask - s.fee }));
    const best = sides[0]!.edge >= sides[1]!.edge ? sides[0]! : sides[1]!;
    if (best.edge < minEdge) continue;
    const won = best.up === (y[i] === 1);
    if (won) wins++;
    const cost = best.ask + best.fee;
    rois.push(((won ? 1 : 0) - cost) / cost);
  }
  const n = rois.length;
  const m = n ? rois.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rois.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : 0;
  return { trades: n, wins, roi: m, roi_ci: n > 1 ? (1.96 * sd) / Math.sqrt(n) : 0, pnl: rois.reduce((a, b) => a + b, 0), price_note: note };
}

export type Verdict = 'verde' | 'rojo' | 'gris';

/** Probabilidad combinada en logit (para mezclar modelo y mercado). */
export const blend = (pA: number, pB: number, wA: number) => sigmoid(wA * logit(pA) + (1 - wA) * logit(pB));

/** Calibración isotónica (PAV): devuelve puntos (x creciente → y no decreciente) para interpolar. */
export function fitIsotonic(p: number[], y: number[]): { x: number[]; y: number[] } {
  const idx = p.map((v, i) => i).sort((a, b) => p[a]! - p[b]!);
  const blocks: { sx: number; sy: number; n: number }[] = [];
  for (const i of idx) {
    blocks.push({ sx: p[i]!, sy: y[i]!, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.sy / a.n <= b.sy / b.n) break;
      blocks.splice(blocks.length - 2, 2, { sx: a.sx + b.sx, sy: a.sy + b.sy, n: a.n + b.n });
    }
  }
  return { x: blocks.map((b) => b.sx / b.n), y: blocks.map((b) => b.sy / b.n) };
}

export function applyIsotonic(c: { x: number[]; y: number[] } | null, p: number): number {
  if (!c || c.x.length < 2) return p;
  const { x, y } = c;
  if (p <= x[0]!) return Math.max(0.01, y[0]!);
  if (p >= x[x.length - 1]!) return Math.min(0.99, y[y.length - 1]!);
  let lo = 0;
  let hi = x.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (x[mid]! <= p) lo = mid; else hi = mid; }
  const t = (p - x[lo]!) / (x[hi]! - x[lo]! || 1);
  return Math.min(0.99, Math.max(0.01, y[lo]! + t * (y[hi]! - y[lo]!)));
}
