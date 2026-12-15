import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import { FixtureProvider } from '../src/connectors/fixtures';
import { simPrice } from '../src/connectors/fixtures-updown';
import { createCore } from '../src/services/core';
import { Db } from '../src/storage/db';
import { walkBids } from '../src/analytics/engine';
import { simulateCapital, DEFAULT_MODEL_STRATEGY, type Trade } from '../src/backtest/engine';
import type { PaperPosition } from '../src/services/paper';

const T0 = 1797163200;

async function setup(start = T0 + 120) {
  let clock = start;
  const db = await Db.open({ filePath: null });
  const core = createCore({ db, provider: new FixtureProvider(() => clock), appVersion: 'test', now: () => new Date(clock * 1000) });
  return { core, db, set: (t: number) => (clock = t) };
}

describe('cuenta de dinero ficticio', () => {
  it('saldo inicial 1000, depósitos, retiros y validaciones', async () => {
    const { core } = await setup();
    expect(core.paper.account().balance).toBe('1000');
    expect(core.paper.deposit('250.5').balance).toBe('1250.5');
    expect(core.paper.withdraw('50').balance).toBe('1200.5');
    expect(() => core.paper.withdraw('5000')).toThrow(/insuficiente/);
    expect(() => core.paper.deposit('-3')).toThrow();
    expect(() => core.paper.deposit('abc')).toThrow();
    const s = core.paper.summary();
    expect(s.base).toBe('1200.50'); // 1000 + 200,5 netos
    expect(s.total_pnl).toBe('0.00');
    expect(core.paper.movements().length).toBe(3); // apertura, depósito, retiro
  });

  it('comprar Up al libro descuenta coste exacto y la liquidación paga 1 por participación ganadora', async () => {
    const { core, set } = await setup();
    const pos = (await core.dispatch('paper.buy', { asset: 'btc', interval: '5m', side: 'Up', amount: '20' })) as PaperPosition;
    expect(pos.status).toBe('abierta');
    const cost = new Decimal(pos.cost);
    expect(cost.eq(new Decimal(pos.stake).plus(pos.fee))).toBe(true);
    expect(new Decimal(core.paper.account().balance).eq(new Decimal(1000).minus(cost))).toBe(true);
    set(T0 + 340); // fin T0+300 + 30 s
    expect(await core.paper.settle()).toBe(1);
    const closed = core.paper.positions({ status: 'cerradas' })[0]!;
    const upWon = simPrice('btc', T0 + 300) >= simPrice('btc', T0);
    expect(closed.status).toBe(upWon ? 'ganada' : 'perdida');
    const expectedPnl = upWon ? new Decimal(pos.shares).minus(pos.cost) : new Decimal(pos.cost).neg();
    expect(new Decimal(closed.pnl!).eq(expectedPnl.toDecimalPlaces(6))).toBe(true);
    const s = core.paper.summary();
    expect(new Decimal(s.total_pnl).minus(expectedPnl).abs().lt(0.01)).toBe(true);
  });

  it('no deja comprar sin saldo ni reiniciar con posiciones abiertas; vender cierra al bid', async () => {
    const { core } = await setup();
    await expect(core.dispatch('paper.buy', { asset: 'btc', interval: '5m', side: 'Down', amount: '5000' })).rejects.toThrow(/insuficiente/);
    const pos = (await core.dispatch('paper.buy', { asset: 'btc', interval: '5m', side: 'Down', amount: '10' })) as PaperPosition;
    expect(() => core.paper.reset('500')).toThrow(/abierta/);
    const sold = (await core.dispatch('paper.sell', { id: pos.id })) as PaperPosition;
    expect(sold.status).toBe('vendida');
    expect(Number(sold.pnl)).toBeLessThan(0); // spread + 2 comisiones: vender al instante pierde
    expect(core.paper.reset('500').balance).toBe('500');
    expect(core.paper.summary().closed).toBe(0); // estadísticas desde el reinicio
  });

  it('la cuenta simulada y la real están separadas', async () => {
    const { core } = await setup();
    core.paper.deposit('1');
    expect(core.paper.account().source).toBe('fixture-simulado');
  });

  it('vender recorre bids con comisión (caso a mano)', () => {
    const s = walkBids([{ price: '0.6', size: '50' }, { price: '0.5', size: '100' }], new Decimal(100), new Decimal(0.07));
    // 50×0,6 + 50×0,5 = 55 ; comisión = 50×0,07×0,6×0,4 + 50×0,07×0,5×0,5 = 0,84 + 0,875 = 1,715
    expect(s.gross.toFixed()).toBe('55');
    expect(s.fee.toFixed()).toBe('1.715');
    expect(s.proceeds.toFixed()).toBe('53.285');
  });
});

describe('POLY opera solo con dinero ficticio', () => {
  it('abre posiciones cuando recomienda, nunca deja saldo negativo y liquida', async () => {
    const { core, set } = await setup(T0);
    core.forward.setConfig({ ...core.forward.config(), auto_trade: true, trade_mode: 'edge', max_daily_loss: '0', max_loss_streak: 0, min_edge: '0', stake: '10' }); // umbral 0 para forzar operaciones en el simulador
    for (let t = T0; t <= T0 + 2 * 3600; t += 15) {
      set(t);
      await core.forward.tick();
      expect(Number(core.paper.account().balance)).toBeGreaterThanOrEqual(0);
    }
    const s = core.paper.summary();
    expect(s.poly.n).toBeGreaterThan(5);
    const all = core.paper.positions({ limit: 500 });
    expect(all.every((p) => p.origin === 'poly-auto')).toBe(true);
    // Coherencia contable: saldo = inicial + Σ pnl cerradas − coste abiertas
    const pnl = all.filter((p) => p.status !== 'abierta').reduce((a, p) => a.plus(p.pnl ?? 0), new Decimal(0));
    const openCost = all.filter((p) => p.status === 'abierta').reduce((a, p) => a.plus(p.cost), new Decimal(0));
    expect(new Decimal(core.paper.account().balance).minus(new Decimal(1000).plus(pnl).minus(openCost)).abs().lt('0.0001')).toBe(true);
  }, 60000);
});

