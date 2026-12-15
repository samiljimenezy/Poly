/**
 * Canal público del mercado en tiempo real (CLOB WebSocket de Polymarket), sólo lectura.
 * - wss://ws-subscriptions-clob.polymarket.com/ws/market, sin cuenta.
 * - Suscripción `{ assets_ids, type: 'market', custom_feature_enabled: true }`; `PING` cada 10 s (responde `PONG`).
 * - Eventos: `book` (libro completo al suscribirse y tras cada operación), `price_change` (órdenes nuevas o canceladas;
 *   size "0" = nivel eliminado), `last_trade_price` (operación casada), `best_bid_ask`, `tick_size_change`, `market_resolved`.
 * - Cada ventana Up/Down tiene tokens nuevos: al cambiar de tokens se reconecta con la suscripción nueva.
 * - Si nadie lo pide en 90 s, se cierra. Sin datos (ni PONG) en 40 s ⇒ reconecta. Reintentos 2 → 30 s.
 * El libro de aquí sustituye al REST mientras esté al día; si no, LiveService vuelve a `POST /books`.
 */
import type { WsCtor } from './rtds';

export const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
const STALL_MS = 40_000;
const IDLE_MS = 90_000;
const MAX_TRADES = 200;

type Level = { price: string; size: string };
export interface WsBook { asset_id: string; bids: Level[]; asks: Level[]; updated_ms: number; hash?: string }
export interface WsTrade { asset_id: string; price: string; size: string; side: 'BUY' | 'SELL'; t_ms: number }

export interface MarketFeed {
  /** Pide los libros de estos tokens (abre/cambia la suscripción si hace falta). */
  want(assetIds: string[]): void;
  /** Libro al día (recibido por el canal) o undefined. */
  book(assetId: string): WsBook | undefined;
  trades(assetIds: string[], fromMs: number): WsTrade[];
  status(): { connected: boolean; last_msg_ms: number | null; error: string | null; assets: string[] };
  close(): void;
}

export interface ClobWsOptions {
  WebSocket?: WsCtor;
  log?: (msg: string) => void;
  now?: () => number;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
  setTimeout?: typeof setTimeout;
}

/** Aplica un cambio de nivel a una lista ordenada (bids de mayor a menor, asks de menor a mayor). */
export function applyLevel(levels: Level[], price: string, size: string, desc: boolean): Level[] {
  const p = Number(price);
  const out = levels.filter((l) => Number(l.price) !== p);
  if (Number(size) > 0) out.push({ price, size });
  out.sort((a, b) => (desc ? Number(b.price) - Number(a.price) : Number(a.price) - Number(b.price)));
  return out;
}

const sortLevels = (ls: unknown, desc: boolean): Level[] =>
  (Array.isArray(ls) ? ls : [])
    .map((l) => ({ price: String((l as Level).price), size: String((l as Level).size) }))
    .filter((l) => Number(l.size) > 0 && Number(l.price) > 0 && Number(l.price) < 1)
    .sort((a, b) => (desc ? Number(b.price) - Number(a.price) : Number(a.price) - Number(b.price)));

