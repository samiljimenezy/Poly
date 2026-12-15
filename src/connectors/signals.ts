/**
 * Fuentes públicas de señales en vivo (0.12.0). Todas sin clave ni sesión; sólo lectura.
 *  - Binance contado: velas de 1 s (`/api/v3/klines?interval=1s`, mismas columnas que la historia) y libro top-5 (`/api/v3/depth`).
 *  - Binance futuros USD-M: velas de 1 min (`/fapi/v1/klines`), precio de marca y financiamiento (`/fapi/v1/premiumIndex`),
 *    interés abierto (`/fapi/v1/openInterest`) y liquidaciones (socket público `!forceOrder@arr`).
 *  - Coinbase Exchange: último precio (`/products/{BTC-USD}/ticker`) para la diferencia con Binance.
 *  - Calendario económico: JSON semanal público de Forex Factory (fuente no oficial; sólo eventos de EE. UU. de impacto alto).
 *  - Titulares: RSS públicos de CoinDesk, Cointelegraph y The Block (sólo título y hora; sin scraping de páginas).
 * Se consulta en cada momento medido (no hay conexiones permanentes salvo las liquidaciones).
 */
import type { HttpClient } from './http';
import { qs } from './http';
import { hashString, mulberry32 } from '../shared/rng';
import { simPrice } from './fixtures-updown';
import type { WsCtor } from './rtds';

export type SigAsset = 'btc' | 'eth' | 'sol';
export const SIG_ASSETS: SigAsset[] = ['btc', 'eth', 'sol'];
const SYM: Record<SigAsset, string> = { btc: 'BTCUSDT', eth: 'ETHUSDT', sol: 'SOLUSDT' };
const CB: Record<SigAsset, string> = { btc: 'BTC-USD', eth: 'ETH-USD', sol: 'SOL-USD' };

export interface Candle { t: number; close: number; vol: number; buy: number }
export interface CalendarEvent { time_sec: number; title: string; country: string; impact: string }
export interface Headline { time_sec: number; title: string; source: string; link: string | null }

