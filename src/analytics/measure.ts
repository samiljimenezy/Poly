/**
 * Estadística del modo de medición (funciones puras).
 * Cada fila es UNA revisión de una ventana a una distancia fija del cierre, con los precios de venta reales de ese momento
 * y los de unos segundos después. La DECISIÓN usa sólo lo visible al revisar; la COMPRA se valora con el precio tras la demora.
 * Los pares cripto se mueven juntos: el margen de error agrupa por instante de cierre para no fingir más muestra de la que hay.
 */
export interface MeasureRow {
  window_end_utc: string;
  asset: string;
  interval: string;
  p_up: number;
  market_p_up: number | null;
  /** Coste real por participación (libro recorrido + comisión) al revisar; null = no se podía comprar el importe completo. */
  up_cost: number | null;
  down_cost: number | null;
  /** Lo mismo tras la demora. Sólo válido si delayed_ok. */
  up_cost_delayed: number | null;
  down_cost_delayed: number | null;
  delayed_ok: boolean;
  agitation: number | null;
  winner: 'Up' | 'Down';
}

export interface MeasureThresholds {
  min_prob: number;
  min_edge: number;
}

export interface Outcome {
  /** Veces que la regla quiso comprar y había oferta suficiente al revisar. */
  signals: number;
  /** Compras que seguían siendo posibles tras la demora. */
  n: number;
  /** Instantes de cierre distintos (tamaño real de la muestra). */
  windows: number;
  hit_rate: number | null;
  /** Acierto necesario para no perder a los precios pagados. */
  breakeven: number | null;
  /** Ganancia media por USDC invertido, con demora. */
  roi: number | null;
  /** Semiancho del intervalo del 95 %. */
  roi_ci: number | null;
  /** ROI de las mismas señales si se comprara sin demora. */
  roi_instant: number | null;
}

type Side = 'up' | 'down';
const costOf = (r: MeasureRow, s: Side, delayed: boolean) => (delayed ? (s === 'up' ? r.up_cost_delayed : r.down_cost_delayed) : s === 'up' ? r.up_cost : r.down_cost);
const probOf = (r: MeasureRow, s: Side) => (s === 'up' ? r.p_up : 1 - r.p_up);
const won = (r: MeasureRow, s: Side) => (r.winner === 'Up') === (s === 'up');
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Media con intervalo del 95 % y error agrupado. Necesita al menos 2 grupos. */
export function clusteredMean(xs: { v: number; g: string }[]): { mean: number | null; ci: number | null; groups: number } {
  const m = mean(xs.map((x) => x.v));
  const sums = new Map<string, number>();
  for (const x of xs) sums.set(x.g, (sums.get(x.g) ?? 0) + (x.v - m!));
  const G = sums.size;
  if (m === null || G < 2) return { mean: m, ci: null, groups: G };
  const ss = [...sums.values()].reduce((a, s) => a + s * s, 0);
  return { mean: m, ci: (1.96 * Math.sqrt((ss * G) / (G - 1))) / xs.length, groups: G };
}

export function evaluateRule(rows: MeasureRow[], pick: (r: MeasureRow) => Side | null): Outcome {
  const picks = rows.map((r) => ({ r, s: pick(r) })).filter((x): x is { r: MeasureRow; s: Side } => x.s !== null && costOf(x.r, x.s, false) !== null);
  const filled = picks.filter(({ r, s }) => r.delayed_ok && costOf(r, s, true) !== null);
  const ret = (delayed: boolean) => filled.map(({ r, s }) => ({ v: (won(r, s) ? 1 / costOf(r, s, delayed)! : 0) - 1, g: r.window_end_utc }));
  const roi = clusteredMean(ret(true));
  // Importe constante ⇒ participaciones ∝ 1/coste ⇒ punto de equilibrio = media armónica de los costes.
  const inv = mean(filled.map(({ r, s }) => 1 / costOf(r, s, true)!));
  return {
    signals: picks.length,
    n: filled.length,
    windows: roi.groups,
    hit_rate: mean(filled.map(({ r, s }) => (won(r, s) ? 1 : 0))),
    breakeven: inv ? 1 / inv : null,
    roi: roi.mean,
    roi_ci: roi.ci,
    roi_instant: mean(ret(false).map((x) => x.v)),
  };
}

export const modelSide = (r: MeasureRow): Side => (r.p_up >= 0.5 ? 'up' : 'down');
export const favorite = (r: MeasureRow): Side | null => (r.market_p_up === null || r.market_p_up === 0.5 ? null : r.market_p_up > 0.5 ? 'up' : 'down');
const edgeOf = (r: MeasureRow, s: Side) => { const c = costOf(r, s, false); return c === null ? null : probOf(r, s) - c; };
/** Lado comprable con mayor ventaja (probabilidad del modelo − coste). */
export function bestEdge(r: MeasureRow): { side: Side; edge: number } | null {
  const xs = (['up', 'down'] as Side[]).map((side) => ({ side, edge: edgeOf(r, side) })).filter((x): x is { side: Side; edge: number } => x.edge !== null);
  return xs.sort((a, b) => b.edge - a.edge)[0] ?? null;
}