export class ClobMarketFeed implements MarketFeed {
  private ws: { readyState: number; send(d: string): void; close(): void; onopen: ((e: unknown) => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null } | null = null;
  private assets: string[] = [];
  private books = new Map<string, WsBook>();
  private tradeLog: WsTrade[] = [];
  private lastMsg: number | null = null;
  private lastWant = 0;
  private error: string | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryMs = 2000;
  private reconnecting = false;
  private closed = false;
  private o: Required<Omit<ClobWsOptions, 'WebSocket' | 'log'>> & Pick<ClobWsOptions, 'WebSocket' | 'log'>;

  constructor(opts: ClobWsOptions = {}) {
    this.o = {
      WebSocket: opts.WebSocket ?? (globalThis as unknown as { WebSocket?: WsCtor }).WebSocket,
      log: opts.log,
      now: opts.now ?? Date.now,
      setInterval: opts.setInterval ?? setInterval,
      clearInterval: opts.clearInterval ?? clearInterval,
      setTimeout: opts.setTimeout ?? setTimeout,
    };
  }

  want(assetIds: string[]) {
    this.lastWant = this.o.now();
    if (this.closed) return;
    const ids = [...new Set(assetIds.filter(Boolean))].sort();
    if (!ids.length) return;
    if (ids.join() !== this.assets.join()) {
      // Tokens nuevos (otra ventana u otra moneda): suscripción nueva desde cero.
      this.assets = ids;
      this.books.clear();
      this.teardown();
      this.reconnecting = false;
      this.retryMs = 2000;
      this.connect();
    } else if (!this.ws && !this.reconnecting) {
      this.connect();
    }
  }

  book(assetId: string) {
    return this.books.get(assetId);
  }

  trades(assetIds: string[], fromMs: number) {
    const set = new Set(assetIds);
    return this.tradeLog.filter((t) => set.has(t.asset_id) && t.t_ms >= fromMs);
  }

  status() {
    return { connected: this.ws?.readyState === 1, last_msg_ms: this.lastMsg, error: this.error, assets: this.assets };
  }

  close() {
    this.closed = true;
    this.teardown();
  }

  private connect() {
    if (!this.o.WebSocket) {
      this.error = 'este equipo no tiene WebSocket disponible';
      return;
    }
    try {
      const ws = new this.o.WebSocket(CLOB_WS_URL);
      this.ws = ws;
      ws.onopen = () => {
        this.error = null;
        this.retryMs = 2000;
        this.lastMsg = this.o.now();
        ws.send(JSON.stringify({ assets_ids: this.assets, type: 'market', custom_feature_enabled: true }));
        this.pingTimer = this.o.setInterval(() => this.heartbeat(), 10_000);
      };
      ws.onmessage = (ev) => this.onMessage(ev.data);
      ws.onerror = () => { this.error = 'error de conexión con el canal de mercado de Polymarket'; };
      ws.onclose = () => this.scheduleReconnect();
    } catch (e) {
      this.error = (e as Error).message;
      this.scheduleReconnect();
    }
  }

  private heartbeat() {
    const now = this.o.now();
    if (now - this.lastWant > IDLE_MS) {
      this.assets = [];
      this.books.clear();
      this.teardown();
      return;
    }
    if (this.lastMsg !== null && now - this.lastMsg > STALL_MS) {
      this.o.log?.('canal de mercado sin datos 40 s: reconectando');
      this.books.clear();
      this.ws?.close();
      return;
    }
    try { this.ws?.send('PING'); } catch { /* se reconecta al cerrarse */ }
  }

  /** Procesa un mensaje (objeto o lista de objetos). Público para pruebas. */
  onMessage(raw: unknown) {
    if (typeof raw !== 'string') return;
    this.lastMsg = this.o.now();
    if (raw === 'PONG' || raw[0] !== '{' && raw[0] !== '[') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    for (const m of Array.isArray(parsed) ? parsed : [parsed]) this.apply(m as Record<string, unknown>);
  }

  private apply(m: Record<string, unknown>) {
    const now = this.o.now();
    switch (m.event_type) {
      case 'book': {
        const id = String(m.asset_id ?? '');
        if (!this.assets.includes(id)) return;
        this.books.set(id, { asset_id: id, bids: sortLevels(m.bids, true), asks: sortLevels(m.asks, false), updated_ms: now, hash: m.hash as string | undefined });
        return;
      }
      case 'price_change': {
        for (const c of (Array.isArray(m.price_changes) ? m.price_changes : []) as Record<string, unknown>[]) {
          const id = String(c.asset_id ?? '');
          const b = this.books.get(id);
          if (!b) continue; // sin libro base: se espera al próximo `book`
          const price = String(c.price);
          const size = String(c.size);
          if (c.side === 'BUY') b.bids = applyLevel(b.bids, price, size, true);
          else if (c.side === 'SELL') b.asks = applyLevel(b.asks, price, size, false);
          b.updated_ms = now;
        }
        return;
      }
      case 'last_trade_price': {
        const id = String(m.asset_id ?? '');
        if (!this.assets.includes(id)) return;
        const t = Number(m.timestamp);
        this.tradeLog.push({ asset_id: id, price: String(m.price), size: String(m.size), side: m.side === 'SELL' ? 'SELL' : 'BUY', t_ms: Number.isFinite(t) && t > 0 ? (t < 1e12 ? t * 1000 : t) : now });
        if (this.tradeLog.length > MAX_TRADES) this.tradeLog.splice(0, this.tradeLog.length - MAX_TRADES);
        return;
      }
      default:
        return;
    }
  }

  private teardown() {
    if (this.pingTimer) this.o.clearInterval(this.pingTimer);
    this.pingTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      try { ws.close(); } catch { /* ya cerrado */ }
    }
  }

  private scheduleReconnect() {
    this.teardown();
    this.books.clear();
    if (this.closed || this.reconnecting || !this.assets.length) return;
    this.reconnecting = true;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.o.setTimeout(() => {
      this.reconnecting = false;
      if (this.o.now() - this.lastWant > IDLE_MS) { this.assets = []; return; }
      if (!this.closed && this.assets.length && !this.ws) this.connect();
    }, wait);
  }
}
