import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { LiquidationFeed, parseCalendar, parseRss, SimulatedSignalSource } from '../src/connectors/signals';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import { Rolling } from '../src/services/recorder';
import { Db } from '../src/storage/db';
import type { LiveSignalRow } from '../src/shared/contracts';

const T0 = 1797163200; // múltiplo de 300

describe('fuentes públicas: formatos', () => {
  it('lee RSS (con CDATA) y el calendario semanal', () => {
    const xml = `<rss><channel><item><title><![CDATA[Bitcoin ETF sees record inflows]]></title><link>https://x/a</link><pubDate>Tue, 15 Dec 2026 18:00:00 GMT</pubDate></item><item><title>Sin fecha</title></item></channel></rss>`;
    const h = parseRss(xml, 'CoinDesk');
    expect(h).toHaveLength(1);
    expect(h[0]!.title).toBe('Bitcoin ETF sees record inflows');
    expect(h[0]!.time_sec).toBe(Date.parse('2026-12-15T18:00:00Z') / 1000);
    const c = parseCalendar([{ title: 'CPI m/m', country: 'USD', date: '2026-12-16T08:30:00-05:00', impact: 'High' }, { title: 'x', date: 'nope' }]);
    expect(c).toHaveLength(1);
    expect(c[0]!.time_sec).toBe(Date.parse('2026-12-16T13:30:00Z') / 1000);
  });

  it('liquidaciones: SELL = largos liquidados; suma por ventana de tiempo', () => {
    let now = T0 * 1000;
    const f = new LiquidationFeed(undefined, () => now);
    f.onMessage(JSON.stringify({ e: 'forceOrder', o: { s: 'BTCUSDT', S: 'SELL', q: '0.5', ap: '90000', T: (T0 - 10) * 1000 } }));
    f.onMessage(JSON.stringify({ e: 'forceOrder', o: { s: 'BTCUSDT', S: 'BUY', q: '1', ap: '90000', T: (T0 - 400) * 1000 } }));
    f.onMessage(JSON.stringify({ e: 'forceOrder', o: { s: 'DOGEUSDT', S: 'SELL', q: '1', ap: '1', T: T0 * 1000 } }));
    expect(f.sum('btc', T0)).toEqual({ long: 45000, short: 0 });
    expect(f.sum('btc', T0, 600).short).toBe(90000);
    now += 1000;
  });
});

describe('búfer circular de velas', () => {
  it('guarda en orden, rellena huecos, corta lo posterior y descarta lo viejo', () => {
    const r = new Rolling(1, 100);
    for (let t = 1000; t < 1050; t++) if (t !== 1020) r.put({ t, close: t, vol: 1, buy: 0.5 });
    const s = r.series()!;
    expect(s.t0).toBe(1000);
    expect(s.close.length).toBe(50);
    expect(s.close[20]).toBe(1019); // hueco relleno con el precio anterior
    expect(s.vol[20]).toBe(0);
    for (let t = 1050; t < 1300; t++) r.put({ t, close: t, vol: 1, buy: 0.5 });
    const s2 = r.series()!;
    expect(s2.t0 + (s2.close.length - 1)).toBe(1299);
    expect(s2.close[s2.close.length - 1]).toBe(1299);
    expect(s2.close.length).toBeLessThanOrEqual(100);
    expect(s2.t0).toBeGreaterThan(1150);
  });
});

describe('recolector en vivo (señales simuladas)', () => {
  it('graba los 6 momentos de cada moneda y los completa con el resultado oficial al cerrar', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-rec-'));
    const clk = { t: T0 + 2 };
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 'test', labDir: dir, now: () => new Date(clk.t * 1000) });
    core.forward.setConfig({ ...core.forward.config(), enabled: false, pairs: [] });
    expect(schemas['collector.setConfig'].safeParse({ enabled: false, extra: 1 }).success).toBe(false);
    for (const left of [300, 240, 180, 120, 60, 30]) {
      clk.t = T0 + 300 - left + 3;
      await core.recorder.tick();
    }
    let st = core.recorder.status();
    expect(st.data_mode).toBe('simulado');
    expect(st.pending).toBe(18);
    expect(st.sources.find((s) => s.key === 'spot')!.state).toBe('verde');
    clk.t = T0 + 300 + 90;
    await core.recorder.tick();
    st = core.recorder.status();
    expect(st.pending).toBe(0);
    const rows = core.recorder.liveRows() as LiveSignalRow[];
    expect(rows).toHaveLength(18);
    const r = rows.find((x) => x.asset === 'btc' && x.left === 60)!;
    expect(r.official).toBe(true);
    expect([0, 1]).toContain(r.y);
    expect(r.t).toBe(T0 + 240);
    expect(r.x.length).toBeGreaterThan(10);
    expect(r.x[11]).not.toBeNull(); // señales de las otras monedas
    expect(Math.abs(r.extra.coinbase_premium_bps!)).toBeLessThan(50);
    expect(r.market_p_up).toBeGreaterThan(0);
    // Un momento ya grabado no se repite aunque el paso vuelva a pasar.
    clk.t = T0 + 300 - 60 + 5;
    await core.recorder.tick();
    expect(core.recorder.status().pending).toBe(0);
    // Apagado: no graba.
    core.recorder.setConfig({ enabled: false });
    clk.t = T0 + 600 + 3;
    await core.recorder.tick();
    expect(core.recorder.status().pending).toBe(0);
    expect(core.recorder.status().sources[0]!.state).toBe('apagado');
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('la fuente simulada nunca da datos del futuro', async () => {
    const s = new SimulatedSignalSource(() => T0);
    const c = await s.spotSeconds('btc', T0 - 10, T0 + 10);
    expect(c.every((x) => x.t < T0)).toBe(true);
  });
});
