import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { parseRtdsMessage, RtdsPriceFeed, RTDS_URL, type PriceFeed } from '../src/connectors/rtds';
import type { UpDownAsset } from '../src/connectors/updown';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import type { LiveTick } from '../src/shared/contracts';
import { Db } from '../src/storage/db';

const T0 = 1797163200;

/** WebSocket falso que registra lo enviado y permite empujar mensajes. */
class FakeWs {
  static last: FakeWs | null = null;
  static all: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(public url: string) { FakeWs.last = this; FakeWs.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; this.onclose?.({}); }
  open() { this.readyState = 1; this.onopen?.({}); }
  push(o: unknown) { this.onmessage?.({ data: typeof o === 'string' ? o : JSON.stringify(o) }); }
}

function timers() {
  let now = 1_000_000;
  const intervals: { fn: () => void; every: number; next: number; id: number }[] = [];
  const timeouts: { fn: () => void; at: number; id: number }[] = [];
  let id = 0;
  return {
    now: () => now,
    setInterval: ((fn: () => void, every: number) => { intervals.push({ fn, every, next: now + every, id: ++id }); return id; }) as unknown as typeof setInterval,
    clearInterval: ((i: number) => { const k = intervals.findIndex((x) => x.id === i); if (k >= 0) intervals.splice(k, 1); }) as unknown as typeof clearInterval,
    setTimeout: ((fn: () => void, ms: number) => { timeouts.push({ fn, at: now + ms, id: ++id }); return id; }) as unknown as typeof setTimeout,
    advance(ms: number) {
      const end = now + ms;
      while (true) {
        const due = [...intervals.map((x) => ({ at: x.next, run: () => { x.next += x.every; x.fn(); } })), ...timeouts.map((x) => ({ at: x.at, run: () => { timeouts.splice(timeouts.indexOf(x), 1); x.fn(); } }))].filter((d) => d.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        due.run();
      }
      now = end;
    },
  };
}

describe('canal en vivo de Polymarket (RTDS)', () => {
  it('lee actualizaciones de Chainlink y Binance y descarta lo que no es precio', () => {
    expect(parseRtdsMessage('{"topic":"crypto_prices_chainlink","type":"update","timestamp":1753314064237,"payload":{"symbol":"eth/usd","timestamp":1753314064213,"value":3456.78}}'))
      .toEqual({ symbol: 'eth/usd', tick: { t_ms: 1753314064213, price: 3456.78 }, source: 'chainlink' });
    expect(parseRtdsMessage(JSON.stringify({ topic: 'crypto_prices', payload: { symbol: 'BTCUSDT', timestamp: 1, value: '97000.5' } }))!.source).toBe('binance-rtds');
    for (const bad of ['PONG', '', '{mal', JSON.stringify({ topic: 'comments', payload: {} }), JSON.stringify({ topic: 'crypto_prices_chainlink', payload: { symbol: 'btc/usd', timestamp: 1, value: 'x' } })]) {
      expect(parseRtdsMessage(bad)).toBeNull();
    }
  });

  it('se conecta al pedirse, se suscribe a Chainlink y Binance de la moneda, envía PING cada 5 s y guarda ticks', () => {
    const tm = timers();
    FakeWs.all = [];
    const feed = new RtdsPriceFeed({ WebSocket: FakeWs as never, ...tm });
    expect(FakeWs.all).toHaveLength(0); // no se conecta hasta que alguien mira
    feed.want('btc');
    const ws = FakeWs.last!;
    expect(ws.url).toBe(RTDS_URL);
    ws.open();
    const sub = JSON.parse(ws.sent[0]!);
    expect(sub.action).toBe('subscribe');
    expect(sub.subscriptions).toEqual([
      { topic: 'crypto_prices_chainlink', type: '*', filters: '{"symbol":"btc/usd"}' },
      { topic: 'crypto_prices', type: 'update', filters: 'btcusdt' },
    ]);
    tm.advance(5000);
    expect(ws.sent).toContain('PING');
    ws.push({ topic: 'crypto_prices_chainlink', payload: { symbol: 'btc/usd', timestamp: tm.now(), value: 97001.2 } });
    ws.push({ topic: 'crypto_prices_chainlink', payload: { symbol: 'eth/usd', timestamp: tm.now(), value: 3400 } }); // no pedida: se guarda aparte
    ws.push({ topic: 'crypto_prices', payload: { symbol: 'btcusdt', timestamp: tm.now(), value: 97010 } });
    const t = feed.ticks('btc', 0);
    expect(t.map((x) => [x.source, x.price])).toEqual([['chainlink', 97001.2], ['binance-rtds', 97010]]);
    feed.want('eth');
    expect(JSON.parse(ws.sent[ws.sent.length - 1]!).subscriptions[0].filters).toBe('{"symbol":"eth/usd"}');
    feed.close();
  });

  it('si el socket se queda sin datos 45 s o se cierra, reconecta y vuelve a suscribirse; si nadie mira, se apaga', () => {
    const tm = timers();
    FakeWs.all = [];
    const feed = new RtdsPriceFeed({ WebSocket: FakeWs as never, ...tm });
    feed.want('sol');
    FakeWs.last!.open();
    for (let i = 0; i < 11; i++) { tm.advance(5000); feed.want('sol'); } // 55 s sin datos (se corta a los 50 y reconecta a los 52)
    expect(FakeWs.all.length).toBeGreaterThanOrEqual(2); // reconectó
    FakeWs.last!.open();
    expect(JSON.parse(FakeWs.last!.sent[0]!).subscriptions[0].filters).toBe('{"symbol":"sol/usd"}');
    FakeWs.last!.close(); // corte
    tm.advance(2000);
    const n = FakeWs.all.length;
    expect(n).toBeGreaterThanOrEqual(3);
    FakeWs.last!.open();
    FakeWs.last!.push({ topic: 'crypto_prices_chainlink', payload: { symbol: 'sol/usd', timestamp: tm.now(), value: 150 } });
    tm.advance(120_000); // nadie llama a want() ⇒ se cierra solo
    if (FakeWs.last!.readyState === 0) FakeWs.last!.open(); // si llegó a reconectar, el servidor acepta
    tm.advance(120_000);
    expect(feed.status().connected).toBe(false);
    const m = FakeWs.all.length;
    tm.advance(600_000);
    expect(FakeWs.all.length).toBe(m); // apagado: no vuelve a conectarse hasta que alguien mire
    expect(m - n).toBeLessThanOrEqual(1);
    feed.want('sol');
    expect(FakeWs.all.length).toBe(m + 1); // al volver a mirar, reconecta
  });
});

/** Feed falso para el servicio. */
class FakeFeed implements PriceFeed {
  wants: UpDownAsset[] = [];
  data: LiveTick[] = [];
  want(a: UpDownAsset) { this.wants.push(a); }
  ticks(_a: UpDownAsset, from: number) { return this.data.filter((t) => t.t_ms >= from); }
  status() { return { connected: true, last_data_ms: null, error: null }; }
  close() {}
}

class RealLike extends FixtureProvider {
  override readonly source = 'gamma-api' as never;
  restCalls = 0;
  constructor(private clk: { t: number }) { super(() => clk.t); }
  override async getEventBySlug(slug: string) {
    const e = (await super.getEventBySlug(slug)) as Record<string, unknown> | null;
    if (e) (e.eventMetadata as Record<string, unknown>).priceToBeat = 100000;
    return e;
  }
  override async getBooks(ids: string[]) {
    return ids.map((id) => ({ asset_id: id, bids: [{ price: id.endsWith('1') ? '0.61' : '0.38', size: '120' }, { price: id.endsWith('1') ? '0.60' : '0.37', size: '50' }], asks: [{ price: id.endsWith('1') ? '0.63' : '0.40', size: '80' }, { price: id.endsWith('1') ? '0.62' : '0.39', size: '10' }] }));
  }
  override async getReferenceSeconds(_a: never, from: number, to: number) {
    this.restCalls++;
    const out: { t: number; price: number }[] = [];
    for (let t = from; t < to; t++) out.push({ t, price: 99990 });
    return out;
  }
}

async function core(feed?: FakeFeed) {
  const clk = { t: T0 + 200 };
  const provider = new RealLike(clk);
  const db = await Db.open({ filePath: null });
  const c = createCore({ db, provider: provider as never, appVersion: 't', now: () => new Date(clk.t * 1000), feed });
  return { c, clk, provider };
}

describe('mercado en vivo (como en Polymarket)', () => {
  it('precio Chainlink del canal en vivo, precio a superar, diferencia, lo que dice el mercado y libro ordenado', async () => {
    const feed = new FakeFeed();
    const { c } = await core(feed);
    feed.data = [
      { t_ms: (T0 + 1) * 1000, price: 100000, source: 'chainlink' },
      { t_ms: (T0 + 100) * 1000, price: 100020, source: 'chainlink' },
      { t_ms: (T0 + 199) * 1000, price: 100050.5, source: 'chainlink' },
      { t_ms: (T0 + 199) * 1000, price: 100060, source: 'binance-rtds' },
    ];
    const s = await c.live.snapshot('btc');
    expect(feed.wants).toContain('btc');
    expect(s).toMatchObject({ asset: 'btc', slug: `btc-updown-5m-${T0}`, window_start_sec: T0, window_end_sec: T0 + 300, data_mode: 'real', price_to_beat: 100000, price_source: 'chainlink', price_note: null });
    expect(s.price!.price).toBe(100050.5);
    expect(s.diff).toBeCloseTo(50.5, 6);
    expect(s.series.every((t) => t.source === 'chainlink')).toBe(true);
    expect(s.up).toMatchObject({ bid: '0.61', ask: '0.62', mid: '0.615' });
    expect(s.up!.asks.map((l) => l.price)).toEqual(['0.62', '0.63']); // venden: de menor a mayor
    expect(s.up!.bids.map((l) => l.price)).toEqual(['0.61', '0.6']); // compran: de mayor a menor
    expect(s.down).toMatchObject({ bid: '0.38', ask: '0.39' });
    expect(s.market_p_up).toBeCloseTo(0.615, 6);
    expect(schemas['live.snapshot'].safeParse({ asset: 'xrp' }).success).toBe(false);
  });

  it('si Chainlink lleva > 30 s sin datos usa Binance del canal y lo avisa; sin canal, Binance por REST', async () => {
    const feed = new FakeFeed();
    const { c, provider } = await core(feed);
    feed.data = [
      { t_ms: (T0 + 120) * 1000, price: 100010, source: 'chainlink' },
      { t_ms: (T0 + 198) * 1000, price: 100030, source: 'binance-rtds' },
    ];
    let s = await c.live.snapshot('btc');
    expect(s.price_source).toBe('binance-rtds');
    expect(s.price_note).toMatch(/Binance.*Chainlink/);
    feed.data = [];
    s = await c.live.snapshot('btc');
    expect(s.price_source).toBe('binance-rest');
    expect(s.price!.price).toBe(99990);
    expect(s.diff).toBeCloseTo(-10, 6);
    expect(provider.restCalls).toBeGreaterThan(0);
  });

  it('POLY abierto a mitad de ventana: completa el tramo inicial de la gráfica con Binance', async () => {
    const feed = new FakeFeed();
    const { c } = await core(feed);
    feed.data = [{ t_ms: (T0 + 150) * 1000, price: 100040, source: 'chainlink' }, { t_ms: (T0 + 199) * 1000, price: 100045, source: 'chainlink' }];
    const s = await c.live.snapshot('btc');
    expect(s.series[0]!.t_ms).toBe(T0 * 1000);
    expect(s.series[0]!.source).toBe('binance-rest');
    expect(s.series[s.series.length - 1]!.source).toBe('chainlink');
    expect(s.price_source).toBe('chainlink');
  });

  it('en demostración no usa el canal real: todo simulado y marcado', async () => {
    const clk = { t: T0 + 200 };
    const feed = new FakeFeed();
    const db = await Db.open({ filePath: null });
    const c = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 't', now: () => new Date(clk.t * 1000), feed });
    const s = await c.live.snapshot('eth');
    expect(feed.wants).toHaveLength(0);
    expect(s.data_mode).toBe('simulado');
    expect(s.price_source).toBe('simulado');
    expect(s.series.length).toBeGreaterThan(100);
    expect(s.up!.asks.length).toBeGreaterThan(0);
  });

  it('no escribe nada en la base (se consulta cada segundo)', async () => {
    const feed = new FakeFeed();
    const { c } = await core(feed);
    const before = c.ctx.db.raw.export().length;
    const count = () => Number(c.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM http_cache')!.n);
    const n0 = count();
    for (let i = 0; i < 3; i++) await c.live.snapshot('btc');
    expect(count()).toBe(n0);
    expect(c.ctx.db.raw.export().length).toBe(before);
  });
});

describe('RTDS sin datos (0.18.0)', () => {
  it('un canal que nunca envía datos se reintenta cada vez más espaciado, no en bucle', () => {
    const tm = timers();
    FakeWs.all = [];
    const feed = new RtdsPriceFeed({ WebSocket: FakeWs as never, ...tm });
    for (let i = 0; i < 12 * 30; i++) { // 30 min mirando, sin un solo dato
      feed.want('btc');
      if (FakeWs.last && FakeWs.last.readyState === 0) FakeWs.last.open();
      tm.advance(5000);
    }
    // Antes: una reconexión cada ~8 s (≈ 225 en 30 min). Ahora: unas pocas.
    expect(FakeWs.all.length).toBeLessThan(12);
    expect(feed.status().error).toMatch(/no envía datos/);
  });
});