describe('backtest con capital', () => {
  const tr = (id: string, dec: string, res: string, cost: string, payout: string): Trade => ({
    market_id: id, question: id, segment: 'desarrollo', decision_at_utc: dec, data_used_until_utc: dec, outcome_label: 'Up', token_id: 'U',
    observed_price: '0.5', entry_price: '0.5', shares: '20', fee: '0', cost, resolution: Number(payout) > 0 ? 'gana' : 'pierde', payout, pnl: String(Number(payout) - Number(cost)), resolved_at_utc: res,
  });
  it('importe fijo: salta operaciones sin saldo y no usa ganancias aún no cobradas', () => {
    const trades = [
      tr('a', '2026-01-01T00:00:00Z', '2026-01-01T00:05:00Z', '10', '20'),
      tr('b', '2026-01-01T00:01:00Z', '2026-01-01T00:06:00Z', '10', '0'),
      tr('c', '2026-01-01T00:02:00Z', '2026-01-01T00:07:00Z', '10', '20'), // sin saldo: a y b aún no se han resuelto
      tr('d', '2026-01-01T00:10:00Z', '2026-01-01T00:15:00Z', '10', '20'),
    ];
    const r = simulateCapital(trades, { ...DEFAULT_MODEL_STRATEGY, sizing: { stake: '10' }, capital: { initial: '20', mode: 'fixed', percent: 2 } });
    expect(r.taken).toBe(3);
    expect(r.skipped_insufficient).toBe(1);
    expect(r.final).toBe('30.00'); // 20 −10(a) −10(b) [c sin saldo] +20(a) +0(b) −10(d) +20(d)
    expect(r.roi).toBe(0.5);
  });
  it('% del capital: el importe crece con las ganancias cobradas', () => {
    const trades = [tr('a', '2026-01-01T00:00:00Z', '2026-01-01T00:05:00Z', '10', '20'), tr('b', '2026-01-01T00:10:00Z', '2026-01-01T00:15:00Z', '10', '20')];
    const r = simulateCapital(trades, { ...DEFAULT_MODEL_STRATEGY, sizing: { stake: '10' }, capital: { initial: '100', mode: 'percent', percent: 10 } });
    // 1ª: 10 % de 100 = 10 → +10 ⇒ 110 ; 2ª: 10 % de 110 = 11 → +11 ⇒ 121
    expect(r.final).toBe('121.00');
  });
});

describe('piloto automático: modo seguir la predicción', () => {
  it('opera casi cada ventana, respeta precio máximo, registra cada decisión y cuadra las cuentas', async () => {
    const { core, set } = await setup(T0);
    core.forward.setConfig({ ...core.forward.config(), auto_trade: true, trade_mode: 'direction', max_daily_loss: '0', max_loss_streak: 0, min_confidence: 0, max_entry_price: 0.99, stake: '10', pairs: ['btc:5m'] });
    for (let t = T0; t <= T0 + 2 * 3600; t += 15) {
      set(t);
      await core.forward.tick();
    }
    const act = core.forward.activity(100) as { note: string; paper_side: string | null }[];
    expect(act.length).toBeGreaterThanOrEqual(23); // 24 ventanas de 5 m en 2 h
    const traded = act.filter((a) => a.paper_side);
    expect(traded.length).toBeGreaterThan(act.length * 0.8);
    expect(act.every((a) => a.note.length > 0)).toBe(true);
    const all = core.paper.positions({ limit: 500 });
    const pnl = all.filter((p) => p.status !== 'abierta').reduce((a, p) => a.plus(p.pnl ?? 0), new Decimal(0));
    const openCost = all.filter((p) => p.status === 'abierta').reduce((a, p) => a.plus(p.cost), new Decimal(0));
    expect(new Decimal(core.paper.account().balance).minus(new Decimal(1000).plus(pnl).minus(openCost)).abs().lt('0.0001')).toBe(true);
    // Precio máximo: con 0,5 no compra nada más caro que 0,5
    const { core: c2, set: s2 } = await setup(T0);
    c2.forward.setConfig({ ...c2.forward.config(), auto_trade: true, trade_mode: 'direction', max_daily_loss: '0', max_loss_streak: 0, min_confidence: 0, max_entry_price: 0.5, pairs: ['btc:5m'] });
    for (let t = T0; t <= T0 + 3600; t += 15) { s2(t); await c2.forward.tick(); }
    expect(c2.paper.positions({ limit: 500 }).every((p) => Number(p.avg_price) <= 0.5 + 0.06)).toBe(true); // recorre niveles: tolerancia de profundidad
    const sched = core.forward.schedule();
    expect(sched[0]!.next_decision_sec).toBeGreaterThan(sched[0]!.now_sec);
  }, 60000);
});
