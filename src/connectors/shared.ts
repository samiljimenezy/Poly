/**
 * Proveedor compartido (0.18.0): el recolector, el torneo, el piloto y la pantalla en vivo piden lo mismo a la vez.
 * Esta capa reutiliza respuestas recientes y une peticiones idénticas en curso, y limita cuántas peticiones a
 * Polymarket van a la vez. Así se evitan los rechazos por exceso de pedidos (429).
 *  - Evento por slug: 15 s mientras la ventana está abierta; 10 s después del cierre (para ver el resultado pronto).
 *  - Libros: 2 s (por conjunto de tokens). Últimas operaciones: 5 s. Historial de precios: 30 s.
 * Los tiempos se miden con el reloj del proveedor. Los errores no se guardan.
 */
import type { MarketProvider } from './polymarket';

type AnyFn = (...a: unknown[]) => Promise<unknown>;

export class Limiter {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.queue.shift()?.(); }
  }
}

/** Fin de la ventana a partir del slug `<moneda>-updown-<5m|15m|1h…>-<inicio>`; null si no se reconoce. */
export function slugEnd(slug: string): number | null {
  const m = /-updown-(\d+)([mh])-(\d{9,})$/.exec(slug);
  if (!m) return null;
  return Number(m[3]) + Number(m[1]) * (m[2] === 'h' ? 3600 : 60);
}

/** El proveedor original detrás de la capa compartida (o el mismo si no la tiene). */
export const freshOf = <P,>(p: P): P => ((p as unknown as { fresh?: P }).fresh ?? p);

export function shareProvider<P extends MarketProvider>(p: P, maxConcurrent = 4): P {
  const cache = new Map<string, { at: number; v: unknown }>();
  const inflight = new Map<string, Promise<unknown>>();
  const lim = new Limiter(maxConcurrent);
  const memo = (key: string, ttl: number, fn: () => Promise<unknown>) => {
    const now = p.nowSec();
    const c = cache.get(key);
    if (c && now >= c.at && now - c.at < ttl) return Promise.resolve(c.v);
    const f = inflight.get(key);
    if (f) return f;
    const pr = lim.run(fn).then((v) => { cache.set(key, { at: p.nowSec(), v }); if (cache.size > 500) cache.delete(cache.keys().next().value!); return v; }).finally(() => inflight.delete(key));
    inflight.set(key, pr);
    return pr;
  };
  const wrap: Record<string, (orig: AnyFn) => AnyFn> = {
    getEventBySlug: (orig) => (slug) => {
      const end = slugEnd(String(slug));
      const ttl = end !== null && p.nowSec() >= end ? 10 : 15;
      return memo(`ev|${slug}`, ttl, () => orig(slug));
    },
    getBooks: (orig) => (ids) => memo(`bk|${[...(ids as string[])].sort().join(',')}`, 2, () => orig(ids)),
    getTrades: (orig) => (cid, limit) => memo(`tr|${cid}|${limit}`, 5, () => orig(cid, limit)),
    getPriceHistoryRange: (orig) => (tok, a, b, bucket) => memo(`ph|${tok}|${a}|${b}|${bucket}`, 30, () => orig(tok, a, b, bucket)),
  };
  return new Proxy(p, {
    get(target, prop, recv) {
      // `fresh`: el proveedor original, sin reutilizar respuestas (para lecturas que miden la demora).
      if (prop === 'fresh') return target;
      const v = Reflect.get(target, prop, recv);
      if (typeof prop === 'string' && typeof v === 'function') {
        const w = wrap[prop];
        return w ? w((v as AnyFn).bind(target)) : (v as AnyFn).bind(target);
      }
      return v;
    },
  });
}
