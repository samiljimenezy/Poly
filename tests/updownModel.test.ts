import { describe, expect, it } from 'vitest';
import { averageSeconds, effectiveSeconds, ewmaVolPerSqrtSec, normalCdf, predictFromSeries, predictUp, recommend } from '../src/analytics/updownModel';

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
    const r = predictFromSeries({ price_to_beat: 100, closed, now_sec: 3399, end_sec: 3600, twap_seconds: 0 });
    expect('error' in r).toBe(false);
    if (!('error' in r)) expect(r.price_time).toBe(3340);
    const r2 = predictFromSeries({ price_to_beat: 100, closed: closed.slice(0, 5), now_sec: 3399, end_sec: 3600, twap_seconds: 0 });
    expect('error' in r2 && r2.error).toMatch(/insuficiente/);
  });
});

describe('promedios de la referencia (modelo 1.1.0)', () => {
  const closed = Array.from({ length: 60 }, (_, i) => ({ t: i * 60, price: 100 + (i % 2) * 0.02, resolution_seconds: 60 }));
  const secs = (from: number, n: number, price: number) => Array.from({ length: n }, (_, i) => ({ t: from + i, price }));
  const base = { closed, twap_seconds: 60, end_sec: 3900 };
  const ok = (r: ReturnType<typeof predictFromSeries>) => { if ('error' in r) throw new Error(r.error); return r; };

  it('la diferencia de base Binance/Chainlink no sesga: precio sin moverse ⇒ 50 %', () => {
    // Chainlink fija 99,94 y Binance cotiza 6 pb por encima, pero no se ha movido desde el inicio.
    const r = ok(predictFromSeries({ ...base, price_to_beat: 99.94, opening_average: 100, now_sec: 3700, now_price: 100 }));
    expect(r.output.p_up).toBeCloseTo(0.5, 6);
  });

  it('sin promedio de inicio ⇒ error, no una predicción sesgada', () => {
    expect(predictFromSeries({ ...base, price_to_beat: 100, now_sec: 3700, now_price: 100 })).toHaveProperty('error');
  });

  it('último minuto a mano: 45 s a 99,9 y precio actual 100,1 ⇒ cierre esperado 99,95 ⇒ BAJA', () => {
    const r = ok(predictFromSeries({ ...base, price_to_beat: 100, opening_average: 100, now_sec: 3885, now_price: 100.1, final_seconds: secs(3840, 45, 99.9) }));
    expect(r.output.expected_final).toBeCloseTo((99.9 * 45 + 100.1 * 15) / 60, 9);
    expect(r.output.direction).toBe('down');
  });

  it('último minuto sin precios por segundo ⇒ error; los futuros se ignoran', () => {
    const a = { ...base, price_to_beat: 100, opening_average: 100, now_sec: 3870, now_price: 100 };
    expect(predictFromSeries(a)).toHaveProperty('error');
    const x = ok(predictFromSeries({ ...a, final_seconds: secs(3840, 30, 100.01) }));
    const y = ok(predictFromSeries({ ...a, final_seconds: [...secs(3840, 30, 100.01), ...secs(3870, 30, 50)] }));
    expect(y.output).toEqual(x.output);
  });

  it('averageSeconds exige cobertura suficiente', () => {
    expect(averageSeconds(secs(0, 60, 5), 0, 60)).toBe(5);
    expect(averageSeconds(secs(0, 50, 5), 0, 60)).toBe(5);
    expect(averageSeconds(secs(0, 40, 5), 0, 60)).toBeNull();
    expect(averageSeconds([], 0, 60)).toBeNull();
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
