import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyIsotonic, fitIsotonic, fitLogistic, predictLogistic, score, simulateTrades } from '../src/analytics/lab';
import { ALL_FEATURES, computeFeatures, windowOutcome, type Series } from '../src/analytics/features';
import { BinanceHistorySource, histUrl, parseKlineCsv, SimulatedHistorySource, toSec } from '../src/connectors/binanceHistory';
import { readZip, writeZip } from '../src/connectors/zip';
import { FixtureProvider } from '../src/connectors/fixtures';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import { verdictOf } from '../src/services/lab';
import { Db } from '../src/storage/db';
import { mulberry32 } from '../src/shared/rng';

const DAY = '2026-11-02';
const T0 = Date.parse(`${DAY}T00:00:00Z`) / 1000;

describe('zip y CSV de data.binance.vision', () => {
  it('lee un zip con deflate y rechaza uno dañado', () => {
    const z = writeZip('a.csv', Buffer.from('hola,mundo\n'.repeat(100)));
    const e = readZip(z);
    expect(e[0]!.name).toBe('a.csv');
    expect(e[0]!.data.toString()).toContain('hola,mundo');
    expect(() => readZip(Buffer.from('no es un zip, sólo texto suficientemente largo para buscar'))).toThrow(/directorio central/);
  });

  it('acepta horas en microsegundos (contado desde 2025) y milisegundos, salta la cabecera y rellena huecos', () => {
    expect(toSec(T0 * 1e6)).toBe(T0);
    expect(toSec(T0 * 1000)).toBe(T0);
    const us = `${T0 * 1e6},1,1,1,100,2,0,0,3,1.5,0,0\n${(T0 + 5) * 1e6},1,1,1,101,1,0,0,1,0.2,0,0`;
    const d = parseKlineCsv(us, { asset: 'btc', market: 'spot', day: DAY, bytes: 1, sha256: 'x' });
    expect(d.close[0]).toBe(100);
    expect(d.close[4]).toBe(100); // relleno hacia delante
    expect(d.close[5]).toBe(101);
    expect(d.vol[4]).toBe(0);
    expect(d.buy[0]).toBe(1.5);
    expect(d.present).toBe(2);
    const ms = `open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore\n${T0 * 1000},1,1,1,50,2,0,0,3,1,0,0`;
    const f = parseKlineCsv(ms, { asset: 'btc', market: 'futures', day: DAY, bytes: 1, sha256: 'x' });
    expect(f.step).toBe(60);
    expect(f.close.length).toBe(1440);
    expect(f.close[1439]).toBe(50);
  });

  it('usa las rutas públicas diarias y verifica la suma; 404 = día no publicado', async () => {
    expect(histUrl('btc', 'spot', DAY)).toBe(`https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1s/BTCUSDT-1s-${DAY}.zip`);
    expect(histUrl('eth', 'futures', DAY)).toBe(`https://data.binance.vision/data/futures/um/daily/klines/ETHUSDT/1m/ETHUSDT-1m-${DAY}.zip`);
    const zip = writeZip(`BTCUSDT-1s-${DAY}.csv`, Buffer.from(`${T0 * 1e6},1,1,1,100,2,0,0,3,1.5,0,0`));
    const good = crypto.createHash('sha256').update(zip).digest('hex');
    let sum = good;
    const asked: string[] = [];
    const src = new BinanceHistorySource(async (url) => {
      asked.push(url);
      if (url.includes('2026-11-03')) return { status: 404, body: Buffer.alloc(0) };
      if (url.endsWith('.CHECKSUM')) return { status: 200, body: Buffer.from(`${sum}  BTCUSDT-1s-${DAY}.zip\n`) };
      return { status: 200, body: zip };
    }, { retries: 0 });
    const d = await src.fetchDay('btc', 'spot', DAY);
    expect(d!.sha256).toBe(good);
    expect(d!.simulated).toBe(false);
    expect(await src.fetchDay('btc', 'spot', '2026-11-03')).toBeNull();
    sum = 'f'.repeat(64);
    await expect(src.fetchDay('btc', 'spot', DAY)).rejects.toThrow(/suma de verificación/);
    expect(asked.every((u) => u.startsWith('https://data.binance.vision/'))).toBe(true);
  });
});

function synthSeries(n: number, seed = 1): Series {
  const r = mulberry32(seed);
  const close = new Float64Array(n);
  const vol = new Float64Array(n);
  const buy = new Float64Array(n);
  let p = 100;
  for (let i = 0; i < n; i++) { p *= Math.exp(0.0002 * (r() - 0.5)); close[i] = p; vol[i] = 1 + r(); buy[i] = vol[i]! * r(); }
  return { t0: T0, step: 1, close, vol, buy };
}

