import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { simPrice } from '../src/connectors/fixtures-updown';
import { createCore } from '../src/services/core';
import { Db } from '../src/storage/db';
import type { PredictionRow } from '../src/services/forward';

const T0 = 1797163200; // múltiplo de 900

async function setup() {
  let clock = T0 + 100;
  const db = await Db.open({ filePath: null });
  const core = createCore({ db, provider: new FixtureProvider(() => clock), appVersion: 'test', now: () => new Date(clock * 1000) });
  return { core, set: (t: number) => (clock = t) };
}

describe('predicciones automáticas (forward test, SIMULADO)', () => {
  it('predice una sola vez por ventana, en la ventana de decisión y nunca tras el cierre', async () => {
    const { core, set } = await setup();
    expect((await core.forward.tick()).recorded).toBe(0); // T0+100: aún no toca
    set(T0 + 250); // 5m (fin T0+300, decisión a 60 s ⇒ T0+240)
    expect((await core.forward.tick()).recorded).toBe(1);
    expect((await core.forward.tick()).recorded).toBe(0); // idempotente
    set(T0 + 296); // a menos de 5 s del cierre no se registra nada nuevo
    expect((await core.forward.tick()).recorded).toBe(0);
    set(T0 + 790); // 15m (fin T0+900, decisión a 120 s ⇒ T0+780)
    expect((await core.forward.tick()).recorded).toBe(1);
    const rows = core.forward.list() as PredictionRow[];
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      const decided = Date.parse(r.decided_at_utc);
      expect(decided).toBeLessThan(Date.parse(r.window_end_utc) - 5000);
      expect(Date.parse((r as unknown as { price_time_utc: string }).price_time_utc)).toBeLessThanOrEqual(decided);
      expect(r.p_up).toBeGreaterThan(0);
      expect(r.p_up).toBeLessThan(1);
      expect(r.status).toBe(r.interval === '15m' ? 'pendiente' : 'resuelta'); // la de 5 m ya cerró y se calificó sola
      expect(r.source).toBe('fixture-simulado');
    }
  });

  it('califica al resolverse: ganador correcto y P&L de la recomendación', async () => {
    const { core, set } = await setup();
    set(T0 + 250);
    await core.forward.tick();
    set(T0 + 340); // fin T0+300 + 30 s
    const r = await core.forward.tick();
    expect(r.resolved).toBe(1);
    const row = (core.forward.list() as PredictionRow[]).find((x) => x.interval === '5m')!;
    expect(row.status).toBe('resuelta');
    expect(row.winner).toBe(simPrice('btc', T0 + 300) >= simPrice('btc', T0) ? 'Up' : 'Down');
    if (row.action !== 'none') {
      const won = (row.action === 'up') === (row.winner === 'Up');
      expect(Number(row.pnl)).toBeCloseTo(won ? Number(row.shares) - Number(row.cost) : -Number(row.cost), 6);
    } else {
      expect(row.pnl).toBeNull();
    }
  });

  it('marcador tras 4 h simuladas: modelo comparable al mercado (simulador eficiente), sin mezclar fuentes', async () => {
    const { core, set } = await setup();
    for (let t = T0; t <= T0 + 4 * 3600; t += 15) {
      set(t);
      await core.forward.tick();
    }
    const s = core.forward.stats();
    expect(s.n).toBeGreaterThan(50); // 48 ventanas de 5 m + 16 de 15 m
    expect(s.source).toBe('fixture-simulado');
    expect(s.brier_model).not.toBeNull();
    expect(s.brier_market).not.toBeNull();
    // En un mercado eficiente simulado, el modelo no debería "aplastar" al mercado.
    expect(Math.abs(s.brier_model! - s.brier_market!)).toBeLessThan(0.05);
    expect(s.direction_accuracy).toBeGreaterThan(0.5);
    const p15 = core.forward.stats('btc:15m');
    expect(p15.n).toBeGreaterThan(10);
    expect(p15.n).toBeLessThan(s.n);
  }, 60000);

  it('configuración: desactivar detiene los registros', async () => {
    const { core, set } = await setup();
    core.forward.setConfig({ ...core.forward.config(), enabled: false });
    set(T0 + 250);
    expect((await core.forward.tick()).recorded).toBe(0);
  });
});
