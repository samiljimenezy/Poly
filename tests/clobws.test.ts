import { describe, expect, it } from 'vitest';
import { applyLevel, ClobMarketFeed, CLOB_WS_URL, type MarketFeed, type WsBook, type WsTrade } from '../src/connectors/clobws';
import { HttpClient } from '../src/connectors/http';
import { PolymarketProvider } from '../src/connectors/polymarket';
import { FixtureProvider } from '../src/connectors/fixtures';
import { createCore } from '../src/services/core';
import { Db } from '../src/storage/db';

class FakeWs {
  static all: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; this.onclose?.({}); }
  open() { this.readyState = 1; this.onopen?.({}); }
  push(o: unknown) { this.onmessage?.({ data: typeof o === 'string' ? o : JSON.stringify(o) }); }
}

function timers() {
  let now = 5_000_000;
  const jobs: { fn: () => void; at: number; every?: number; id: number }[] = [];
  let id = 0;
  return {
    now: () => now,
    setInterval: ((fn: () => void, every: number) => { jobs.push({ fn, at: now + every, every, id: ++id }); return id; }) as unknown as typeof setInterval,
    clearInterval: ((i: number) => { const k = jobs.findIndex((j) => j.id === i); if (k >= 0) jobs.splice(k, 1); }) as unknown as typeof clearInterval,
    setTimeout: ((fn: () => void, ms: number) => { jobs.push({ fn, at: now + ms, id: ++id }); return id; }) as unknown as typeof setTimeout,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const j = jobs.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!j) break;
        now = j.at;
        if (j.every) j.at += j.every; else jobs.splice(jobs.indexOf(j), 1);
        j.fn();
      }
      now = end;
    },
  };
}

const UP = '111';
const DOWN = '222';

describe('canal de mercado en tiempo real (CLOB WebSocket)', () => {
  it('se suscribe a los dos tokens con la URL y el mensaje documentados y envía PING cada 10 s', () => {
    const tm = timers();
    FakeWs.all = [];
    const f = new ClobMarketFeed({ WebSocket: FakeWs as never, ...tm });
    f.want([DOWN, UP]);
    const ws = FakeWs.all[0]!;
    expect(ws.url).toBe(CLOB_WS_URL);
    ws.open();
    expect(JSON.parse(ws.sent[0]!)).toEqual({ assets_ids: [UP, DOWN], type: 'market', custom_feature_enabled: true });
    tm.advance(10_000);
    expect(ws.sent[1]).toBe('PING');
    f.close();
  });

  it('arma el libro con `book`, lo actualiza con `price_change` (size 0 = quita el nivel) y guarda operaciones', () => {
    const tm = timers();
    FakeWs.all = [];
    const f = new ClobMarketFeed({ WebSocket: FakeWs as never, ...tm });
    f.want([UP, DOWN]);
    const ws = FakeWs.all[0]!;
    ws.open();
    ws.push([
      { event_type: 'book', asset_id: UP, market: '0xm', bids: [{ price: '0.48', size: '30' }, { price: '0.50', size: '10' }], asks: [{ price: '0.55', size: '5' }, { price: '0.52', size: '20' }], timestamp: '1', hash: 'h' },
      { event_type: 'book', asset_id: 'otro', bids: [{ price: '0.1', size: '1' }], asks: [] },
    ]);
    expect(f.book(UP)!.bids.map((l) => l.price)).toEqual(['0.50', '0.48']);
    expect(f.book(UP)!.asks.map((l) => l.price)).toEqual(['0.52', '0.55']);
    expect(f.book('otro')).toBeUndefined();
    ws.push({ event_type: 'price_change', market: '0xm', price_changes: [
      { asset_id: UP, price: '0.51', size: '7', side: 'BUY' },
      { asset_id: UP, price: '0.52', size: '0', side: 'SELL' },
      { asset_id: DOWN, price: '0.4', size: '9', side: 'BUY' }, // sin libro base: se ignora hasta el próximo `book`
    ] });
    expect(f.book(UP)!.bids.map((l) => [l.price, l.size])).toEqual([['0.51', '7'], ['0.50', '10'], ['0.48', '30']]);
    expect(f.book(UP)!.asks.map((l) => l.price)).toEqual(['0.55']);
    expect(f.book(DOWN)).toBeUndefined();
    ws.push({ event_type: 'last_trade_price', asset_id: UP, market: '0xm', price: '0.55', side: 'BUY', size: '12', fee_rate_bps: '0', timestamp: '1797163290123' });
    ws.push('PONG');
    expect(f.trades([UP, DOWN], 0)).toEqual([{ asset_id: UP, price: '0.55', size: '12', side: 'BUY', t_ms: 1797163290123 }]);
    expect(applyLevel([{ price: '0.2', size: '1' }], '0.2', '0', false)).toEqual([]);
    f.close();
  });

  it('ventana nueva (otros tokens) ⇒ nueva suscripción; sin datos 40 s ⇒ reconecta; si nadie mira ⇒ se cierra', () => {
    const tm = timers();
    FakeWs.all = [];
    const f = new ClobMarketFeed({ WebSocket: FakeWs as never, ...tm });
    f.want([UP, DOWN]);
    FakeWs.all[0]!.open();
    f.want(['333', '444']);
    expect(FakeWs.all).toHaveLength(2);
    expect(FakeWs.all[0]!.readyState).toBe(3);
    FakeWs.all[1]!.open();
    expect(JSON.parse(FakeWs.all[1]!.sent[0]!).assets_ids).toEqual(['333', '444']);
    for (let i = 0; i < 6; i++) { tm.advance(10_000); f.want(['333', '444']); } // 60 s sin mensajes
    expect(FakeWs.all.length).toBeGreaterThanOrEqual(3);
    FakeWs.all[FakeWs.all.length - 1]!.open();
    tm.advance(200_000); // nadie pide nada
    expect(f.status().connected).toBe(false);
    const n = FakeWs.all.length;
    tm.advance(600_000);
    expect(FakeWs.all.length).toBe(n);
  });
});

