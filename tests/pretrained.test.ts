import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExternalModelClient, probAbove, QUANTILE_LEVELS, type JsonFetch } from '../src/connectors/externalModel';
import { FixtureProvider } from '../src/connectors/fixtures';
import { createCore } from '../src/services/core';
import { stepsFor } from '../src/services/pretrained';
import { LabStore } from '../src/storage/labStore';
import { Db } from '../src/storage/db';
import { mulberry32 } from '../src/shared/rng';

const nodeFetch: JsonFetch = async (url, init) => {
  const r = await fetch(url, { method: init?.method ?? 'GET', body: init?.body, headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

describe('modelos preentrenados', () => {
  it('convierte cuantiles en P(final ≥ precio a superar)', () => {
    const q = [90, 95, 98, 99, 99.5, 100, 100.5, 101, 102, 105, 110];
    expect(probAbove(q, QUANTILE_LEVELS, 100)).toBeCloseTo(0.5, 5);
    expect(probAbove(q, QUANTILE_LEVELS, 101)).toBeCloseTo(0.3, 5);
    expect(probAbove(q, QUANTILE_LEVELS, 200)).toBeLessThan(0.05);
    expect(probAbove(q, QUANTILE_LEVELS, 1)).toBeGreaterThan(0.95);
    expect(stepsFor(300)).toBe(27);
    expect(stepsFor(30)).toBe(1);
  });

  it('el complemento de Python (modo de prueba) responde al protocolo que usa POLY, sólo en 127.0.0.1', async () => {
    const port = 18000 + Math.floor(Math.random() * 1000);
    const proc = spawn('python3', ['tools/poly-modelos/poly_modelos.py', '--falso'], { env: { ...process.env, POLY_MODELOS_PUERTO: String(port) } });
    try {
      const c = new ExternalModelClient(nodeFetch, `http://127.0.0.1:${port}`);
      let h = null;
      for (let i = 0; i < 50 && !h; i++) { try { h = await c.health(); } catch { await new Promise((r) => setTimeout(r, 100)); } }
      expect(h!.falso).toBe(true);
      const s1 = Array.from({ length: 120 }, (_, i) => 100 * Math.exp(0.0005 * Math.sin(i)));
      const r = await c.forecast([s1, s1.map((v) => v * 2)], 5);
      expect(r.cuantiles).toHaveLength(2);
      expect(r.cuantiles[0]).toHaveLength(QUANTILE_LEVELS.length);
      expect(r.cuantiles[1]![5]).toBeCloseTo(2 * r.cuantiles[0]![5]!, 3);
      await expect(c.forecast([[1, 2, 3]], 5)).rejects.toThrow(/al menos 16/);
    } finally {
      proc.kill();
    }
  }, 30_000);

  it('prueba con la historia y decide con datos en vivo si entra o queda apagado', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-pre-'));
    const db = await Db.open({ filePath: null });
    // Complemento falso en memoria: cuantiles alrededor del último precio.
    const fake: JsonFetch = async (url, init) => {
      if (url.endsWith('/salud')) return { status: 200, json: { ok: true, modelo: 'falso', falso: true } };
      const b = JSON.parse(init!.body!) as { series: number[][]; niveles: number[] };
      return { status: 200, json: { niveles: b.niveles, cuantiles: b.series.map((s) => b.niveles.map((q) => s[s.length - 1]! * (1 + (q - 0.5) * 0.002))), modelo: 'falso' } };
    };
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test', labDir: dir, externalModel: new ExternalModelClient(fake, 'http://127.0.0.1:1') });
    core.lab.start({ assets: ['btc'], days: 14, futures: false });
    await core.lab.idle();
    const st0 = await core.pretrained.status();
    expect(st0.state).toBe('conectado');
    expect(st0.verdict.state).toBe('sin-datos');
    const lt = await core.pretrained.labTest({ assets: ['btc'], sample: 200 });
    expect(lt.n).toBe(200);
    expect(lt.base.brier).toBeGreaterThan(0);
    // Filas en vivo: el preentrenado aporta información que POLY no tiene ⇒ entra.
    const store = new LabStore(dir);
    const r = mulberry32(9);
    const rows = Array.from({ length: 600 }, (_, i) => {
      const a = r() - 0.5;
      const b = r() - 0.5;
      const y = r() < 1 / (1 + Math.exp(-6 * (a + b))) ? 1 : 0;
      return { asset: 'btc', slug: `s${i}`, start: 1797000000 + i * 300, left: 60, t: 0, p_base: 0.5, x: [], extra: {}, market_p_up: 0.5, p_model: 1 / (1 + Math.exp(-6 * a)), p_pretrained: 1 / (1 + Math.exp(-6 * b)), y, official: true, move_bps: 1 };
    });
    store.appendLive(true, 'btc', '2026-12-01', rows);
    const v = core.pretrained.evaluate();
    expect(v.state).toBe('entra');
    expect(core.pretrained.combine(0.6, 0.9)).toBeGreaterThan(0.6);
    // Sin información propia ⇒ apagado.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-pre2-'));
    const core2 = createCore({ db: await Db.open({ filePath: null }), provider: new FixtureProvider(), appVersion: 'test', labDir: dir2, externalModel: new ExternalModelClient(fake, 'http://127.0.0.1:1') });
    new LabStore(dir2).appendLive(true, 'btc', '2026-12-01', rows.map((x) => ({ ...x, p_pretrained: 0.3 + 0.4 * r() })));
    expect(core2.pretrained.evaluate().state).toBe('apagado');
    expect(core2.pretrained.combine(0.6, 0.9)).toBe(0.6);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }, 120_000);
});
