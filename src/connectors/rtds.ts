/**
 * Precio en tiempo real del subyacente desde el Real-Time Data Socket público de Polymarket (RTDS).
 * - wss://ws-live-data.polymarket.com, sin autenticación.
 * - Tema `crypto_prices_chainlink` (símbolos `btc/usd`…): el precio que muestra Polymarket en Up/Down.
 * - Tema `crypto_prices` (Binance, `btcusdt`…) como segunda opción en el mismo socket.
 * - Hay que enviar el texto `PING` cada 5 s. Si no llegan datos en 45 s se reconecta (el socket puede quedarse
 *   «conectado» sin datos). Reintentos con espera creciente (2 → 30 s).
 * Polymarket anunció que estos temas se sustituirán por PolyBolt, que exige credenciales de la API creadas con la
 * billetera (fuera de alcance). Si RTDS deja de responder, LiveService usa Binance por REST y lo indica.
 * Sólo lee; no envía nada más que la suscripción y PING.
 */
import type { LivePriceSource, LiveTick } from '../shared/contracts';
import type { UpDownAsset } from './updown';

export const RTDS_URL = 'wss://ws-live-data.polymarket.com';
const CHAINLINK_SYMBOL: Record<string, string> = { btc: 'btc/usd', eth: 'eth/usd', sol: 'sol/usd', xrp: 'xrp/usd' };
const BINANCE_SYMBOL: Record<string, string> = { btc: 'btcusdt', eth: 'ethusdt', sol: 'solusdt', xrp: 'xrpusdt' };
const KEEP_MS = 15 * 60 * 1000;
const STALL_MS = 45_000;
const IDLE_MS = 90_000;

export interface PriceFeed {
  /** Indica qué moneda se está mirando (abre la conexión si hace falta). */
  want(asset: UpDownAsset): void;
  /** Ticks recibidos desde `fromMs` (ms), ordenados. */
  ticks(asset: UpDownAsset, fromMs: number): LiveTick[];
  status(): { connected: boolean; last_data_ms: number | null; error: string | null };
  close(): void;
}

type WsLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};
export type WsCtor = new (url: string) => WsLike;

export interface RtdsOptions {
  WebSocket?: WsCtor;
  log?: (msg: string) => void;
  now?: () => number;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
  setTimeout?: typeof setTimeout;
}

/** Convierte un mensaje RTDS en tick (o null si no es una actualización de precio válida). */
export function parseRtdsMessage(raw: unknown): { symbol: string; tick: Omit<LiveTick, 'source'>; source: LivePriceSource } | null {
  if (typeof raw !== 'string' || raw.length < 2 || raw[0] !== '{') return null;
  let m: { topic?: string; payload?: { symbol?: string; timestamp?: number; value?: number | string } };
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  const source: LivePriceSource | null = m.topic === 'crypto_prices_chainlink' ? 'chainlink' : m.topic === 'crypto_prices' ? 'binance-rtds' : null;
  const p = m.payload;
  if (!source || !p || typeof p.symbol !== 'string') return null;
  const price = Number(p.value);
  const t = Number(p.timestamp);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(t) || t <= 0) return null;
  return { symbol: p.symbol.toLowerCase(), tick: { t_ms: t, price }, source };
}

export class RtdsPriceFeed implements PriceFeed {
  private ws: WsLike | null = null;
  private wanted = new Set<UpDownAsset>();
  private lastWant = 0;
  private data = new Map<string, LiveTick[]>(); // clave: asset
  private lastData: number | null = null;
  private error: string | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryMs = 2000;
  private reconnecting = false;
  private closed = false;
  private o: Required<Omit<RtdsOptions, 'WebSocket' | 'log'>> & Pick<RtdsOptions, 'WebSocket' | 'log'>;

  constructor(opts: RtdsOptions = {}) {
    this.o = {
      WebSocket: opts.WebSocket ?? (globalThis as unknown as { WebSocket?: WsCtor }).WebSocket,
      log: opts.log,
      now: opts.now ?? Date.now,
      setInterval: opts.setInterval ?? setInterval,
      clearInterval: opts.clearInterval ?? clearInterval,
      setTimeout: opts.setTimeout ?? setTimeout,
    };
  }

  want(asset: UpDownAsset) {
    this.lastWant = this.o.now();
    if (this.closed) return;
    const isNew = !this.wanted.has(asset);
    this.wanted.add(asset);
    if (!this.ws && !this.reconnecting) this.connect();
    else if (isNew && this.ws?.readyState === 1) this.subscribe([asset]);
  }