class FakeMarket implements MarketFeed {
  wants: string[][] = [];
  books = new Map<string, WsBook>();
  log: WsTrade[] = [];
  connected = true;
  want(ids: string[]) { this.wants.push(ids); }
  book(id: string) { return this.books.get(id); }
  trades(ids: string[], from: number) { return this.log.filter((t) => ids.includes(t.asset_id) && t.t_ms >= from); }
  status() { return { connected: this.connected, last_msg_ms: 1, error: null, assets: [] }; }
  close() {}
}

const T0 = 1797163200;

describe('libro en tiempo real y últimas operaciones en el bloque en vivo', () => {
  async function setup(market?: FakeMarket, trades: Record<string, unknown>[] = []) {
    const clk = { t: T0 + 200 };
    class P extends FixtureProvider {
      override readonly source = 'gamma-api' as never;
      restBooks = 0;
      constructor() { super(() => clk.t); }
      override async getBooks(ids: string[]) { this.restBooks++; return super.getBooks(ids); }
      override async getTrades() { return trades; }
    }
    const provider = new P();
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: provider as never, appVersion: 't', now: () => new Date(clk.t * 1000), marketFeed: market });
    const ev = (await provider.getEventBySlug(`btc-updown-5m-${T0}`)) as { markets: { clobTokenIds: string; conditionId: string }[] };
    const [up, down] = JSON.parse(ev.markets[0]!.clobTokenIds) as string[];
    return { core, provider, up: up!, down: down!, cond: ev.markets[0]!.conditionId };
  }

  it('usa el libro del canal en tiempo real cuando lo tiene; si no, el REST', async () => {
    const m = new FakeMarket();
    const s = await setup(m);
    let snap = await s.core.live.snapshot('btc');
    expect(snap.books_source).toBe('rest'); // aún sin libros del canal
    expect(m.wants[0]!.sort()).toEqual([s.up, s.down].sort());
    m.books.set(s.up, { asset_id: s.up, bids: [{ price: '0.70', size: '100' }], asks: [{ price: '0.72', size: '50' }], updated_ms: Date.now() });
    m.books.set(s.down, { asset_id: s.down, bids: [{ price: '0.28', size: '80' }], asks: [{ price: '0.30', size: '40' }], updated_ms: Date.now() });
    const before = s.provider.restBooks;
    snap = await s.core.live.snapshot('btc');
    expect(snap.books_source).toBe('ws');
    expect(snap.up).toMatchObject({ bid: '0.7', ask: '0.72', mid: '0.71' });
    expect(snap.market_p_up).toBeCloseTo(0.71, 6);
    expect(s.provider.restBooks).toBe(before); // no consultó el REST
    m.connected = false;
    snap = await s.core.live.snapshot('btc');
    expect(snap.books_source).toBe('rest');
  });

  it('últimas operaciones: Data API + canal, sin duplicar, sólo de esta ventana, más recientes primero', async () => {
    const m = new FakeMarket();
    const s0 = await setup(m);
    const tr = [
      { side: 'BUY', token_id: s0.up, size: 10, price: 0.6, timestamp: T0 + 150, outcome: 'Up' },
      { side: 'SELL', token_id: s0.down, size: 4, price: 0.41, timestamp: T0 + 120, outcome: 'Down' },
      { side: 'BUY', token_id: s0.up, size: 99, price: 0.5, timestamp: T0 - 30, outcome: 'Up' }, // ventana anterior
      { side: 'BUY', token_id: s0.up, size: -3, price: 0.5, timestamp: T0 + 100, outcome: 'Up' }, // imposible: se descarta
    ];
    const s = await setup(m, tr);
    m.log = [
      { asset_id: s.up, price: '0.6', size: '10', side: 'BUY', t_ms: (T0 + 150) * 1000 + 300 }, // la misma que la Data API
      { asset_id: s.down, price: '0.39', size: '25', side: 'BUY', t_ms: (T0 + 190) * 1000 },
    ];
    const snap = await s.core.live.snapshot('btc');
    expect(snap.trades.map((t) => [t.outcome, t.side, t.price, t.size, t.source])).toEqual([
      ['Down', 'BUY', '0.39', '25', 'ws'],
      ['Up', 'BUY', '0.6', '10', 'ws'],
      ['Down', 'SELL', '0.41', '4', 'data-api'],
    ]);
  });

  it('en demostración las operaciones son simuladas y marcadas', async () => {
    const clk = { t: T0 + 200 };
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 't', now: () => new Date(clk.t * 1000), marketFeed: new FakeMarket() });
    const snap = await core.live.snapshot('btc');
    expect(snap.trades.length).toBeGreaterThan(5);
    expect(snap.trades.every((t) => t.source === 'simulado' && t.t_ms >= T0 * 1000)).toBe(true);
    expect(snap.trades.every((t) => Number(t.size) > 0 && Number(t.price) > 0 && Number(t.price) < 1)).toBe(true);
    expect(snap.books_source).toBe('rest');
  });

  it('la Data API se consulta con la ruta y parámetros documentados', async () => {
    const urls: string[] = [];
    const fake = async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ data: [{ side: 'BUY', token_id: '1', size: 3, price: 0.5, timestamp: 1, outcome: 'Up' }], pagination: { next_cursor: null, has_more: false } }) };
    };
    const p = new PolymarketProvider(new HttpClient(fake, { sleep: async () => {}, minIntervalMs: 0, maxRetries: 0 }));
    const r = await p.getTrades('0xabc', 50);
    expect(r).toHaveLength(1);
    expect(urls[0]).toBe('https://data-api.polymarket.com/v2/trades?condition=0xabc&limit=50&taker_only=true');
  });
});
