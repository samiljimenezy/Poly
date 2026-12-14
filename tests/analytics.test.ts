import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import { computeAnalysis, exitScenarios, probabilitySensitivity, sizeSweep, takerFee, ValidationError, walkAsks } from '../src/analytics/engine';

const noFee = { status: 'verified' as const, rate: '0' };
const eq = (a: string | undefined, b: string) => expect(new Decimal(a!).eq(b)).toBe(true);

describe('motor cuantitativo — casos comprobados a mano', () => {
  it('precio 0.40, coste 100, sin comisión → 250 participaciones, +150 si gana, −100 si pierde', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0.40', stake: '100', user_probability: '0.5', quote: {}, fee: noFee });
    eq(r.shares, '250');
    eq(r.net_win, '150');
    eq(r.max_loss, '100');
    eq(r.total_cost, '100');
    eq(r.expected_value, '25'); // 0.5×250 − 100
    eq(r.roi, '1.5');
    eq(r.breakeven_probability, '0.4');
    expect(r.fee_status).toBe('verified');
  });

  it('con comisión documentada (tasa 0.05): comisión = 250×0.05×0.4×0.6 = 3', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0.40', stake: '100', user_probability: '0.5', quote: {}, fee: { status: 'verified', rate: '0.05' } });
    eq(r.fee, '3');
    eq(r.total_cost, '103');
    eq(r.net_win, '147');
    eq(r.max_loss, '103');
    eq(r.expected_value, '22');
  });

  it('ejemplo de la documentación: 100 participaciones a 0.50 con tasa 0.07 → 1.75 USDC', () => {
    expect(takerFee('100', '0.5', '0.07').toFixed()).toBe('1.75');
  });

  it('comisión desconocida: nunca asume cero en silencio', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0.40', stake: '100', user_probability: '0.5', quote: {}, fee: { status: 'unknown' } });
    expect(r.fee_status).toBe('unknown');
    expect(r.warnings.some((w) => w.includes('DESCONOCIDA'))).toBe(true);
    const r2 = computeAnalysis({ basis: 'manual', manual_price: '0.40', stake: '100', user_probability: '0.5', quote: {}, fee: { status: 'unknown' }, fee_assumption: '0.05' });
    expect(r2.fee_status).toBe('user_input');
    eq(r2.fee, '3');
  });

  it('spread y profundidad insuficiente: recorre el libro y avisa', () => {
    const asks = [{ price: '0.42', size: '100' }, { price: '0.41', size: '100' }]; // desordenado a propósito
    const fill = walkAsks(asks, new Decimal('100'), new Decimal(0));
    eq(fill.shares.toFixed(), '200');
    eq(fill.stake_filled.toFixed(), '83');
    eq(fill.unfilled_stake.toFixed(), '17');
    expect(fill.filled_fully).toBe(false);
    const r = computeAnalysis({ basis: 'orderbook_walk', asks, stake: '100', user_probability: '0.5', quote: { bid: '0.39', ask: '0.41' }, fee: noFee });
    eq(r.effective_price, '0.415');
    expect(r.warnings.some((w) => w.startsWith('PROFUNDIDAD INSUFICIENTE'))).toBe(true);
    eq(r.max_loss, '83');
  });

  it('libro suficiente: precio medio ponderado', () => {
    const asks = [{ price: '0.41', size: '100' }, { price: '0.42', size: '1000' }];
    const r = computeAnalysis({ basis: 'orderbook_walk', asks, stake: '83', user_probability: '0.5', quote: {}, fee: noFee });
    eq(r.shares, '200');
    eq(r.effective_price, '0.415');
    expect(r.warnings.some((w) => w.startsWith('PROFUNDIDAD'))).toBe(false);
  });

  it('mejor ask + deslizamiento', () => {
    const r = computeAnalysis({ basis: 'best_ask', stake: '100', user_probability: '0.6', quote: { ask: '0.49' }, slippage: '0.01', fee: noFee });
    eq(r.effective_price, '0.5');
    eq(r.shares, '200');
    eq(r.net_win, '100');
  });

  it('precio extremo 0.99: ganancia pequeña y aviso', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0.99', stake: '100', user_probability: '0.995', quote: {}, fee: noFee });
    eq(r.shares, '101.010101');
    eq(r.net_win, '1.010101');
    expect(r.warnings.some((w) => w.includes('extremo'))).toBe(true);
  });

  it('precio extremo 0.01', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0.01', stake: '10', user_probability: '0.02', quote: {}, fee: noFee });
    eq(r.shares, '1000');
    eq(r.net_win, '990');
    eq(r.expected_value, '10'); // 0.02×1000 − 10
  });

  it('validación de rangos', () => {
    const base = { basis: 'manual' as const, manual_price: '0.4', stake: '100', user_probability: '0.5', quote: {}, fee: noFee };
    expect(() => computeAnalysis({ ...base, user_probability: '1.2' })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, stake: '-5' })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, stake: '0' })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, manual_price: '1' })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, manual_price: 'abc' })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, basis: 'orderbook_walk', asks: [] })).toThrow(ValidationError);
    expect(() => computeAnalysis({ ...base, basis: 'best_ask', manual_price: undefined })).toThrow(ValidationError);
  });

  it('acepta coma decimal', () => {
    const r = computeAnalysis({ basis: 'manual', manual_price: '0,40', stake: '100', user_probability: '0,5', quote: {}, fee: noFee });
    eq(r.shares, '250');
  });

  it('escenarios de salida, tamaño y sensibilidad', () => {
    const ex = exitScenarios('250', '100', '0', ['0.6', '0.2']);
    expect(ex[0]!.pnl).toBe('50');
    expect(ex[1]!.pnl).toBe('-50');
    const ps = probabilitySensitivity('250', '100', '0.5');
    expect(ps.map((x) => x.ev)).toEqual(['0', '12.5', '25', '37.5', '50']);
    const sw = sizeSweep({ basis: 'orderbook_walk', asks: [{ price: '0.5', size: '100' }], user_probability: '0.6', quote: {}, fee: noFee }, ['10', '100']);
    expect(sw[0]!.fill_pct).toBe('100');
    expect(sw[1]!.fill_pct).toBe('50');
    expect(sw[1]!.note).toBe('libro insuficiente');
  });
});
