/**
 * Historia pública de Binance (data.binance.vision): archivos diarios de velas.
 *  - Contado: velas de 1 segundo  → data/spot/daily/klines/{SYM}/1s/{SYM}-1s-{AAAA-MM-DD}.zip
 *  - Futuros USD-M: velas de 1 minuto → data/futures/um/daily/klines/{SYM}/1m/{SYM}-1m-{AAAA-MM-DD}.zip
 *  - Cada zip tiene al lado su `.CHECKSUM` (formato de sha256sum). Se verifica antes de usarlo.
 *  - Columnas: hora de apertura, apertura, máximo, mínimo, cierre, volumen, hora de cierre, volumen en cotización,
 *    número de operaciones, volumen comprado por compradores agresivos (base), ídem en cotización, ignorar.
 *  - Desde el 1-1-2025 las horas del CONTADO vienen en microsegundos; antes y en futuros, en milisegundos.
 *    Se detecta por magnitud. Los CSV de futuros traen fila de cabecera; los de contado no. Se detecta.
 * Sin claves ni sesión: archivos públicos. Un día aún no publicado devuelve 404 → «no disponible».
 */
import crypto from 'node:crypto';
import { hashString, mulberry32 } from '../shared/rng';
import { readZip, writeZip } from './zip';

export type HistAsset = 'btc' | 'eth' | 'sol';
export type HistMarket = 'spot' | 'futures';
export const HIST_SYMBOL: Record<HistAsset, string> = { btc: 'BTCUSDT', eth: 'ETHUSDT', sol: 'SOLUSDT' };
export const HIST_BASE = 'https://data.binance.vision/data';
/** Paso de las velas por mercado (s). */
export const HIST_STEP: Record<HistMarket, number> = { spot: 1, futures: 60 };

/** Un día de velas en arreglos compactos, indexados por paso desde el inicio del día (UTC). */
export interface KlineDay {
  asset: HistAsset;
  market: HistMarket;
  day: string; // AAAA-MM-DD
  t0: number; // inicio del día (s)
  step: number; // 1 o 60
  close: Float64Array; // cierre (relleno hacia delante donde faltaba)
  vol: Float64Array; // volumen base (0 si no hubo operaciones)
  buy: Float64Array; // volumen base comprado por compradores agresivos
  present: number; // pasos con vela
  missing: number; // pasos sin vela (rellenados)
  bytes: number; // tamaño del zip
  sha256: string;
  simulated: boolean;
}

export const dayStartSec = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
export const dayOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);

export function histUrl(asset: HistAsset, market: HistMarket, day: string): string {
  const s = HIST_SYMBOL[asset];
  return market === 'spot'
    ? `${HIST_BASE}/spot/daily/klines/${s}/1s/${s}-1s-${day}.zip`
    : `${HIST_BASE}/futures/um/daily/klines/${s}/1m/${s}-1m-${day}.zip`;
}

/** Hora de apertura → segundos, aceptando ms o µs. */
export function toSec(v: number): number {
  return Math.floor(v > 1e14 ? v / 1e6 : v > 1e11 ? v / 1e3 : v);
}

/** Convierte el CSV de un día en arreglos. Rechaza filas fuera del día y días con demasiados huecos. */
export function parseKlineCsv(text: string, meta: { asset: HistAsset; market: HistMarket; day: string; bytes: number; sha256: string; simulated?: boolean }): KlineDay {
  const step = HIST_STEP[meta.market];
  const t0 = dayStartSec(meta.day);
  const n = 86400 / step;
  const close = new Float64Array(n).fill(NaN);
  const vol = new Float64Array(n);
  const buy = new Float64Array(n);
  let present = 0;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).trim();
    start = end + 1;
    if (!line) continue;
    const f = line.split(',');
    const ot = Number(f[0]);
    if (!Number.isFinite(ot)) continue; // cabecera
    const i = Math.floor((toSec(ot) - t0) / step);
    if (i < 0 || i >= n) continue;
    const c = Number(f[4]);
    const v = Number(f[5]);
    const b = Number(f[9]);
    if (!(c > 0) || !Number.isFinite(v)) continue;
    if (Number.isNaN(close[i]!)) present++;
    close[i] = c;
    vol[i] = v;
    buy[i] = Number.isFinite(b) ? b : 0;
  }
  if (present === 0) throw new Error(`el archivo de ${meta.day} no tiene velas válidas`);
  // Relleno hacia delante del precio (sin operaciones el precio no cambió); el primer tramo vacío toma la primera vela.
  let first = 0;
  while (Number.isNaN(close[first]!)) first++;
  for (let i = 0; i < first; i++) close[i] = close[first]!;
  for (let i = first + 1; i < n; i++) if (Number.isNaN(close[i]!)) close[i] = close[i - 1]!;
  return { ...meta, simulated: !!meta.simulated, t0, step, close, vol, buy, present, missing: n - present };
}

/** Descarga binaria mínima (inyectable para pruebas). status 404 = día no publicado. */
export type BinaryFetch = (url: string) => Promise<{ status: number; body: Buffer }>;