  ticks(asset: UpDownAsset, fromMs: number): LiveTick[] {
    return (this.data.get(asset) ?? []).filter((t) => t.t_ms >= fromMs);
  }

  status() {
    return { connected: this.ws?.readyState === 1, last_data_ms: this.lastData, error: this.error };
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
      const ws = new this.o.WebSocket(RTDS_URL);
      this.ws = ws;
      ws.onopen = () => {
        this.error = null;
        this.retryMs = 2000;
        this.openedAt = this.o.now();
        this.lastData = this.lastData ?? this.o.now();
        this.subscribe([...this.wanted]);
        this.pingTimer = this.o.setInterval(() => this.heartbeat(), 5000);
      };
      ws.onmessage = (ev) => this.onMessage(ev.data);
      ws.onerror = () => { this.error = 'error de conexión con el canal en vivo de Polymarket'; };
      ws.onclose = () => this.scheduleReconnect();
    } catch (e) {
      this.error = (e as Error).message;
      this.scheduleReconnect();
    }
  }

  private subscribe(assets: UpDownAsset[]) {
    if (!this.ws || this.ws.readyState !== 1 || !assets.length) return;
    const subs = assets.flatMap((a) => [
      { topic: 'crypto_prices_chainlink', type: '*', filters: JSON.stringify({ symbol: CHAINLINK_SYMBOL[a] }) },
      { topic: 'crypto_prices', type: 'update', filters: BINANCE_SYMBOL[a] },
    ]);
    this.ws.send(JSON.stringify({ action: 'subscribe', subscriptions: subs }));
  }

  private heartbeat() {
    const now = this.o.now();
    if (now - this.lastWant > IDLE_MS) {
      // Nadie mira el mercado en vivo: se cierra hasta que vuelva a pedirse.
      this.wanted.clear();
      this.teardown();
      return;
    }
    // 0.18.0: el silencio se mide desde el último dato O desde que se abrió esta conexión (antes, tras reconectar,
    // el dato viejo hacía cerrar la conexión nueva a los 5 s, en bucle). Los silencios seguidos espacian los reintentos.
    const since = Math.max(this.lastData ?? 0, this.openedAt);
    if (this.openedAt && now - since > STALL_MS) {
      this.stalls++;
      if ((this.stalls & (this.stalls - 1)) === 0) this.o.log?.(`RTDS sin datos 45 s (${this.stalls} seguidas): reintento en ${Math.round(this.stallWait() / 1000)} s`);
      this.error = 'el canal público de precios de Polymarket no envía datos (puede estar cerrado); se reintenta cada vez más espaciado';
      this.ws?.close();
      return;
    }
    try { this.ws?.send('PING'); } catch { /* se reconecta al cerrarse */ }
  }

  private onMessage(raw: unknown) {
    const m = parseRtdsMessage(raw);
    if (!m) return;
    const asset = (Object.keys(CHAINLINK_SYMBOL).find((a) => CHAINLINK_SYMBOL[a] === m.symbol || BINANCE_SYMBOL[a] === m.symbol)) as UpDownAsset | undefined;
    if (!asset) return;
    this.lastData = this.o.now();
    this.stalls = 0;
    const arr = this.data.get(asset) ?? [];
    arr.push({ ...m.tick, source: m.source });
    if (arr.length > 1 && arr[arr.length - 2]!.t_ms > m.tick.t_ms) arr.sort((a, b) => a.t_ms - b.t_ms);
    const cut = this.o.now() - KEEP_MS;
    while (arr.length && arr[0]!.t_ms < cut) arr.shift();
    this.data.set(asset, arr);
  }

  private stalls = 0;
  private openedAt = 0;
  /** Espera tras silencios seguidos: el primero reconecta enseguida; luego 45 s, 90 s, 3 min… hasta 10 min. */
  private stallWait() { return this.stalls <= 1 ? this.retryMs : Math.min(STALL_MS * 2 ** (this.stalls - 2), 600_000); }

  private teardown() {
    this.openedAt = 0;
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
    if (this.closed || this.reconnecting || !this.wanted.size) return;
    this.reconnecting = true;
    const wait = this.stalls ? this.stallWait() : this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.o.setTimeout(() => {
      this.reconnecting = false;
      if (this.o.now() - this.lastWant > IDLE_MS) this.wanted.clear(); // nadie mira: no reconectar
      if (!this.closed && this.wanted.size) this.connect();
    }, wait);
  }
}
