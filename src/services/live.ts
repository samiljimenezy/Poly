/**
 * Mercado Up/Down de 5 minutos en vivo, como lo muestra Polymarket: precio actual del subyacente, precio a superar,
 * gráfica desde el inicio de la ventana, lo que dice el mercado (Up/Down en ¢) y el libro (quién vende y quién compra).
 * Todo en memoria (no escribe en la base): se consulta cada segundo.
 * Precio: Chainlink vía RTDS de Polymarket si llega; si no, Binance (RTDS o REST), indicándolo. En demostración, simulado.
 */
import Decimal from 'decimal.js';
import { normalizeBook } from '../connectors/normalize';
import type { PriceFeed } from '../connectors/rtds';
import { normalizeUpDownEvent, updownSlug, windowStartFor, type UpDownAsset, type UpDownWindow } from '../connectors/updown';
import type { LiveBookSide, LivePriceSource, LiveSnapshot, LiveTick, OrderBook } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';

const WINDOW = 300;
type Raw = Record<string, unknown>;
/** Un precio de Chainlink con más de esto se considera viejo y se pasa a Binance. */
const CHAINLINK_FRESH_MS = 30_000;
const BINANCE_FRESH_MS = 10_000;

const NOTE: Record<LivePriceSource, string | null> = {
  chainlink: null,
  'binance-rtds': 'Precio de Binance vía Polymarket: el canal de Chainlink no envía datos ahora. Polymarket resuelve con Chainlink; la diferencia suele ser de unos dólares.',
  'binance-rest': 'Precio de Binance (sin el canal en vivo de Polymarket). Polymarket resuelve con Chainlink; la diferencia suele ser de unos dólares.',
  simulado: 'Datos simulados (demostración).',
};

function side(book: OrderBook | undefined, indicative: string | undefined): LiveBookSide {
  const asks = (book?.asks ?? []).slice(0, 8);
  const bids = (book?.bids ?? []).slice(0, 8);
  const bid = bids[0]?.price ?? null;
  const ask = asks[0]?.price ?? null;
  return {
    bid,
    ask,
    mid: bid && ask ? new Decimal(bid).plus(ask).div(2).toDecimalPlaces(4).toFixed() : null,
    indicative: indicative ?? null,
    asks,
    bids,
  };
}

function downsample(arr: LiveTick[], max: number): LiveTick[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: LiveTick[] = [];
  for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]!);
  out[out.length - 1] = arr[arr.length - 1]!;
  return out;
}

export class LiveService {
  private windows = new Map<string, { w: UpDownWindow | null; at: number }>();
  private books = new Map<string, { books: OrderBook[]; at: number; iso: string }>();
  private rest = new Map<string, { ticks: LiveTick[]; at: number }>();

  constructor(private ctx: ServiceContext, private feed?: PriceFeed) {}

  private get simulated() {
    return this.ctx.provider.source === 'fixture-simulado';
  }

  /** Ventana (cacheada en memoria; se vuelve a pedir cada 10 s mientras no tenga price to beat, si no cada 60 s). */
  private async window(slug: string, now: number): Promise<UpDownWindow | null> {
    const c = this.windows.get(slug);
    const ttl = c?.w?.price_to_beat ? 60 : 10;
    if (c && now - c.at < ttl) return c.w;
    const ev = await this.ctx.provider.getEventBySlug(slug);
    const w = ev ? normalizeUpDownEvent(ev as Raw, slug, now) : null;
    this.windows.set(slug, { w, at: now });
    if (this.windows.size > 20) this.windows.delete(this.windows.keys().next().value!);
    return w;
  }