/**
 * Agitación: movimiento medio (RMS) de los últimos 5 minutos respecto al de la última hora. 1 = normal; 2 = el doble de movido.
 * `closes`: cierres de 1 min ya completos, en orden cronológico.
 */
export function agitation(closes: number[]): number | null {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i]! / closes[i - 1]!));
  const last = r.slice(-60);
  if (last.length < 30) return null;
  const rms = (xs: number[]) => Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / xs.length);
  const base = rms(last);
  return base > 1e-12 ? rms(last.slice(-5)) / base : null;
}

export interface MeasureSummary {
  n: number;
  windows: number;
  model: { accuracy: number | null; brier: number | null; n: number };
  market: { accuracy: number | null; brier: number | null; n: number };
  /** Diferencia de Brier modelo − mercado en las mismas filas (negativa = mejor el modelo). */
  brier_diff: number | null;
  brier_diff_ci: number | null;
  /** % de revisiones en que se podía comprar el importe completo del lado que el modelo ve más probable. */
  buyable: number | null;
  rules: { key: 'regla' | 'ventaja' | 'favorito'; outcome: Outcome }[];
  edges: { label: string; outcome: Outcome }[];
  calibration: { from: number; to: number; n: number; says: number | null; real: number | null }[];
  agitation: { label: string; from: number; to: number; n: number; brier_model: number | null; regla: Outcome; favorito: Outcome }[];
}

export function summarize(rows: MeasureRow[], t: MeasureThresholds): MeasureSummary {
  const y = (r: MeasureRow) => (r.winner === 'Up' ? 1 : 0);
  const withM = rows.filter((r) => r.market_p_up !== null);
  const brier = (xs: MeasureRow[], f: (r: MeasureRow) => number) => mean(xs.map((r) => (f(r) - y(r)) ** 2));
  const acc = (xs: MeasureRow[], f: (r: MeasureRow) => number) => mean(xs.map((r) => ((f(r) >= 0.5 ? 1 : 0) === y(r) ? 1 : 0)));
  const diff = clusteredMean(withM.map((r) => ({ v: (r.p_up - y(r)) ** 2 - (r.market_p_up! - y(r)) ** 2, g: r.window_end_utc })));
  const regla = (r: MeasureRow): Side | null => {
    const s = modelSide(r);
    const e = edgeOf(r, s);
    return probOf(r, s) >= t.min_prob && e !== null && e >= t.min_edge ? s : null;
  };
  const inEdge = (lo: number, hi: number) => (r: MeasureRow) => { const b = bestEdge(r); return b && b.edge >= lo && b.edge < hi ? b.side : null; };
  const withA = rows.filter((r) => r.agitation !== null).sort((a, b) => a.agitation! - b.agitation!);
  const third = Math.floor(withA.length / 3);
  const groups = withA.length >= 3 ? [withA.slice(0, third), withA.slice(third, 2 * third), withA.slice(2 * third)] : [];
  return {
    n: rows.length,
    windows: new Set(rows.map((r) => r.window_end_utc)).size,
    model: { accuracy: acc(rows, (r) => r.p_up), brier: brier(rows, (r) => r.p_up), n: rows.length },
    market: { accuracy: acc(withM, (r) => r.market_p_up!), brier: brier(withM, (r) => r.market_p_up!), n: withM.length },
    brier_diff: diff.mean,
    brier_diff_ci: diff.ci,
    buyable: mean(rows.map((r) => (costOf(r, modelSide(r), false) !== null ? 1 : 0))),
    rules: [
      { key: 'regla', outcome: evaluateRule(rows, regla) },
      { key: 'ventaja', outcome: evaluateRule(rows, inEdge(t.min_edge, Infinity)) },
      { key: 'favorito', outcome: evaluateRule(rows, favorite) },
    ],
    edges: ([['Sin ventaja (< 0 ¢)', -Infinity, 0], ['0–3 ¢', 0, 0.03], ['3–6 ¢', 0.03, 0.06], ['Más de 6 ¢', 0.06, Infinity]] as const).map(([label, lo, hi]) => ({ label, outcome: evaluateRule(rows, inEdge(lo, hi)) })),
    calibration: [0.5, 0.7, 0.8, 0.9, 0.97].map((from, i, a) => {
      const to = a[i + 1] ?? 1.0001;
      const xs = rows.filter((r) => { const p = probOf(r, modelSide(r)); return p >= from && p < to; });
      return { from, to: Math.min(to, 1), n: xs.length, says: mean(xs.map((r) => probOf(r, modelSide(r)))), real: mean(xs.map((r) => (won(r, modelSide(r)) ? 1 : 0))) };
    }),
    agitation: groups.map((g, i) => ({
      label: ['Tranquilo', 'Normal', 'Agitado'][i]!, from: g[0]!.agitation!, to: g[g.length - 1]!.agitation!, n: g.length,
      brier_model: brier(g, (r) => r.p_up), regla: evaluateRule(g, regla), favorito: evaluateRule(g, favorite),
    })),
  };
}
