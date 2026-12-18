import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import type { AutoConfig } from '../src/services/forward';
import { Db } from '../src/storage/db';

const T0 = 1797163200;
const END = T0 + 300;
type Raw = Record<string, unknown>;

/** Precios del subyacente y del libro controlados a mano (cierre puntual, sin TWAP). */
class Scripted extends FixtureProvider {
  price: (t: number) => number = () => 100;
  ask = '0.80';
  size = '1000';
  winner: 'Up' | 'Down' = 'Up';
  fetchDelay = 0;
  constructor(private clk: { t: number }) { super(() => clk.t); }
  override async getEventBySlug(slug: string) {
    const e = (await super.getEventBySlug(slug)) as Raw | null;
    if (!e) return null;
    const meta = e.eventMetadata as Raw;
    if (meta.priceToBeat) meta.priceToBeat = 100;
    const m = (e.markets as Raw[])[0]!;
    if (m.closed) m.outcomePrices = JSON.stringify(this.winner === 'Up' ? ['1', '0'] : ['0', '1']);
    return e;
  }
  override async getReferenceKlines(_a: never, from: number, to: number) {
    const out = [];
    for (let t = Math.floor(from / 60) * 60; t < to; t += 60) out.push({ t, open: 100 + ((t / 60) % 2) * 0.02, close: t + 60 > this.clk.t ? this.price(this.clk.t) : 100 + ((t / 60 + 1) % 2) * 0.02 });
    return out;
  }
  override async getBooks(ids: string[]) {
    this.clk.t += this.fetchDelay;
    return ids.map((id) => ({ asset_id: id, bids: [{ price: '0.10', size: '1000' }], asks: [{ price: id.endsWith('1') ? this.ask : '0.95', size: this.size }] }));
  }
}

async function setup(patch: Partial<AutoConfig> = {}) {
  const clk = { t: T0 + 100 };
  const provider = new Scripted(clk);
  const db = await Db.open({ filePath: null });
  const core = createCore({ db, provider, appVersion: 'test', now: () => new Date(clk.t * 1000) });
  core.recorder.setConfig({ enabled: false }); // aislar: sólo el piloto de último minuto
  core.tournament.setConfig({ enabled: false });
  core.forward.setConfig({ ...core.forward.config(), auto_trade: true, trade_mode: 'late', pairs: ['btc:5m'], ...patch }); // 0.8.0: el piloto antiguo viene apagado
  const at = async (secondsBeforeClose: number, window = 0) => { clk.t = END + window * 300 - secondsBeforeClose; return core.forward.tick(); };
  const note = () => (core.forward.activity(1) as unknown as { note: string }[])[0]!.note;
  return { core, db, provider, clk, at, note, positions: () => core.paper.positions({ limit: 100 }) };
}

describe('piloto: modo último minuto', () => {
  it('sigue vigilando y compra cuando la probabilidad llega, una sola vez y enlazada a su predicción', async () => {
    const s = await setup();
    s.provider.price = () => 100; // 50 %
    await s.at(60);
    expect(s.positions()).toHaveLength(0);
    expect(s.note()).toMatch(/no operó.*mínimo 90,0 %/);
    s.provider.price = () => 100.5; // claramente Up
    expect((await s.at(30)).traded).toBe(1);
    expect((await s.at(25)).traded).toBe(0);
    expect(s.positions()).toHaveLength(1);
    expect(s.positions()[0]!.side).toBe('Up');
    expect(s.note()).toMatch(/operó Up.*a 30 s del cierre/);
    const rows = s.core.forward.list();
    expect(rows).toHaveLength(1);
    expect(s.positions()[0]!.prediction_id).toBe(rows[0]!.id);
    expect(rows[0]!.p_up).toBeLessThan(0.9); // la predicción registrada no se reescribe
  });

  it('sin vendedores, la probabilidad del mercado sale del libro y no del precio indicativo', async () => {
    const s = await setup();
    s.provider.price = () => 100.5;
    s.provider.getBooks = async (ids: string[]) => ids.map((id) => ({ asset_id: id, bids: id.endsWith('1') ? [{ price: '0.99', size: '500' }] : [], asks: id.endsWith('1') ? [] : [{ price: '0.01', size: '500' }] }));
    await s.at(60);
    expect(s.core.forward.list()[0]!.market_p_up).toBe(0.99);
    await s.at(30);
    expect(s.note()).toMatch(/nadie vende Up/);
  });

  it('no compra fuera del tramo ni si los datos llegan tarde', async () => {
    const s = await setup();
    s.provider.price = () => 100.5;
    await s.at(61);
    await s.at(14);
    expect(s.positions()).toHaveLength(0);
    s.provider.fetchDelay = 6;
    await s.at(18);
    expect(s.positions()).toHaveLength(0);
  });

  it('exige ventaja tras comisión aunque la probabilidad sea alta', async () => {
    const s = await setup();
    s.provider.price = () => 100.5;
    s.provider.ask = '0.98';
    await s.at(40);
    expect(s.positions()).toHaveLength(0);
    expect(s.note()).toMatch(/ventaja menor/);
    s.provider.ask = '0.90';
    expect((await s.at(35)).traded).toBe(1);
  });

  it('no compra si el libro no cubre el importe completo', async () => {
    const s = await setup();
    s.provider.price = () => 100.5;
    s.provider.size = '5';
    await s.at(40);
    expect(s.positions()).toHaveLength(0);
    expect(s.note()).toMatch(/poca liquidez/);
  });
});