describe('señales sin mirar el futuro', () => {
  it('cambiar cualquier dato posterior al instante de decisión no cambia ninguna señal', () => {
    const s = synthSeries(3 * 3600);
    const start = T0 + 2 * 3600;
    for (const left of [300, 120, 30]) {
      const t = start + 300 - left;
      const a = computeFeatures({ spot: s }, start, t)!;
      const fut = { ...s, close: s.close.slice(), vol: s.vol.slice(), buy: s.buy.slice() };
      for (let i = t - T0; i < fut.close.length; i++) { fut.close[i] = 1; fut.vol[i] = 999; fut.buy[i] = 999; }
      const b = computeFeatures({ spot: fut }, start, t)!;
      expect(b.x).toEqual(a.x);
      expect(b.p_base).toBe(a.p_base);
    }
    expect(computeFeatures({ spot: s }, start, start)!.x.length).toBe(ALL_FEATURES.length);
  });

  it('el resultado usa los promedios de 60 s de apertura y cierre', () => {
    const s = synthSeries(3600);
    const start = T0 + 1800;
    const o = windowOutcome(s, start)!;
    const avg = (a: number, b: number) => { let x = 0; for (let i = a; i < b; i++) x += s.close[i - T0]!; return x / (b - a); };
    expect(o.up).toBe(avg(start + 240, start + 300) >= avg(start - 60, start));
  });
});

describe('modelo que aprende y métricas', () => {
  it('la regresión logística recupera un efecto conocido y no lo inventa donde no hay', () => {
    const r = mulberry32(7);
    const X: number[][] = [];
    const y: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const a = r() * 2 - 1;
      const b = r() * 2 - 1;
      X.push([a, b]);
      y.push(r() < 1 / (1 + Math.exp(-(2 * a))) ? 1 : 0);
    }
    const m = fitLogistic(X, y, ['a', 'b'], 1);
    expect(m.beta[1]).toBeGreaterThan(0.8); // a importa (estandarizado ≈ 2·0,58)
    expect(Math.abs(m.beta[2]!)).toBeLessThan(0.15); // b no
    expect(predictLogistic(m, [1, 0])).toBeGreaterThan(predictLogistic(m, [-1, 0]));
    const s = score([0.9, 0.1, 0.6], [1, 0, 0]);
    expect(s.accuracy).toBeCloseTo(2 / 3);
    expect(s.brier).toBeCloseTo((0.01 + 0.01 + 0.36) / 3);
  });

  it('la calibración isotónica es monótona y la simulación cobra la comisión', () => {
    const c = fitIsotonic([0.1, 0.2, 0.3, 0.4], [0, 1, 0, 1]);
    for (let i = 1; i < c.y.length; i++) expect(c.y[i]).toBeGreaterThanOrEqual(c.y[i - 1]!);
    expect(applyIsotonic(c, 0.35)).toBeGreaterThanOrEqual(applyIsotonic(c, 0.15));
    // Probabilidad igual al precio ⇒ ventaja negativa (comisión) ⇒ no compra.
    expect(simulateTrades([0.5, 0.6], [0.5, 0.6], [1, 0], 0.07, 0.0, 'x').trades).toBe(0);
    const t = simulateTrades([0.8], [0.5], [1], 0.07, 0.03, 'x');
    expect(t.trades).toBe(1);
    expect(t.roi).toBeCloseTo((1 - 0.5175) / 0.5175, 3);
  });

  it('el veredicto se mide contra el precio REAL de Polymarket', () => {
    const sc = (acc: number) => ({ n: 1000, accuracy: acc, accuracy_ci: 0, brier: 0.2, logloss: 0.6, buckets: [] });
    const sim = (roi: number, ci: number) => ({ trades: 200, wins: 100, roi, roi_ci: ci, pnl: 0, price_note: '' });
    const mk = (stackZ: number | null, s: ReturnType<typeof sim> | null, market = true, vsZ = 0) => ({ seconds_left: 60, test_rows: 1000, dropped_rows: 0, up_share: 0.5, base: sc(0.5), model: sc(0.55), momentum_accuracy: 0.5, gain: 0.001, gain_z: 3, sim_model: sim(0, 1), market: market ? sc(0.6) : null, vs_market_z: vsZ, stack_vs_market_z: stackZ, stack_holdout: 400, sim_stack: s, features: [], top_features: [] });
    expect(verdictOf([mk(3, sim(0.05, 0.02)), mk(2.5, null)]).verdict).toBe('verde');
    expect(verdictOf([mk(0.2, sim(-0.05, 0.02), true, -3), mk(-1, sim(-0.06, 0.02), true, -3)]).verdict).toBe('rojo');
    expect(verdictOf([mk(1.5, sim(0.01, 0.05))]).verdict).toBe('gris');
    // Sin precios reales: nunca verde, aunque mejore al modelo base.
    const v = verdictOf([mk(null, null, false), mk(null, null, false)]);
    expect(v.verdict).toBe('gris');
    expect(v.text).toMatch(/Sin precios reales de Polymarket/);
  });
});