export const RSS_FEEDS: { name: string; url: string }[] = [
  { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  { name: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  { name: 'The Block', url: 'https://www.theblock.co/rss.xml' },
];
export const CALENDAR_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';

export interface SignalSource {
  readonly simulated: boolean;
  /** Velas de 1 s del contado en [from, to). */
  spotSeconds(asset: SigAsset, from: number, to: number): Promise<Candle[]>;
  /** Velas de 1 min de futuros en [from, to). */
  futuresMinutes(asset: SigAsset, from: number, to: number): Promise<Candle[]>;
  depth(asset: SigAsset): Promise<{ bid_qty: number; ask_qty: number }>;
  premium(asset: SigAsset): Promise<{ mark: number; index: number; funding_rate: number }>;
  openInterest(asset: SigAsset): Promise<number>;
  coinbase(asset: SigAsset): Promise<number>;
  calendar(): Promise<CalendarEvent[]>;
  headlines(): Promise<Headline[]>;
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };

function rowsToCandles(rows: unknown, step: number, from: number, to: number): Candle[] {
  if (!Array.isArray(rows)) throw new Error('respuesta de velas no válida');
  const out: Candle[] = [];
  for (const r of rows as unknown[][]) {
    const ot = num(r[0]);
    const t = Math.floor(ot > 1e14 ? ot / 1e6 : ot / 1000);
    const c = num(r[4]);
    if (!(c > 0) || t < from || t >= to) continue;
    out.push({ t, close: c, vol: num(r[5]) || 0, buy: num(r[9]) || 0 });
  }
  void step;
  return out;
}

/** Extrae título, fecha y enlace de cada <item> de un RSS. Tolera CDATA. */
export function parseRss(xml: string, source: string): Headline[] {
  const out: Headline[] = [];
  const items = xml.split(/<item[\s>]/i).slice(1);
  const tag = (s: string, name: string) => {
    const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(s);
    if (!m) return null;
    return m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  };
  for (const it of items.slice(0, 60)) {
    const title = tag(it, 'title');
    const date = tag(it, 'pubDate') ?? tag(it, 'dc:date');
    const t = date ? Date.parse(date) : NaN;
    if (!title || !Number.isFinite(t)) continue;
    out.push({ time_sec: Math.floor(t / 1000), title: title.slice(0, 300), source, link: tag(it, 'link') });
  }
  return out;
}

export function parseCalendar(raw: unknown): CalendarEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarEvent[] = [];
  for (const e of raw as Record<string, unknown>[]) {
    const t = Date.parse(String(e.date ?? ''));
    if (!Number.isFinite(t)) continue;
    out.push({ time_sec: Math.floor(t / 1000), title: String(e.title ?? '').slice(0, 200), country: String(e.country ?? ''), impact: String(e.impact ?? '') });
  }
  return out.sort((a, b) => a.time_sec - b.time_sec);
}

export class PublicSignalSource implements SignalSource {
  readonly simulated = false;
  constructor(private http: HttpClient) {}

  async spotSeconds(asset: SigAsset, from: number, to: number) {
    const out: Candle[] = [];
    for (let a = from; a < to; a += 1000) {
      const q = qs({ symbol: SYM[asset], interval: '1s', startTime: a * 1000, endTime: (Math.min(a + 1000, to) - 1) * 1000 + 999, limit: 1000 });
      let rows: unknown;
      try { rows = await this.http.getJson(`https://api.binance.com/api/v3/klines${q}`); } catch { rows = await this.http.getJson(`https://data-api.binance.vision/api/v3/klines${q}`); }
      out.push(...rowsToCandles(rows, 1, from, to));
    }
    return out;
  }

  async futuresMinutes(asset: SigAsset, from: number, to: number) {
    const q = qs({ symbol: SYM[asset], interval: '1m', startTime: from * 1000, endTime: to * 1000 - 1, limit: 1500 });
    return rowsToCandles(await this.http.getJson(`https://fapi.binance.com/fapi/v1/klines${q}`), 60, from, to);
  }

  async depth(asset: SigAsset) {
    const q = qs({ symbol: SYM[asset], limit: 5 });
    let r: { bids?: unknown[][]; asks?: unknown[][] };
    try { r = await this.http.getJson(`https://api.binance.com/api/v3/depth${q}`); } catch { r = await this.http.getJson(`https://data-api.binance.vision/api/v3/depth${q}`); }
    const sum = (xs?: unknown[][]) => (xs ?? []).reduce((a, l) => a + (num(l[1]) || 0), 0);
    return { bid_qty: sum(r.bids), ask_qty: sum(r.asks) };
  }

  async premium(asset: SigAsset) {
    const r = await this.http.getJson<Record<string, unknown>>(`https://fapi.binance.com/fapi/v1/premiumIndex${qs({ symbol: SYM[asset] })}`);
    return { mark: num(r.markPrice), index: num(r.indexPrice), funding_rate: num(r.lastFundingRate) };
  }

  async openInterest(asset: SigAsset) {
    const r = await this.http.getJson<Record<string, unknown>>(`https://fapi.binance.com/fapi/v1/openInterest${qs({ symbol: SYM[asset] })}`);
    return num(r.openInterest);
  }

  async coinbase(asset: SigAsset) {
    const r = await this.http.getJson<Record<string, unknown>>(`https://api.exchange.coinbase.com/products/${CB[asset]}/ticker`);
    return num(r.price);
  }

  async calendar() {
    return parseCalendar(await this.http.getJson(CALENDAR_URL));
  }

  async headlines() {
    const all: Headline[] = [];
    for (const f of RSS_FEEDS) {
      try { all.push(...parseRss(await this.http.getText(f.url), f.name)); } catch { /* una fuente caída no detiene a las demás */ }
    }
    return all.sort((a, b) => b.time_sec - a.time_sec);
  }
}

/** Señales SIMULADAS (modo demostración y pruebas): deterministas, siempre marcadas. */
export class SimulatedSignalSource implements SignalSource {
  readonly simulated = true;
  constructor(private clock: () => number = () => Math.floor(Date.now() / 1000)) {}
  private r(seed: string) { return mulberry32(hashString(seed)); }
  async spotSeconds(asset: SigAsset, from: number, to: number) {
    const out: Candle[] = [];
    for (let t = from; t < Math.min(to, this.clock()); t++) {
      const g = this.r(`${asset}|${t}`);
      const vol = 0.5 + 2 * g();
      const c = simPrice(asset, t) * (1 + 0.00004 * (g() + g() - 1));
      out.push({ t, close: c, vol, buy: vol * (0.3 + 0.4 * g()) });
    }
    return out;
  }
  async futuresMinutes(asset: SigAsset, from: number, to: number) {
    const out: Candle[] = [];
    for (let t = Math.ceil(from / 60) * 60; t < Math.min(to, this.clock() - 60); t += 60) {
      const g = this.r(`f|${asset}|${t}`);
      const vol = 50 + 100 * g();
      out.push({ t, close: simPrice(asset, t + 59) * 1.0003, vol, buy: vol * (0.35 + 0.3 * g()) });
    }
    return out;
  }
  async depth(asset: SigAsset) { const g = this.r(`d|${asset}|${Math.floor(this.clock() / 5)}`); return { bid_qty: 5 + 10 * g(), ask_qty: 5 + 10 * g() }; }
  async premium(asset: SigAsset) { const p = simPrice(asset, this.clock()); return { mark: p * 1.0003, index: p, funding_rate: 0.0001 }; }
  async openInterest(asset: SigAsset) { return 80000 + 2000 * Math.sin(this.clock() / 3600 + hashString(asset)); }
  async coinbase(asset: SigAsset) { return simPrice(asset, this.clock()) * 1.0002; }
  async calendar() { const d = Math.floor(this.clock() / 86400) * 86400; return [{ time_sec: d + 86400 + 12.5 * 3600, title: 'IPC de EE. UU. (simulado)', country: 'USD', impact: 'High' }]; }
  async headlines() { return [{ time_sec: this.clock() - 600, title: 'Titular de ejemplo (simulado)', source: 'Demostración', link: null }]; }
}

/**
 * Liquidaciones de futuros en tiempo real (socket público de Binance, todas las monedas). Guarda 15 min.
 * `SELL` = se liquidó una posición larga (presión vendedora); `BUY` = una corta.
 */
export class LiquidationFeed {
  private ws: { readyState: number; close(): void; onmessage: ((e: { data: unknown }) => void) | null; onclose: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onopen: ((e: unknown) => void) | null } | null = null;
  private items: { t: number; asset: SigAsset; side: 'long' | 'short'; usd: number }[] = [];
  private retry = 2000;
  private closed = false;
  lastData: number | null = null;
  error: string | null = null;
  constructor(private WS: WsCtor | undefined = (globalThis as unknown as { WebSocket?: WsCtor }).WebSocket, private now: () => number = () => Date.now()) {}

  start() {
    if (this.ws || this.closed) return;
    if (!this.WS) { this.error = 'WebSocket no disponible'; return; }
    try {
      const ws = new this.WS('wss://fstream.binance.com/ws/!forceOrder@arr');
      this.ws = ws as never;
      ws.onopen = () => { this.error = null; this.retry = 2000; };
      ws.onmessage = (e) => this.onMessage(e.data);
      ws.onerror = () => { this.error = 'error en el socket de liquidaciones'; };
      ws.onclose = () => { this.ws = null; if (!this.closed) setTimeout(() => this.start(), (this.retry = Math.min(this.retry * 2, 60000))); };
    } catch (e) { this.error = (e as Error).message; }
  }

  onMessage(raw: unknown) {
    if (typeof raw !== 'string') return;
    try {
      const m = JSON.parse(raw) as { o?: { s?: string; S?: string; q?: string; ap?: string; T?: number } };
      const o = m.o;
      const asset = (Object.keys(SYM) as SigAsset[]).find((a) => SYM[a] === o?.s);
      if (!o || !asset) return;
      const usd = num(o.q) * num(o.ap);
      if (!(usd > 0)) return;
      this.lastData = this.now();
      this.items.push({ t: Math.floor((o.T ?? this.now()) / 1000), asset, side: o.S === 'SELL' ? 'long' : 'short', usd });
      const cut = this.now() / 1000 - 900;
      while (this.items.length && this.items[0]!.t < cut) this.items.shift();
    } catch { /* mensaje no válido */ }
  }

  /** Dólares liquidados en [t − h, t). */
  sum(asset: SigAsset, t: number, h = 300) {
    let long = 0;
    let short = 0;
    for (const i of this.items) if (i.asset === asset && i.t >= t - h && i.t < t) { if (i.side === 'long') long += i.usd; else short += i.usd; }
    return { long, short };
  }

  connected() { return this.ws?.readyState === 1; }
  close() { this.closed = true; try { this.ws?.close(); } catch { /* ya cerrado */ } }
}
