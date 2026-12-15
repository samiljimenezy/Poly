/**
 * Mercados cripto "Up or Down" de Polymarket.
 *  - Ventanas de 5 y 15 minutos con slug determinista: `{activo}-updown-{5m|15m}-{inicio unix s}`.
 *  - Resolución oficial (docs.polymarket.com/concepts/resolution): TWAP de Chainlink al inicio = "price to beat";
 *    TWAP al final = precio final; Up si final ≥ price to beat, Down si es menor.
 *  - `eventMetadata.priceToBeat` / `eventMetadata.finalPrice`: campos observados en Gamma (no documentados
 *    oficialmente) → lectura defensiva; si faltan se marca y nunca se inventan.
 *  - Binance (velas de 1 minuto) es SÓLO referencia aproximada del subyacente: NO es la fuente de resolución.
 */
import { feeInfoOf, parseJsonArray, toIsoUtc, tokenIdsOf } from './normalize';
import type { FeeInfo } from '../shared/contracts';
import type { SecondPrice } from '../analytics/updownModel';
import type { HttpClient } from './http';
import { qs } from './http';

type Raw = Record<string, unknown>;

export const UPDOWN_ASSETS = ['btc', 'eth', 'sol', 'xrp'] as const;
export type UpDownAsset = (typeof UPDOWN_ASSETS)[number];
export const UPDOWN_INTERVALS = { '5m': 300, '15m': 900 } as const;
export type UpDownInterval = keyof typeof UPDOWN_INTERVALS;

export const ASSET_LABEL: Record<UpDownAsset, string> = { btc: 'Bitcoin', eth: 'Ethereum', sol: 'Solana', xrp: 'XRP' };
export const BINANCE_SYMBOL: Record<UpDownAsset, string> = { btc: 'BTCUSDT', eth: 'ETHUSDT', sol: 'SOLUSDT', xrp: 'XRPUSDT' };

export const updownSlug = (asset: UpDownAsset, interval: UpDownInterval, startSec: number) => `${asset}-updown-${interval}-${startSec}`;
export const windowStartFor = (nowSec: number, interval: UpDownInterval) => Math.floor(nowSec / UPDOWN_INTERVALS[interval]) * UPDOWN_INTERVALS[interval];

