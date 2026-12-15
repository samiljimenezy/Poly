/**
 * Conector de la API pública de Polymarket (sólo lectura, sin autenticación).
 * Rutas verificadas el 2026-12-13 en docs.polymarket.com — ver docs/API_SOURCES.md.
 */
import { ConnectorError, HttpClient, qs } from './http';
import type { SecondPrice } from '../analytics/updownModel';
import { BINANCE_SYMBOL, fetchBinanceKlines, fetchBinanceSeconds, type Kline, type UpDownAsset } from './updown';

export const GAMMA = 'https://gamma-api.polymarket.com';
export const CLOB = 'https://clob.polymarket.com';
export const DATA_API = 'https://data-api.polymarket.com';

type Raw = Record<string, unknown>;

export interface EventFilter {
  q?: string;
  status: 'open' | 'closed' | 'all';
  tag_slug?: string;
  end_date_min?: string;
  end_date_max?: string;
  order?: 'volume24hr' | 'endDate' | 'liquidity';
  cursor?: string;
  limit?: number;
}

export interface ClosedMarketFilter {
  end_date_min?: string;
  end_date_max?: string;
  tag_id?: number;
  limit: number;
}

export interface MarketProvider {
  readonly source: 'gamma-api' | 'fixture-simulado';
  listEvents(f: EventFilter): Promise<{ events: Raw[]; next_cursor?: string }>;
  getMarket(marketId: string): Promise<Raw>;
  getEvent(eventId: string): Promise<Raw>;
  getClarifications(marketId: string): Promise<Raw[]>;
  getBooks(tokenIds: string[]): Promise<Raw[]>;
  getPriceHistory(tokenId: string, interval: string, bucketSeconds?: number): Promise<Raw>;
  listClosedMarkets(f: ClosedMarketFilter): Promise<Raw[]>;
  /** Evento por slug; null si no existe (404). */
  getEventBySlug(slug: string): Promise<Raw | null>;
  /** Histórico de un token en un rango explícito [start, end) (máx. 15 días por petición según docs). */
  getPriceHistoryRange(tokenId: string, startSec: number, endSec: number, bucketSeconds: number): Promise<Raw>;
  /** Velas de 1 min del subyacente (referencia aproximada, NO fuente de resolución). */
  getReferenceKlines(asset: UpDownAsset, startSec: number, endSec: number): Promise<Kline[]>;
  /** Precios por segundo del subyacente en [start, end), para reproducir los promedios (TWAP) de inicio y cierre. */
  getReferenceSeconds(asset: UpDownAsset, startSec: number, endSec: number): Promise<SecondPrice[]>;
  /**
   * Operaciones públicas recientes de un mercado (Data API v2 `/v2/trades?condition=`), más recientes primero.
   * Sin cuenta. Campos usados: side, token_id, size, price, timestamp (s), outcome.
   */
  getTrades(conditionId: string, limit: number): Promise<Raw[]>;
  /** Reloj de la fuente (s). */
  nowSec(): number;
}

export class PolymarketProvider implements MarketProvider {
  readonly source = 'gamma-api' as const;
  constructor(private http: HttpClient) {}

  async listEvents(f: EventFilter) {
    const closed = f.status === 'open' ? false : f.status === 'closed' ? true : undefined;
    const order = f.order ?? 'volume24hr';
    const url = `${GAMMA}/events/keyset${qs({
      limit: Math.min(Math.max(f.limit ?? 30, 1), 100),
      closed,
      title_search: f.q?.trim() || undefined,
      tag_slug: f.tag_slug || undefined,
      end_date_min: f.end_date_min,
      end_date_max: f.end_date_max,
      order,
      ascending: order === 'endDate',
      after_cursor: f.cursor,
    })}`;
    const res = await this.http.getJson<Raw>(url);
    if (!res || !Array.isArray(res.events)) throw new ConnectorError('parse', 'Respuesta de /events/keyset sin campo "events"', 200, url);
    return { events: res.events as Raw[], next_cursor: typeof res.next_cursor === 'string' ? res.next_cursor : undefined };
  }

  async getMarket(marketId: string) {
    if (!/^\d+$/.test(marketId)) throw new ConnectorError('validation', `ID de mercado no válido: ${marketId}`);
    return this.http.getJson<Raw>(`${GAMMA}/markets/${marketId}`);
  }

