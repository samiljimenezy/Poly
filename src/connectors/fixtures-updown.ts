/**
 * Simulador determinista de mercados Up/Down (SIMULADO). Sólo para modo demostración y pruebas.
 * - Subyacente ficticio: paseo aleatorio gaussiano por minuto (puente browniano diario), función pura del tiempo.
 * - Ventanas resueltas con la regla oficial: Up si precio final ≥ price to beat.
 * - Precio del token Up = probabilidad justa con la volatilidad real del simulador + ruido pequeño
 *   (mercado eficiente: ninguna estrategia debería ganar de forma sistemática tras comisiones).
 * IDs numéricos decodificables: market = 9{asset}{interval}{inicio}, token Up = market+'1', Down = market+'2'.
 */
import { hashString, mulberry32 } from '../shared/rng';
import { normalCdf } from '../analytics/updownModel';
import { UPDOWN_ASSETS, UPDOWN_INTERVALS, updownSlug, type Kline, type UpDownAsset, type UpDownInterval } from './updown';

type Raw = Record<string, unknown>;
const BASE: Record<UpDownAsset, number> = { btc: 92000, eth: 3200, sol: 180, xrp: 2.1 };
const VOL_PER_MIN: Record<UpDownAsset, number> = { btc: 0.0007, eth: 0.0009, sol: 0.0012, xrp: 0.0011 };
const INTERVAL_KEYS = Object.keys(UPDOWN_INTERVALS) as UpDownInterval[];