export interface HistorySource {
  readonly simulated: boolean;
  /** null si el día no está publicado (404). Lanza error si falla la red o la verificación. */
  fetchDay(asset: HistAsset, market: HistMarket, day: string): Promise<KlineDay | null>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BinanceHistorySource implements HistorySource {
  readonly simulated = false;
  constructor(private get: BinaryFetch, private opts: { retries?: number; backoffMs?: number } = {}) {}

  private async fetchRetry(url: string): Promise<{ status: number; body: Buffer }> {
    const retries = this.opts.retries ?? 3;
    let last: Error | null = null;
    for (let a = 0; a <= retries; a++) {
      try {
        const r = await this.get(url);
        if (r.status >= 500 || r.status === 429) throw new Error(`HTTP ${r.status}`);
        return r;
      } catch (e) {
        last = e as Error;
        if (a < retries) await sleep((this.opts.backoffMs ?? 1500) * 2 ** a);
      }
    }
    throw new Error(`sin conexión con data.binance.vision (${last?.message ?? 'error'})`);
  }

  async fetchDay(asset: HistAsset, market: HistMarket, day: string): Promise<KlineDay | null> {
    const url = histUrl(asset, market, day);
    const zipR = await this.fetchRetry(url);
    if (zipR.status === 404) return null;
    if (zipR.status !== 200) throw new Error(`HTTP ${zipR.status} al bajar ${url}`);
    const sha = crypto.createHash('sha256').update(zipR.body).digest('hex');
    const sumR = await this.fetchRetry(`${url}.CHECKSUM`);
    if (sumR.status === 200) {
      const expected = sumR.body.toString('utf8').trim().split(/\s+/)[0]?.toLowerCase();
      if (expected && /^[0-9a-f]{64}$/.test(expected) && expected !== sha) throw new Error(`el archivo ${day} (${asset} ${market}) no coincide con su suma de verificación; se descarta`);
    }
    const entries = readZip(zipR.body);
    const csv = entries.find((e) => e.name.endsWith('.csv'));
    if (!csv) throw new Error(`el zip de ${day} no contiene un CSV`);
    return parseKlineCsv(csv.data.toString('utf8'), { asset, market, day, bytes: zipR.body.length, sha256: sha });
  }
}

/**
 * Historia SIMULADA para el modo demo y las pruebas: paseo aleatorio continuo entre días (puente browniano)
 * con un flujo comprador persistente que adelanta un poco al precio. Determinista por moneda y día.
 * Siempre marcada `simulated: true`: nunca se presenta como dato real.
 */
export class SimulatedHistorySource implements HistorySource {
  readonly simulated = true;
  constructor(private opts: { edge?: number; vol?: number } = {}) {}

  private level(asset: HistAsset, day: string): number {
    const base = { btc: 90000, eth: 3200, sol: 180 }[asset];
    const d = dayStartSec(day) / 86400;
    return base * Math.exp(0.04 * Math.sin(d / 3 + hashString(asset) % 7));
  }

  async fetchDay(asset: HistAsset, market: HistMarket, day: string): Promise<KlineDay | null> {
    const t0 = dayStartSec(day);
    if (t0 + 86400 > Date.now() / 1000) return null; // como Binance: el día en curso aún no está publicado
    const rnd = mulberry32(hashString(`${asset}|${day}`));
    const gauss = () => { const u = Math.max(rnd(), 1e-12); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
    const N = 86400;
    const sigma = this.opts.vol ?? 0.00012; // por √s (~3,5 % diario)
    const edge = this.opts.edge ?? 0.06;
    const w = new Float64Array(N + 1);
    const flowF = new Float64Array(N);
    let flow = 0;
    for (let i = 0; i < N; i++) {
      flow = 0.997 * flow + 0.077 * gauss();
      flowF[i] = flow;
      w[i + 1] = w[i]! + sigma * (gauss() + edge * flow);
    }
    const a = Math.log(this.level(asset, day));
    const b = Math.log(this.level(asset, dayOf(t0 + 86400)));
    const drift = b - a - w[N]!;
    const lines: string[] = [];
    const step = HIST_STEP[market];
    const scale = market === 'futures' ? 1.0004 : 1;
    for (let i = 0; i < N; i += step) {
      const j = Math.min(i + step, N);
      const c = Math.exp(a + w[j]! + (drift * j) / N) * scale;
      let v = 0;
      let bq = 0;
      for (let k = i; k < j; k++) {
        const vk = 0.5 + 2 * rnd();
        v += vk;
        bq += vk * Math.min(0.98, Math.max(0.02, 0.5 + 0.35 * flowF[k]! + 0.1 * gauss()));
      }
      const ot = (t0 + i) * 1000;
      lines.push(`${ot},${c},${c},${c},${c},${v.toFixed(6)},${ot + step * 1000 - 1},0,${step},${bq.toFixed(6)},0,0`);
    }
    const csv = Buffer.from(lines.join('\n'));
    const zip = writeZip(`${HIST_SYMBOL[asset]}-${step === 1 ? '1s' : '1m'}-${day}.csv`, csv);
    const sha = crypto.createHash('sha256').update(zip).digest('hex');
    const e = readZip(zip)[0]!;
    return parseKlineCsv(e.data.toString('utf8'), { asset, market, day, bytes: zip.length, sha256: sha, simulated: true });
  }
}