  async getEvent(eventId: string) {
    if (!/^\d+$/.test(eventId)) throw new ConnectorError('validation', `ID de evento no válido: ${eventId}`);
    return this.http.getJson<Raw>(`${GAMMA}/events/${eventId}`);
  }

  async getClarifications(marketId: string) {
    const r = await this.http.getJson<unknown>(`${GAMMA}/market-clarifications${qs({ market_id: marketId, limit: 50 })}`);
    return Array.isArray(r) ? (r as Raw[]) : [];
  }

  async getBooks(tokenIds: string[]) {
    const ids = tokenIds.filter(Boolean).slice(0, 500);
    if (ids.length === 0) return [];
    const r = await this.http.postJson<unknown>(`${CLOB}/books`, ids.map((token_id) => ({ token_id })));
    return Array.isArray(r) ? (r as Raw[]) : [];
  }

  async getPriceHistory(tokenId: string, interval: string, bucketSeconds?: number) {
    const all: Raw[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let last: Raw = {};
    do {
      last = await this.http.getJson<Raw>(`${DATA_API}/v2/prices-history${qs({ token_id: tokenId, interval, bucket_seconds: bucketSeconds, cursor })}`);
      if (Array.isArray(last.data)) all.push(...(last.data as Raw[]));
      const pag = (last.pagination ?? {}) as Raw;
      cursor = pag.has_more && typeof pag.next_cursor === 'string' ? pag.next_cursor : undefined;
      pages++;
    } while (cursor && pages < 6);
    return { data: all, pagination: { has_more: Boolean(cursor), next_cursor: cursor ?? null } };
  }

  nowSec() {
    return Math.floor(Date.now() / 1000);
  }

  async getEventBySlug(slug: string) {
    if (!/^[a-z0-9-]{3,120}$/.test(slug)) throw new ConnectorError('validation', `Slug no válido: ${slug}`);
    try {
      return await this.http.getJson<Raw>(`${GAMMA}/events/slug/${slug}`);
    } catch (e) {
      if (e instanceof ConnectorError && e.kind === 'http' && e.status === 404) return null;
      throw e;
    }
  }

  async getTrades(conditionId: string, limit: number) {
    const r = await this.http.getJson<Raw>(`${DATA_API}/v2/trades${qs({ condition: conditionId, limit, taker_only: true })}`);
    if (!r || !Array.isArray(r.data)) throw new ConnectorError('parse', 'Respuesta de /v2/trades sin campo "data"', 200, `${DATA_API}/v2/trades`);
    return r.data as Raw[];
  }

  async getPriceHistoryRange(tokenId: string, startSec: number, endSec: number, bucketSeconds: number) {
    const all: Raw[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await this.http.getJson<Raw>(`${DATA_API}/v2/prices-history${qs({ token_id: tokenId, start: startSec, end: endSec, bucket_seconds: bucketSeconds, cursor })}`);
      if (Array.isArray(r.data)) all.push(...(r.data as Raw[]));
      const pag = (r.pagination ?? {}) as Raw;
      cursor = pag.has_more && typeof pag.next_cursor === 'string' ? pag.next_cursor : undefined;
      pages++;
    } while (cursor && pages < 6);
    return { data: all, pagination: { has_more: Boolean(cursor), next_cursor: cursor ?? null } };
  }

  async getReferenceKlines(asset: UpDownAsset, startSec: number, endSec: number) {
    return fetchBinanceKlines(this.http, BINANCE_SYMBOL[asset], startSec, endSec);
  }

  async getReferenceSeconds(asset: UpDownAsset, startSec: number, endSec: number) {
    return fetchBinanceSeconds(this.http, BINANCE_SYMBOL[asset], startSec, endSec);
  }

  async listClosedMarkets(f: ClosedMarketFilter) {
    const out: Raw[] = [];
    let cursor: string | undefined;
    while (out.length < f.limit) {
      const url = `${GAMMA}/markets/keyset${qs({
        closed: true,
        limit: Math.min(100, f.limit - out.length),
        end_date_min: f.end_date_min,
        end_date_max: f.end_date_max,
        tag_id: f.tag_id,
        after_cursor: cursor,
      })}`;
      const r = await this.http.getJson<Raw>(url);
      const markets = Array.isArray(r.markets) ? (r.markets as Raw[]) : Array.isArray(r) ? (r as unknown as Raw[]) : [];
      out.push(...markets);
      cursor = typeof r.next_cursor === 'string' ? r.next_cursor : undefined;
      if (!cursor || markets.length === 0) break;
    }
    return out.slice(0, f.limit);
  }
}
