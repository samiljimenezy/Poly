/**
 * Cliente HTTP con límite de tiempo, reintentos acotados, respeto de 429/Retry-After
 * e intervalo mínimo entre peticiones por host. Sin dependencias de Electron.
 */
export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type ConnectorErrorKind = 'network' | 'timeout' | 'rate_limit' | 'http' | 'parse' | 'validation';

export class ConnectorError extends Error {
  constructor(
    public kind: ConnectorErrorKind,
    message: string,
    public status?: number,
    public url?: string,
  ) {
    super(message);
    this.name = 'ConnectorError';
  }
}

export interface HttpOptions {
  timeoutMs?: number;
  maxRetries?: number;
  minIntervalMs?: number;
  baseBackoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class HttpClient {
  private lastRequestAt = new Map<string, number>();
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly minIntervalMs: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(private fetchImpl: FetchLike, opts: HttpOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 12000;
    this.maxRetries = opts.maxRetries ?? 2;
    this.minIntervalMs = opts.minIntervalMs ?? 150;
    this.baseBackoffMs = opts.baseBackoffMs ?? 600;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  private async throttle(host: string) {
    const last = this.lastRequestAt.get(host) ?? 0;
    const now = this.now();
    // Reserva el turno antes de esperar: las peticiones simultáneas también respetan el intervalo por host.
    const slot = Math.max(now, last + this.minIntervalMs);
    this.lastRequestAt.set(host, slot);
    if (slot > now) await this.sleep(slot - now);
  }

  async getJson<T = unknown>(url: string): Promise<T> {
    return this.requestJson<T>('GET', url);
  }

  async postJson<T = unknown>(url: string, body: unknown): Promise<T> {
    return this.requestJson<T>('POST', url, JSON.stringify(body));
  }

  /** Texto plano (RSS/XML). Mismos reintentos y límites que JSON. */
  async getText(url: string): Promise<string> {
    return this.requestJson<string>('GET', url, undefined, true);
  }

  private async requestJson<T>(method: string, url: string, body?: string, asText = false): Promise<T> {
    const host = new URL(url).host;
    let attempt = 0;
    let lastErr: ConnectorError | undefined;
    while (attempt <= this.maxRetries) {
      await this.throttle(host);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers: { 'user-agent': 'POLY/1 (personal, read-only)', accept: asText ? 'application/rss+xml, application/xml, text/xml, */*' : 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
          body,
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.status === 429) {
          const ra = Number(res.headers.get('retry-after'));
          const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30000) : this.baseBackoffMs * 2 ** attempt;
          lastErr = new ConnectorError('rate_limit', `Límite de tasa (429) en ${host}`, 429, url);
          this.log(`429 ${url} — espera ${waitMs} ms`);
          if (attempt < this.maxRetries) await this.sleep(waitMs);
          attempt++;
          continue;
        }
        const text = await res.text();
        if (!res.ok) {
          const err = new ConnectorError('http', `HTTP ${res.status} en ${host}: ${text.slice(0, 160)}`, res.status, url);
          if (res.status >= 500 && attempt < this.maxRetries) {
            lastErr = err;
            await this.sleep(this.baseBackoffMs * 2 ** attempt);
            attempt++;
            continue;
          }
          throw err;
        }
        if (asText) return text as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new ConnectorError('parse', `Respuesta no JSON de ${host}`, res.status, url);
        }
      } catch (e) {
        clearTimeout(timer);
        if (e instanceof ConnectorError) {
          if (e.kind === 'http' || e.kind === 'parse') throw e;
          lastErr = e;
        } else {
          const aborted = (e as { name?: string })?.name === 'AbortError';
          lastErr = new ConnectorError(aborted ? 'timeout' : 'network', aborted ? `Tiempo agotado (${this.timeoutMs} ms) en ${host}` : `Sin conexión con ${host}: ${(e as Error)?.message ?? e}`, undefined, url);
        }
        this.log(`fallo ${method} ${url}: ${lastErr.message}`);
        if (attempt < this.maxRetries) await this.sleep(this.baseBackoffMs * 2 ** attempt);
        attempt++;
      }
    }
    throw lastErr ?? new ConnectorError('network', 'Error desconocido', undefined, url);
  }
}

export function qs(params: Record<string, string | number | boolean | undefined | null | (string | number)[]>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}