export function parseUpDownSlug(slug: string): { asset: UpDownAsset; interval: UpDownInterval; start: number } | null {
  const m = /^([a-z]+)-updown-(5m|15m)-(\d{9,11})$/.exec(slug);
  if (!m || !(UPDOWN_ASSETS as readonly string[]).includes(m[1]!)) return null;
  return { asset: m[1] as UpDownAsset, interval: m[2] as UpDownInterval, start: Number(m[3]) };
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function metaOf(e: Raw): Raw {
  const m = e.eventMetadata ?? e.event_metadata ?? e.metadata;
  if (m && typeof m === 'object') return m as Raw;
  if (typeof m === 'string') {
    try {
      const p = JSON.parse(m);
      return p && typeof p === 'object' ? (p as Raw) : {};
    } catch {
      return {};
    }
  }
  return {};
}

export interface UpDownWindow {
  slug: string;
  asset: UpDownAsset;
  interval: UpDownInterval;
  start_utc: string;
  end_utc: string;
  start_sec: number;
  end_sec: number;
  event_id: string;
  market_id: string;
  /** conditionId del mercado (para operaciones públicas en la Data API). */
  condition_id?: string;
  title: string;
  status: 'futura' | 'abierta' | 'cerrada' | 'resuelta';
  up_token_id?: string;
  down_token_id?: string;
  /** Precios indicativos Gamma (no ejecutables). */
  up_indicative?: string;
  down_indicative?: string;
  price_to_beat?: number;
  final_price?: number;
  /** Ganador según outcomePrices 1/0 de Gamma (mercado cerrado). */
  winner?: 'Up' | 'Down';
  resolution_source?: string;
  twap_lookback_seconds?: number;
  fee: FeeInfo;
  flags: string[];
}

/** Normaliza un evento Up/Down de Gamma. Empareja Up/Down por ETIQUETA y valida tokens. */
export function normalizeUpDownEvent(e: Raw, slug: string, nowSec: number): UpDownWindow | null {
  const parsed = parseUpDownSlug(slug);
  if (!parsed) return null;
  const market = (Array.isArray(e.markets) ? (e.markets as Raw[])[0] : undefined) ?? {};
  const flags: string[] = [];
  const labels = parseJsonArray(market.outcomes)?.map(String) ?? [];
  const tokens = tokenIdsOf(market) ?? [];
  const prices = parseJsonArray(market.outcomePrices)?.map(String) ?? [];
  const iUp = labels.findIndex((l) => /^up$/i.test(l));
  const iDown = labels.findIndex((l) => /^down$/i.test(l));
  if (iUp < 0 || iDown < 0 || tokens.length !== labels.length) flags.push('outcome_token_mismatch');
  const ok = !flags.includes('outcome_token_mismatch');
  const meta = metaOf(e);
  const ptb = num(meta.priceToBeat ?? meta.price_to_beat);
  const fin = num(meta.finalPrice ?? meta.final_price);
  if (ptb === undefined) flags.push('sin_price_to_beat');
  const startSec = parsed.start;
  const endIso = toIsoUtc(e.endDate) ?? toIsoUtc(market.endDate) ?? new Date((startSec + UPDOWN_INTERVALS[parsed.interval]) * 1000).toISOString();
  const endSec = Math.floor(Date.parse(endIso) / 1000);
  let winner: UpDownWindow['winner'];
  if (ok && market.closed === true && prices.length === labels.length) {
    if (prices[iUp] === '1' && prices[iDown] === '0') winner = 'Up';
    else if (prices[iUp] === '0' && prices[iDown] === '1') winner = 'Down';
  }
  const closed = market.closed === true || e.closed === true;
  const status: UpDownWindow['status'] = winner ? 'resuelta' : closed ? 'cerrada' : nowSec < startSec ? 'futura' : 'abierta';
  const cfg = (market.cryptoMarketConfig && typeof market.cryptoMarketConfig === 'object' ? market.cryptoMarketConfig : {}) as Raw;
  return {
    slug,
    asset: parsed.asset,
    interval: parsed.interval,
    start_sec: startSec,
    end_sec: endSec,
    start_utc: new Date(startSec * 1000).toISOString(),
    end_utc: new Date(endSec * 1000).toISOString(),
    event_id: String(e.id ?? ''),
    market_id: String(market.id ?? ''),
    condition_id: typeof market.conditionId === 'string' && market.conditionId ? market.conditionId : undefined,
    title: String(e.title ?? market.question ?? slug),
    status,
    up_token_id: ok ? tokens[iUp] : undefined,
    down_token_id: ok ? tokens[iDown] : undefined,
    up_indicative: ok ? prices[iUp] : undefined,
    down_indicative: ok ? prices[iDown] : undefined,
    price_to_beat: ptb,
    final_price: fin,
    winner,
    resolution_source: typeof market.resolutionSource === 'string' ? market.resolutionSource : undefined,
    twap_lookback_seconds: num(cfg.twapLookbackSeconds),
    fee: feeInfoOf(market),
    flags,
  };
}

export interface Kline {
  /** Inicio de la vela (s). Disponible en t + 60. */
  t: number;
  open: number;
  close: number;
}

/** Velas de 1 minuto de Binance (API pública de mercado). Sólo referencia. */
export async function fetchBinanceKlines(http: HttpClient, symbol: string, startSec: number, endSec: number, interval: '1m' | '1s' = '1m'): Promise<Kline[]> {
  const out: Kline[] = [];
  let from = startSec * 1000;
  const endMs = endSec * 1000;
  let guard = 0;
  while (from < endMs && guard++ < 50) {
    const query = qs({ symbol, interval, startTime: from, endTime: endMs, limit: 1000 });
    let rows: unknown;
    try {
      rows = await http.getJson(`https://api.binance.com/api/v3/klines${query}`);
    } catch {
      // Espejo público oficial de datos de mercado de Binance.
      rows = await http.getJson(`https://data-api.binance.vision/api/v3/klines${query}`);
    }
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows as unknown[][]) {
      const t = Math.floor(Number(r[0]) / 1000);
      const open = Number(r[1]);
      const close = Number(r[4]);
      if (Number.isFinite(t) && Number.isFinite(open) && Number.isFinite(close)) out.push({ t, open, close });
    }
    const last = out[out.length - 1];
    if (!last || rows.length < 1000) break;
    from = (last.t + (interval === '1s' ? 1 : 60)) * 1000;
  }
  return out;
}

/** Cierres de 1 segundo de Binance en [startSec, endSec). Sólo segundos completos. */
export async function fetchBinanceSeconds(http: HttpClient, symbol: string, startSec: number, endSec: number): Promise<SecondPrice[]> {
  const ks = await fetchBinanceKlines(http, symbol, startSec, endSec, '1s');
  return ks.filter((k) => k.t >= startSec && k.t < endSec).map((k) => ({ t: k.t, price: k.close }));
}