describe('Laboratorio completo con historia simulada', () => {
  it('descarga, procesa, prueba hacia delante, guarda el modelo y se reanuda sin volver a procesar', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-lab-'));
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test', labDir: dir });
    expect(schemas['lab.start'].safeParse({ assets: ['btc'], days: 13, futures: false }).success).toBe(false);
    expect(schemas['lab.start'].safeParse({ assets: ['doge'], days: 20, futures: false }).success).toBe(false);
    const st = core.lab.start({ assets: ['btc', 'eth'], days: 14, futures: true, pm_days: 0 });
    expect(st.data_mode).toBe('simulado');
    await core.lab.idle();
    const done = core.lab.status();
    expect(done.job.state).toBe('listo');
    expect(done.stored.find((s) => s.asset === 'btc')!.days).toBe(14);
    const run = done.last_run!;
    expect(run.data_mode).toBe('simulado');
    expect(run.notes[0]).toMatch(/SIMULADOS/);
    expect(run.checkpoints.map((c) => c.seconds_left)).toEqual([300, 240, 180, 120, 60, 30]);
    const c300 = run.checkpoints[0]!;
    expect(c300.test_rows).toBeGreaterThan(1000);
    expect(c300.features).toContain('peer_ret_60');
    expect(c300.features).toContain('basis_bps');
    expect(['verde', 'rojo', 'gris']).toContain(run.verdict);
    // Al abrir la ventana el modelo base no sabe nada (≈50 %); el que aprende usa el flujo simulado.
    expect(c300.model.accuracy).toBeGreaterThan(c300.base.accuracy);
    expect(core.lab.activeModel()!.params.checkpoints['60']).toBeTruthy();
    expect(core.lab.exportCsv(run.id).split('\n')).toHaveLength(7);
    // Reanudar: no se vuelve a descargar nada.
    core.lab.start({ assets: ['btc', 'eth'], days: 14, futures: true, pm_days: 0 });
    await core.lab.idle();
    expect(core.lab.status().job.bytes_downloaded).toBe(0);
    expect(core.lab.runs().length).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it('baja los precios reales de Polymarket de los días recientes y se compara con el mercado (sin suponer 50 ¢)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-labpm-'));
    const core = createCore({ db: await Db.open({ filePath: null }), provider: new FixtureProvider(), appVersion: 'test', labDir: dir });
    expect(() => core.lab.validate({ assets: ['btc'], days: 14, futures: false, pm_days: 31 })).toThrow(/entre 0 y 30/);
    core.lab.start({ assets: ['btc'], days: 14, futures: false, pm_days: 2 });
    await core.lab.idle();
    const run = core.lab.status().last_run!;
    expect(core.lab.status().job.state).toBe('listo');
    expect(run.market_windows).toBeGreaterThan(200);
    const c = run.checkpoints.find((x) => x.seconds_left === 60)!;
    expect(c.market).not.toBeNull();
    expect(c.vs_market_z).not.toBeNull();
    expect(c.sim_model.price_note).toMatch(/precio real de Polymarket/);
    expect(run.notes.join(' ')).toMatch(/Comparación contra Polymarket/);
    expect(run.notes.join(' ')).not.toMatch(/50 ¢ al abrir\b(?!, y eso no es real)/);
    expect(run.official_match!.n).toBeGreaterThan(0);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 180_000);

  it('el día de hoy no está publicado (como en Binance) y la fuente simulada es determinista', async () => {
    const s = new SimulatedHistorySource();
    const today = new Date().toISOString().slice(0, 10);
    expect(await s.fetchDay('btc', 'spot', today)).toBeNull();
    const a = await s.fetchDay('sol', 'futures', DAY);
    const b = await s.fetchDay('sol', 'futures', DAY);
    expect(a!.close[100]).toBe(b!.close[100]);
    expect(a!.simulated).toBe(true);
  });
});
