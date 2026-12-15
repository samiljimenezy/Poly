import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { createCore } from '../src/services/core';
import { LabStore } from '../src/storage/labStore';
import { Db } from '../src/storage/db';

describe('veredicto (condiciones de la 1.0.0)', () => {
  it('sin datos: pendiente, con la lista de condiciones y sin recomendación que aplicar', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-ver-'));
    const core = createCore({ db: await Db.open({ filePath: null }), provider: new FixtureProvider(), appVersion: 'test', labDir: dir });
    const r = core.verdict.report();
    expect(r.state).toBe('pendiente');
    expect(r.criteria).toHaveLength(7);
    expect(r.criteria.find((c) => c.key === 'pruebas')!.ok).toBe(true);
    expect(r.criteria.find((c) => c.key === 'ventanas')!.ok).toBe(false);
    expect(r.recommendation.action).toBe('esperar');
    expect(core.verdict.apply().done).toMatch(/faltan datos/);
    expect(core.verdict.markdown()).toMatch(/Condiciones de la 1\.0\.0/);
    expect(core.verdict.markdown()).toMatch(/no usa dinero real/);
  });

  it('cuenta ventanas en vivo y días sin errores graves', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-ver2-'));
    const now = Math.floor(Date.now() / 1000);
    const core = createCore({ db: await Db.open({ filePath: null }), provider: new FixtureProvider(() => now), appVersion: 'test', labDir: dir });
    const store = new LabStore(dir);
    for (let d = 1; d <= 3; d++) {
      const day = new Date((now - d * 86400) * 1000).toISOString().slice(0, 10);
      const t0 = Date.parse(`${day}T00:00:00Z`) / 1000;
      store.appendLive(true, 'btc', day, Array.from({ length: 10 }, (_, i) => ({ asset: 'btc', slug: `x${d}${i}`, start: t0 + i * 300, left: 60, t: 0, p_base: 0.5, x: [], extra: {}, market_p_up: 0.5, p_model: 0.6, y: 1, official: true, move_bps: 1 })));
    }
    core.ctx.log('error', 'fallo de prueba');
    const r = core.verdict.report();
    expect(r.criteria.find((c) => c.key === 'ventanas')!.detail).toMatch(/^30 de 2000/);
    expect(r.criteria.find((c) => c.key === 'estable')!.detail).toMatch(/^3 de los últimos 14/);
    const today = new Date(now * 1000).toISOString().slice(0, 10);
    void today;
    expect(r.error_days).toHaveLength(14);
  });
});
