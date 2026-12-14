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
export class Cache {
  constructor(private ctx: ServiceContext) {}

  get(key: string): { body: unknown; fetched_at_utc: string; expires_at_utc: string; expired: boolean } | undefined {
    const k = `${this.ctx.provider.source}|${key}`;
    const r = this.ctx.db.get<{ body: string; fetched_at_utc: string; expires_at_utc: string }>('SELECT body, fetched_at_utc, expires_at_utc FROM http_cache WHERE key = ?', [k]);
    if (!r) return undefined;
    return { body: JSON.parse(r.body), fetched_at_utc: r.fetched_at_utc, expires_at_utc: r.expires_at_utc, expired: Date.parse(r.expires_at_utc) <= this.ctx.now().getTime() };
  }

  set(key: string, body: unknown, ttlSeconds: number) {
    const k = `${this.ctx.provider.source}|${key}`;
    const now = this.ctx.now();
    this.ctx.db.run('INSERT OR REPLACE INTO http_cache(key, body, source, fetched_at_utc, expires_at_utc) VALUES (?,?,?,?,?)', [
      k, JSON.stringify(body), this.ctx.provider.source, now.toISOString(), new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
    ]);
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
    this.ctx.db.run('DELETE FROM http_cache');
  }
}
