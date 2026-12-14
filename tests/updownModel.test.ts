import { describe, expect, it } from 'vitest';
import { effectiveSeconds, ewmaVolPerSqrtSec, normalCdf, predictFromSeries, predictUp, recommend } from '../src/analytics/updownModel';

describe('modelo Up/Down', () => {
  it('Φ correcta en puntos conocidos', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1)).toBeCloseTo(0.841345, 5);
    expect(normalCdf(-1.959964)).toBeCloseTo(0.025, 5);
  });

  it('precio igual al price to beat ⇒ 50 %; por encima ⇒ Up más probable; por debajo ⇒ Down', () => {
    const base = { price_to_beat: 100, seconds_remaining: 300, sigma_per_sqrt_sec: 0.0001, twap_seconds: 0 };
    expect(predictUp({ ...base, current_price: 100 }).p_up).toBeCloseTo(0.5, 6);
    expect(predictUp({ ...base, current_price: 100.1 }).direction).toBe('up');
    expect(predictUp({ ...base, current_price: 99.9 }).direction).toBe('down');
  });

  it('caso a mano: +10 pb, σ√τ = 10 pb ⇒ z ≈ 1 ⇒ P(Up) ≈ 84 %', () => {
    // σ = 0,001/√100 s; τ = 100 s ⇒ σ√τ = 0,001 = 10 pb; ln(S/K) ≈ 0,001
    const o = predictUp({ price_to_beat: 100, current_price: 100 * Math.exp(0.001), seconds_remaining: 100, sigma_per_sqrt_sec: 0.0001, twap_seconds: 0 });
    expect(o.z).toBeCloseTo(1, 6);
    expect(o.p_up).toBeCloseTo(0.8413, 3);
    expect(o.expected_move_bps).toBeCloseTo(10, 6);
  });

  it('menos tiempo o menos volatilidad ⇒ más confianza', () => {
    const b = { price_to_beat: 100, current_price: 100.05, sigma_per_sqrt_sec: 0.0001, twap_seconds: 0 };
    expect(predictUp({ ...b, seconds_remaining: 30 }).p_up).toBeGreaterThan(predictUp({ ...b, seconds_remaining: 600 }).p_up);
    expect(predictUp({ ...b, seconds_remaining: 300, sigma_per_sqrt_sec: 0.00005 }).p_up).toBeGreaterThan(predictUp({ ...b, seconds_remaining: 300 }).p_up);
    expect(predictUp({ ...b, seconds_remaining: 0 }).p_up).toBe(0.995); // tope documentado
  });

  it('ajuste por TWAP de 60 s: τ_ef = τ − 40 (τ ≥ 60) y τ³/(3·60²) (τ < 60), continuo en 60', () => {
    expect(effectiveSeconds(300, 60)).toBe(260);
    expect(effectiveSeconds(60, 60)).toBeCloseTo(20, 9);
    expect(effectiveSeconds(59.999, 60)).toBeCloseTo(20, 2);
    expect(effectiveSeconds(30, 60)).toBeCloseTo(2.5, 9);
    expect(effectiveSeconds(300, 0)).toBe(300);
  });

  it('volatilidad EWMA: serie constante ⇒ ~0; exige mínimo de datos', () => {
    expect(ewmaVolPerSqrtSec([1, 1, 1])).toBeNull();
    const flat = ewmaVolPerSqrtSec(Array(30).fill(100))!;
    expect(flat.sigma).toBeLessThan(1e-6);
    const alt = ewmaVolPerSqrtSec(Array.from({ length: 31 }, (_, i) => (i % 2 ? 100.1 : 100)))!;
    // |r| ≈ 0,001 por minuto ⇒ σ ≈ 0,001/√60
    expect(alt.sigma).toBeCloseTo(0.001 / Math.sqrt(60), 4);
  });

  it('predicción desde series sólo usa velas cerradas antes del instante', () => {
    const closed = Array.from({ length: 40 }, (_, i) => ({ t: 1000 + i * 60, price: 100 + (i % 2) * 0.05, resolution_seconds: 60 }));
    // Vela que empieza en 1000+39·60=3340 sólo está disponible en 3400.
    const r = predictFromSeries({ price_to_beat: 100, closed, now_sec: 3399, end_sec: 3600 });
    expect('error' in r).toBe(false);
    if (!('error' in r)) expect(r.price_time).toBe(3340);
    const r2 = predictFromSeries({ price_to_beat: 100, closed: closed.slice(0, 5), now_sec: 3399, end_sec: 3600 });
    expect('error' in r2 && r2.error).toMatch(/insuficiente/);
  });
});

describe('recomendación', () => {
  it('caso a mano: P(Up)=0,62, ask Up 0,55, comisión 0,07 ⇒ VE = 0,62 − 0,55 − 0,017325 = 0,052675 ⇒ SUBE', () => {
    const r = recommend({ p_up: 0.62, p_down: 0.38 }, { ask: 0.55 }, { ask: 0.47 }, 0.07, 0.03);
    expect(r.up!.fee_per_share).toBeCloseTo(0.017325, 9);
    expect(r.up!.ev_per_share).toBeCloseTo(0.052675, 9);
    expect(r.down!.ev_per_share).toBeLessThan(0);
    expect(r.action).toBe('up');
  });

  it('sin ventaja suficiente ⇒ NO OPERAR aunque el modelo diga "sube"', () => {
    const r = recommend({ p_up: 0.62, p_down: 0.38 }, { ask: 0.6 }, { ask: 0.42 }, 0.07, 0.03);
    expect(r.action).toBe('none');
    expect(r.reason).toMatch(/menor que el mínimo/);
  });

  it('BAJA cuando el lado Down tiene ventaja', () => {
    const r = recommend({ p_up: 0.3, p_down: 0.7 }, { ask: 0.35 }, { ask: 0.6 }, 0.07, 0.03);
    expect(r.action).toBe('down');
  });

  it('sin precios ejecutables ⇒ NO OPERAR', () => {
    expect(recommend({ p_up: 0.9, p_down: 0.1 }, {}, {}, 0.07, 0.03).action).toBe('none');
  });
});