  private async bookPair(w: UpDownWindow): Promise<{ books: OrderBook[]; iso: string } | null> {
    if (!w.up_token_id || !w.down_token_id) return null;
    const key = `${w.up_token_id},${w.down_token_id}`;
    const nowMs = Date.now();
    const c = this.books.get(key);
    if (c && nowMs - c.at < 800) return c;
    const raw = await this.ctx.provider.getBooks([w.up_token_id, w.down_token_id]);
    const iso = nowIso(this.ctx);
    const books = (raw as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), iso, this.simulated ? 'fixture-simulado' : 'clob'));
    const v = { books, at: nowMs, iso };
    this.books.set(key, v);
    if (this.books.size > 10) this.books.delete(this.books.keys().next().value!);
    return v;
  }

  /** Segundos de precio por REST (Binance o simulado), en memoria. */
  private async restTicks(asset: UpDownAsset, from: number, to: number, ttlMs: number): Promise<LiveTick[]> {
    const key = `${asset}:${from}`;
    const c = this.rest.get(key);
    const nowMs = Date.now();
    if (c && nowMs - c.at < ttlMs) return c.ticks;
    const src: LivePriceSource = this.simulated ? 'simulado' : 'binance-rest';
    const secs = await this.ctx.provider.getReferenceSeconds(asset, from, to);
    const ticks = secs.map((s) => ({ t_ms: s.t * 1000, price: s.price, source: src }));
    this.rest.set(key, { ticks, at: nowMs });
    if (this.rest.size > 10) this.rest.delete(this.rest.keys().next().value!);
    return ticks;
  }

  async snapshot(asset: UpDownAsset): Promise<LiveSnapshot> {
    const now = this.ctx.provider.nowSec();
    const start = windowStartFor(now, '5m');
    const end = start + WINDOW;
    const slug = updownSlug(asset, '5m', start);
    const errors: string[] = [];
    const safe = async <T>(label: string, p: () => Promise<T>): Promise<T | null> => {
      try {
        return await p();
      } catch (e) {
        errors.push(`${label}: ${(e as Error).message}`);
        return null;
      }
    };

    const w = await safe('ventana', () => this.window(slug, now));
    if (!w && !errors.length) errors.push('Polymarket aún no publicó esta ventana');
    const bp = w && w.status === 'abierta' ? await safe('libro de órdenes', () => this.bookPair(w)) : null;
    const up = w ? side(bp?.books.find((b) => b.token_id === w.up_token_id), w.up_indicative) : null;
    const down = w ? side(bp?.books.find((b) => b.token_id === w.down_token_id), w.down_indicative) : null;

    // Precio del subyacente
    let series: LiveTick[] = [];
    let source: LivePriceSource | null = null;
    if (this.simulated || !this.feed) {
      series = (await safe('precio', () => this.restTicks(asset, start, Math.min(now, end), 1000))) ?? [];
      source = series.length ? series[series.length - 1]!.source : null;
    } else {
      this.feed.want(asset);
      const nowMs = now * 1000;
      const live = this.feed.ticks(asset, start * 1000);
      const cl = live.filter((t) => t.source === 'chainlink');
      const bn = live.filter((t) => t.source === 'binance-rtds');
      const lastCl = cl[cl.length - 1];
      const lastBn = bn[bn.length - 1];
      let main: LiveTick[] = [];
      if (lastCl && nowMs - lastCl.t_ms < CHAINLINK_FRESH_MS) { main = cl; source = 'chainlink'; } else if (lastBn && nowMs - lastBn.t_ms < BINANCE_FRESH_MS) { main = bn; source = 'binance-rtds'; }
      if (!source) {
        // Sin canal en vivo: Binance por REST (cada ~2 s)
        const r = (await safe('precio de Binance', () => this.restTicks(asset, start, Math.min(now, end), 2000))) ?? [];
        main = r;
        source = r.length ? 'binance-rest' : null;
      } else if (main.length && main[0]!.t_ms > (start + 5) * 1000) {
        // POLY se abrió con la ventana empezada: el tramo inicial se completa con Binance (marcado como tal).
        const back = (await safe('inicio de la ventana', () => this.restTicks(asset, start, Math.floor(main[0]!.t_ms / 1000), 60_000))) ?? [];
        main = [...back, ...main];
      }
      series = main;
    }
    series = downsample(series.filter((t) => t.t_ms >= start * 1000 && t.t_ms <= end * 1000), 600);
    const price = series[series.length - 1] ?? null;
    const ptb = w?.price_to_beat ?? null;
    const mid = up?.mid ?? up?.indicative ?? null;
    return {
      asset,
      slug,
      question: w?.title ?? null,
      window_start_sec: start,
      window_end_sec: end,
      now_sec: now,
      data_mode: this.simulated ? 'simulado' : 'real',
      price_to_beat: ptb,
      price,
      price_source: source,
      price_note: source ? NOTE[source] : null,
      series,
      diff: price && ptb ? price.price - ptb : null,
      diff_pct: price && ptb ? (price.price / ptb - 1) * 100 : null,
      up,
      down,
      market_p_up: mid !== null ? Number(mid) : null,
      books_at_utc: bp?.iso ?? null,
      errors,
    };
  }
}
