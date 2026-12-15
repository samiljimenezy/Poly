import type { MarketProvider } from '../connectors/polymarket';
import type { Db } from '../storage/db';

export interface ServiceContext {
  db: Db;
  provider: MarketProvider;
  now: () => Date;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  appVersion: string;
  newId: () => string;
}

export const nowIso = (ctx: ServiceContext) => ctx.now().toISOString();

/** Caché HTTP persistente con expiración visible. Clave incluye la fuente (simulado vs real). */
/** Respuestas mayores que esto no se guardan en la base (sólo en memoria): en 0.8.0 la caché llegó a 70 MB y se reescribía entera en cada guardado. */
export const CACHE_MAX_PERSIST_BYTES = 256 * 1024;
type MemEntry = { body: string; fetched_at_utc: string; expires_at_utc: string };
const memByCtx = new WeakMap<object, Map<string, MemEntry>>();

export class Cache {
  constructor(private ctx: ServiceContext) {}

  private get mem(): Map<string, MemEntry> {
    let m = memByCtx.get(this.ctx.db);
    if (!m) memByCtx.set(this.ctx.db, (m = new Map()));
    return m;
  }

  get(key: string): { body: unknown; fetched_at_utc: string; expires_at_utc: string; expired: boolean } | undefined {
    const k = `${this.ctx.provider.source}|${key}`;
    const m = this.mem.get(k);
    if (m) return { body: JSON.parse(m.body), fetched_at_utc: m.fetched_at_utc, expires_at_utc: m.expires_at_utc, expired: Date.parse(m.expires_at_utc) <= this.ctx.now().getTime() };
    const r = this.ctx.db.get<{ body: string; fetched_at_utc: string; expires_at_utc: string }>('SELECT body, fetched_at_utc, expires_at_utc FROM http_cache WHERE key = ?', [k]);
    if (!r) return undefined;
    return { body: JSON.parse(r.body), fetched_at_utc: r.fetched_at_utc, expires_at_utc: r.expires_at_utc, expired: Date.parse(r.expires_at_utc) <= this.ctx.now().getTime() };
  }

  set(key: string, body: unknown, ttlSeconds: number) {
    const k = `${this.ctx.provider.source}|${key}`;
    const now = this.ctx.now();
    const json = JSON.stringify(body);
    const entry = { body: json, fetched_at_utc: now.toISOString(), expires_at_utc: new Date(now.getTime() + ttlSeconds * 1000).toISOString() };
    if (json.length > CACHE_MAX_PERSIST_BYTES) {
      // Grande: sólo en memoria (sigue sirviendo de respaldo sin conexión mientras POLY esté abierto).
      if (this.mem.size >= 200) this.mem.delete(this.mem.keys().next().value!);
      this.mem.set(k, entry);
      this.ctx.db.run('DELETE FROM http_cache WHERE key = ?', [k]);
      return;
    }
    this.mem.delete(k);
    this.ctx.db.run('INSERT OR REPLACE INTO http_cache(key, body, source, fetched_at_utc, expires_at_utc) VALUES (?,?,?,?,?)', [
      k, json, this.ctx.provider.source, entry.fetched_at_utc, entry.expires_at_utc,
    ]);
  }

  /**
   * Limpieza al arrancar: quita de la base las respuestas grandes y las vencidas hace más de 7 días.
   * Devuelve los bytes liberados (si son muchos, quien llama compacta con VACUUM).
   */
  prune(): number {
    const cutoff = new Date(this.ctx.now().getTime() - 7 * 86400_000).toISOString();
    const r = this.ctx.db.get<{ bytes: number }>('SELECT COALESCE(SUM(length(body)),0) AS bytes FROM http_cache WHERE length(body) > ? OR expires_at_utc < ?', [CACHE_MAX_PERSIST_BYTES, cutoff]);
    const bytes = Number(r?.bytes ?? 0);
    if (bytes > 0) this.ctx.db.run('DELETE FROM http_cache WHERE length(body) > ? OR expires_at_utc < ?', [CACHE_MAX_PERSIST_BYTES, cutoff]);
    return bytes;
  }

  /**
   * Obtiene de la red con caché. Si la red falla y hay copia (aunque esté vencida), la devuelve marcada.
   * Nunca presenta datos de caché como recién capturados: devuelve fetched_at_utc original.
   */
  async fetch<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<{ data: T; from_cache: boolean; stale: boolean; fetched_at_utc: string; expires_at_utc: string; error?: string }> {
    const c = this.get(key);
    if (c && !c.expired) return { data: c.body as T, from_cache: true, stale: false, fetched_at_utc: c.fetched_at_utc, expires_at_utc: c.expires_at_utc };
    try {
      const data = await loader();
      this.set(key, data, ttlSeconds);
      const fetched = nowIso(this.ctx);
      return { data, from_cache: false, stale: false, fetched_at_utc: fetched, expires_at_utc: new Date(Date.parse(fetched) + ttlSeconds * 1000).toISOString() };
    } catch (e) {
      if (c) {
        this.ctx.log('warn', `Red no disponible para ${key}; usando caché vencida de ${c.fetched_at_utc}`);
        return { data: c.body as T, from_cache: true, stale: true, fetched_at_utc: c.fetched_at_utc, expires_at_utc: c.expires_at_utc, error: (e as Error).message };
      }
      throw e;
    }
  }

  stats() {
    const r = this.ctx.db.get<{ n: number; bytes: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(length(body)),0) AS bytes FROM http_cache');
    const expired = this.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM http_cache WHERE expires_at_utc <= ?', [nowIso(this.ctx)]);
    return { entries: Number(r?.n ?? 0), bytes: Number(r?.bytes ?? 0), expired: Number(expired?.n ?? 0) };
  }

  clear() {
    this.mem.clear();
    this.ctx.db.run('DELETE FROM http_cache');
  }
}