// Paseo aleatorio gaussiano por minuto, en puente browniano diario (continuo a medianoche).
const dayCache = new Map<string, Float64Array>();
function dayPath(asset: UpDownAsset, day: number): Float64Array {
  const key = `${asset}:${day}`;
  const hit = dayCache.get(key);
  if (hit) return hit;
  const rnd = mulberry32(hashString(key));
  const gauss = () => {
    const u = Math.max(rnd(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
  };
  const w = new Float64Array(1441);
  for (let i = 1; i <= 1440; i++) w[i] = w[i - 1]! + VOL_PER_MIN[asset] * gauss();
  const endV = w[1440]!;
  for (let i = 0; i <= 1440; i++) w[i] = w[i]! - (i / 1440) * endV; // puente: 0 al inicio y al final del día
  if (dayCache.size > 64) dayCache.clear();
  dayCache.set(key, w);
  return w;
}

/** Precio ficticio del subyacente vigente en el minuto que contiene t (s). */
export function simPrice(asset: UpDownAsset, t: number): number {
  // Desfase de 457 min: los extremos del puente diario (07:37 UTC) no coinciden con inicios de ventana.
  const minute = Math.floor(t / 60) + 457;
  const day = Math.floor(minute / 1440);
  return BASE[asset] * Math.exp(dayPath(asset, day)[minute - day * 1440]!);
}


function noise(seed: string): number {
  const r = mulberry32(hashString(seed));
  return r() + r() + r() - 1.5;
}

/**
 * Precio simulado del token Up en el instante t: probabilidad "justa" de terminar ≥ price to beat
 * dado el precio actual y la volatilidad REAL del simulador (mercado eficiente) + ruido pequeño.
 */
export function simUpPrice(asset: UpDownAsset, start: number, end: number, t: number): number {
  const ptb = simPrice(asset, start);
  if (t >= end) return simPrice(asset, end) >= ptb ? 0.99 : 0.01;
  const cur = simPrice(asset, t);
  const remainingMin = Math.max((end - t) / 60, 1 / 60);
  const fair = normalCdf(Math.log(cur / ptb) / (VOL_PER_MIN[asset] * Math.sqrt(remainingMin)));
  const p = fair + 0.015 * noise(`tok:${asset}:${start}:${Math.floor(t / 60)}`);
  return Math.min(0.99, Math.max(0.01, Math.round(p * 100) / 100));
}

export function encodeMarketId(asset: UpDownAsset, interval: UpDownInterval, start: number) {
  return `9${UPDOWN_ASSETS.indexOf(asset)}${INTERVAL_KEYS.indexOf(interval)}${start}`;
}

export function decodeId(id: string): { asset: UpDownAsset; interval: UpDownInterval; start: number; side?: 'Up' | 'Down' } | null {
  const m = /^9(\d)(\d)(\d{10})([12])?$/.exec(id);
  if (!m) return null;
  const asset = UPDOWN_ASSETS[Number(m[1])];
  const interval = INTERVAL_KEYS[Number(m[2])];
  if (!asset || !interval) return null;
  return { asset, interval, start: Number(m[3]), side: m[4] === '1' ? 'Up' : m[4] === '2' ? 'Down' : undefined };
}

export function simEvent(asset: UpDownAsset, interval: UpDownInterval, start: number, nowSec: number): Raw {
  const len = UPDOWN_INTERVALS[interval];
  const end = start + len;
  const id = encodeMarketId(asset, interval, start);
  const ptb = +simPrice(asset, start).toFixed(asset === 'xrp' ? 5 : 2);
  const closed = nowSec >= end + 30;
  const fin = +simPrice(asset, end).toFixed(asset === 'xrp' ? 5 : 2);
  const up = closed ? (fin >= ptb ? 1 : 0) : nowSec < start ? 0.5 : simUpPrice(asset, start, end, nowSec);
  const label = { btc: 'Bitcoin', eth: 'Ethereum', sol: 'Solana', xrp: 'XRP' }[asset];
  const d = new Date(start * 1000);
  const title = `[SIMULADO] ${label} Up or Down - ${d.toISOString().slice(0, 16).replace('T', ' ')} UTC (${interval})`;
  const meta: Raw = nowSec >= start ? { priceToBeat: ptb } : {};
  if (closed) meta.finalPrice = fin;
  return {
    id: `8${id.slice(1)}`,
    slug: updownSlug(asset, interval, start),
    title,
    endDate: new Date(end * 1000).toISOString(),
    startTime: new Date(start * 1000).toISOString(),
    closed,
    active: !closed,
    eventMetadata: meta,
    markets: [{
      id,
      question: title,
      slug: updownSlug(asset, interval, start),
      description: `[SIMULADO] Resuelve "Up" si el precio final (TWAP de referencia al cierre) es mayor o igual que el "price to beat" (TWAP al inicio de la ventana); en otro caso "Down". Datos ficticios.`,
      resolutionSource: 'simulado',
      endDate: new Date(end * 1000).toISOString(),
      outcomes: JSON.stringify(['Up', 'Down']),
      outcomePrices: JSON.stringify([String(up), String(+(1 - up).toFixed(2))]),
      clobTokenIds: JSON.stringify([`${id}1`, `${id}2`]),
      conditionId: `0xsim${id}`,
      version: 'v1',
      active: !closed,
      closed,
      acceptingOrders: !closed && nowSec < end,
      feesEnabled: true,
      feeSchedule: { rate: 0.07, exponent: 1, takerOnly: true, rebateRate: 0 },
      cryptoMarketConfig: { twapEnabled: false, twapLookbackSeconds: 0 }, // simulado: cierre puntual
      category: 'Crypto',
      volumeNum: 15000 + (hashString(id) % 20000),
      volume24hr: 15000 + (hashString(id) % 20000),
      liquidityNum: 4000,
      closedTime: closed ? new Date((end + 20) * 1000).toISOString() : undefined,
      events: [{ id: `8${id.slice(1)}`, title, slug: updownSlug(asset, interval, start), category: 'Crypto' }],
      tags: [{ label: 'Crypto', slug: 'crypto' }],
    }],
  };
}

export function simBook(tokenId: string, nowSec: number): Raw | null {
  const d = decodeId(tokenId);
  if (!d || !d.side) return null;
  const len = UPDOWN_INTERVALS[d.interval];
  const end = d.start + len;
  if (nowSec >= end) return null;
  const up = nowSec < d.start ? 0.5 : simUpPrice(d.asset, d.start, end, nowSec);
  const mid = d.side === 'Up' ? up : 1 - up;
  const rnd = mulberry32(hashString(`${tokenId}:${Math.floor(nowSec / 10)}`));
  const bids: Raw[] = [];
  const asks: Raw[] = [];
  const bb = Math.max(0.01, Math.round((mid - 0.01) * 100) / 100);
  const ba = Math.min(0.99, Math.round((mid + 0.01) * 100) / 100);
  for (let i = 0; i < 6; i++) {
    const bp = +(bb - i * 0.01).toFixed(2);
    const ap = +(ba + i * 0.01).toFixed(2);
    if (bp > 0) bids.push({ price: bp.toFixed(2), size: String(Math.round(150 + rnd() * 900)) });
    if (ap < 1) asks.push({ price: ap.toFixed(2), size: String(Math.round(150 + rnd() * 900)) });
  }
  return { asset_id: tokenId, market: 'sim', timestamp: String(nowSec * 1000), bids: bids.reverse(), asks: asks.reverse(), tick_size: '0.01', min_order_size: '5' };
}

/** Histórico del token por rango; un punto cada `bucket` s con el precio AL INICIO del bucket (como la API real); sólo hasta `nowSec`. */
export function simTokenHistory(tokenId: string, from: number, to: number, bucket: number, nowSec: number): Raw[] {
  const d = decodeId(tokenId);
  if (!d || !d.side) return [];
  const end = d.start + UPDOWN_INTERVALS[d.interval];
  const out: Raw[] = [];
  const first = Math.max(from, d.start - 600);
  for (let t = Math.ceil(first / bucket) * bucket; t <= Math.min(to, end - 1, nowSec); t += bucket) {
    const up = t < d.start ? 0.5 : simUpPrice(d.asset, d.start, end, t);
    out.push({ timestamp: t, price: d.side === 'Up' ? up : +(1 - up).toFixed(2), resolution_seconds: bucket });
  }
  return out;
}

export function simKlines(asset: UpDownAsset, from: number, to: number, nowSec: number): Kline[] {
  const out: Kline[] = [];
  for (let t = Math.floor(from / 60) * 60; t < Math.min(to, nowSec - 60); t += 60) out.push({ t, open: simPrice(asset, t), close: simPrice(asset, t + 60) });
  return out;
}

/** Operaciones simuladas de una ventana (demostración): ~1 cada 7 s, precio cerca del justo. Más recientes primero. */
export function simTrades(conditionId: string, nowSec: number, limit: number): Raw[] {
  const d = decodeId(conditionId.replace(/^0xsim/, ''));
  if (!d) return [];
  const end = d.start + (d.interval === '5m' ? 300 : 900);
  const out: Raw[] = [];
  for (let t = Math.min(nowSec, end) - 1; t >= d.start && out.length < limit; t--) {
    const h = hashString(`${conditionId}-${t}`) >>> 0; // sin signo: tamaños y lados siempre válidos
    if (h % 7 !== 0) continue;
    const upFair = simUpPrice(d.asset, d.start, end, t);
    const isUp = h % 2 === 0;
    const fair = isUp ? upFair : 1 - upFair;
    const side = (h >>> 3) % 3 === 0 ? 'SELL' : 'BUY';
    const price = Math.min(0.99, Math.max(0.01, Math.round((fair + (side === 'BUY' ? 0.01 : -0.01)) * 100) / 100));
    out.push({ side, token_id: `${encodeMarketId(d.asset, d.interval, d.start)}${isUp ? 1 : 2}`, size: 5 + ((h >>> 5) % 200), price, timestamp: t, outcome: isUp ? 'Up' : 'Down', outcome_index: isUp ? 0 : 1 });
  }
  return out;
}
