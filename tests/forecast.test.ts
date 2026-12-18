import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalCdf } from '../src/analytics/updownModel';
import { FixtureProvider } from '../src/connectors/fixtures';
import { createCore } from '../src/services/core';
import { normalInv } from '../src/services/forecast';
import { LabStore } from '../src/storage/labStore';
import { Db } from '../src/storage/db';
import { mulberry32 } from '../src/shared/rng';

describe('pronóstico 5 min', () => {
  it('la inversa de la normal es la inversa de verdad', () => {
    for (const p of [0.001, 0.02, 0.3, 0.5, 0.77, 0.999]) expect(normalCdf(normalInv(p))).toBeCloseTo(p, 5);
  });

  it('con modelo del Laboratorio: predice con razones, se compara con el mercado y explica el precio esperado', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-fc-'));
    const db = await Db.open({ filePath: null });
    const clk = { t: Math.floor(Date.now() / 1000 / 300) * 300 + 150 };
    const core = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 'test', labDir: dir, now: () => new Date(clk.t * 1000) });
    core.forward.setConfig({ ...core.forward.config(), enabled: false, pairs: [] });
    const none = await core.forecast.now('btc');
    expect(none.ok).toBe(false); // aún sin la hora de precios del recolector
    core.lab.start({ assets: ['btc'], days: 14, futures: false, pm_days: 0 });
    await core.lab.idle();
    await core.recorder.tick();
    const f = await core.forecast.now('btc');
    expect(f.ok).toBe(true);
    expect(f.data_mode).toBe('simulado');
    expect(f.model).not.toBeNull();
    expect(f.p_poly).toBeGreaterThan(0);
    expect(f.p_poly).toBeLessThan(1);
    expect(f.reasons.length).toBeGreaterThan(0);
    expect(f.seconds_left).toBe(151);
    expect(f.expected_price).toBeGreaterThan(0);
    if (f.p_market !== null) {
      expect(f.weight_poly).toBe(0.5); // por defecto hasta tener datos
      expect(f.weight_source).toBe('por defecto');
      expect(f.p_final).toBeGreaterThan(Math.min(f.p_poly, f.p_market) - 1e-9);
      expect(f.p_final).toBeLessThan(Math.max(f.p_poly, f.p_market) + 1e-9);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it('el peso de la mezcla sale de los datos y el marcador sólo da veredicto con 1000 casos', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-fc2-'));
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test', labDir: dir });
    const store = new LabStore(dir);
    const r = mulberry32(3);
    const mk = (n: number, day: string, polyGood: boolean) => Array.from({ length: n }, (_, i) => {
      const truth = r();
      const y = r() < truth ? 1 : 0;
      const good = Math.min(0.97, Math.max(0.03, truth));
      const noisy = Math.min(0.97, Math.max(0.03, 0.5 + (r() - 0.5) * 0.3));
      return { asset: 'btc', slug: `s${i}`, start: Date.parse(`${day}T00:00:00Z`) / 1000 + i * 300, left: 60, t: 0, p_base: 0.5, x: [], extra: {}, market_p_up: polyGood ? noisy : good, p_model: polyGood ? good : noisy, y, official: true, move_bps: 1 };
    });
    store.appendLive(true, 'btc', '2026-11-01', mk(300, '2026-11-01', false));
    let s = core.forecast.score();
    expect(s.verdict).toBe('gris');
    expect(s.n).toBe(300);
    const b = core.forecast.fitBlend()!;
    expect(b.rows).toBe(300);
    expect(b.w).toBeLessThan(0.4); // el mercado era el informado: POLY pesa poco
    expect(core.forecast.score().blend.source).toBe('datos');
    store.appendLive(true, 'btc', '2026-11-02', mk(1200, '2026-11-02', true));
    s = core.forecast.score();
    expect(s.n).toBe(1500);
    expect(s.by_checkpoint.find((c) => c.seconds_left === 60)!.n).toBe(1500);
    expect(['verde', 'gris', 'rojo']).toContain(s.verdict);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
