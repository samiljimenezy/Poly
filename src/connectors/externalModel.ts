/**
 * Cliente del complemento local «Modelos avanzados» (tools/poly-modelos/poly_modelos.py).
 * Sólo habla con 127.0.0.1: el complemento corre en el mismo equipo. Sin él, POLY funciona igual.
 */
export const EXTERNAL_MODEL_URL = 'http://127.0.0.1:8765';
export const QUANTILE_LEVELS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];

export type JsonFetch = (url: string, init?: { method?: string; body?: string; timeoutMs?: number }) => Promise<{ status: number; json: unknown }>;

export interface ExternalHealth { ok: boolean; modelo: string; falso: boolean }

export class ExternalModelClient {
  constructor(private fetchJson: JsonFetch, public baseUrl = EXTERNAL_MODEL_URL) {}

  async health(): Promise<ExternalHealth> {
    const r = await this.fetchJson(`${this.baseUrl}/salud`, { timeoutMs: 1500 });
    const j = r.json as Partial<ExternalHealth>;
    if (r.status !== 200 || !j?.ok) throw new Error(`el complemento respondió ${r.status}`);
    return { ok: true, modelo: String(j.modelo ?? '?'), falso: !!j.falso };
  }

  /** Cuantiles del precio en el último paso para cada serie. */
  async forecast(series: number[][], pasos: number, niveles = QUANTILE_LEVELS): Promise<{ niveles: number[]; cuantiles: number[][]; modelo: string }> {
    const r = await this.fetchJson(`${this.baseUrl}/pronostico`, { method: 'POST', body: JSON.stringify({ series, pasos, niveles }), timeoutMs: 20000 });
    const j = r.json as { niveles?: number[]; cuantiles?: number[][]; modelo?: string; error?: string };
    if (r.status !== 200 || !Array.isArray(j?.cuantiles)) throw new Error(j?.error ?? `el complemento respondió ${r.status}`);
    if (j.cuantiles.length !== series.length) throw new Error('el complemento devolvió un número distinto de series');
    return { niveles: j.niveles ?? niveles, cuantiles: j.cuantiles, modelo: String(j.modelo ?? '?') };
  }
}

/** P(precio final ≥ K) interpolando la función de distribución entre cuantiles (colas acotadas). */
export function probAbove(q: number[], levels: number[], K: number): number {
  const xs = q.map((v, i) => ({ v, l: levels[i]! })).sort((a, b) => a.v - b.v);
  const first = xs[0]!;
  const last = xs[xs.length - 1]!;
  let cdf: number;
  if (K <= first.v) cdf = first.l / 2;
  else if (K >= last.v) cdf = last.l + (1 - last.l) / 2;
  else {
    let i = 0;
    while (i < xs.length - 1 && xs[i + 1]!.v < K) i++;
    const a = xs[i]!;
    const b = xs[i + 1]!;
    cdf = a.l + ((K - a.v) / (b.v - a.v || 1)) * (b.l - a.l);
  }
  return Math.min(0.995, Math.max(0.005, 1 - cdf));
}