describe('piloto: frenos', () => {
  const lose = async (s: Awaited<ReturnType<typeof setup>>, window: number) => {
    const before = s.positions().length;
    await s.at(30, window);
    await s.at(-40, window); // 40 s después del cierre: liquida
    return s.positions().length - before;
  };

  it('para tras la racha de pérdidas, se reanuda a mano y al día siguiente', async () => {
    const s = await setup({ max_loss_streak: 2, max_daily_loss: '0' });
    s.provider.price = () => 100.5;
    s.provider.winner = 'Down';
    expect(await lose(s, 0)).toBe(1);
    expect(await lose(s, 1)).toBe(1);
    expect(s.core.forward.brakes().paused).toBe(true);
    expect(await lose(s, 2)).toBe(0);
    expect(s.note()).toMatch(/piloto en pausa: 2 pérdidas seguidas/);
    expect(s.core.forward.resumeBrakes().paused).toBe(false);
    expect(await lose(s, 3)).toBe(1);
    expect(await lose(s, 4)).toBe(1);
    expect(s.core.forward.brakes().paused).toBe(true);
    s.clk.t += 86400;
    expect(s.core.forward.brakes().paused).toBe(false);
  });

  it('la pérdida del día nunca supera el límite, contando posiciones abiertas', async () => {
    const s = await setup({ max_loss_streak: 0, max_daily_loss: '25' });
    s.provider.price = () => 100.5;
    s.provider.winner = 'Down';
    for (let w = 0; w < 5; w++) await lose(s, w);
    expect(s.positions()).toHaveLength(2); // dos de ~10 USDC; la tercera rebasaría 25
    expect(-Number(s.core.forward.brakes().pnl)).toBeLessThanOrEqual(25);
    expect(s.note()).toMatch(/freno diario/);
    const two = await setup({ pairs: ['btc:5m', 'eth:5m', 'sol:5m'], max_loss_streak: 0, max_daily_loss: '25' });
    two.provider.price = () => 100.5;
    await two.at(30); // tres pares a la vez, ninguna resuelta aún
    expect(two.positions()).toHaveLength(2);
  });

  it('los frenos también valen en los otros modos y no cuentan compras manuales', async () => {
    const s = await setup({ trade_mode: 'direction', min_confidence: 0, max_entry_price: 0.99, max_daily_loss: '5' });
    s.provider.price = () => 100.5;
    await s.at(50);
    expect(s.positions()).toHaveLength(0);
    expect(s.note()).toMatch(/freno diario/);
    await s.core.dispatch('paper.buy', { asset: 'btc', interval: '5m', side: 'Up', amount: '50' });
    expect(s.core.forward.brakes().open_cost).toBe('0.00');
  });
});

describe('configuración', () => {
  it('una configuración guardada por 0.6.0 conserva su modo y recibe los frenos por defecto', async () => {
    const s = await setup();
    s.db.run("INSERT OR REPLACE INTO settings(key, value) VALUES ('autopredict', ?)", [JSON.stringify({ trade_mode: 'direction', stake: '7' })]);
    expect(s.core.forward.config()).toMatchObject({ trade_mode: 'direction', stake: '7', max_daily_loss: '50', max_loss_streak: 4 });
  });
  it('el proceso principal valida el tramo', async () => {
    const s = await setup();
    const c = s.core.forward.config();
    const v = (schemas as unknown as Record<string, { safeParse(x: unknown): { success: boolean } }>)['fw.setConfig']!;
    expect(v.safeParse(c).success).toBe(true);
    expect(v.safeParse({ ...c, late_from_seconds: 20, late_to_seconds: 30 }).success).toBe(false);
    expect(v.safeParse({ ...c, late_min_prob: 1.2 }).success).toBe(false);
  });
});
