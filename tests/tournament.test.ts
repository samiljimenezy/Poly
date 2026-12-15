import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import { kelly, PILOTS } from '../src/services/tournament';
import { Db } from '../src/storage/db';

const T0 = 1797163200;

describe('torneo de pilotos', () => {
  it('Kelly: nada sin ventaja; más cuanto mayor la ventaja', () => {
    expect(kelly(0.5, 0.52)).toBe(0);
    expect(kelly(0.6, 0.5)).toBeCloseTo(0.2, 6);
    expect(kelly(0.8, 0.5)).toBeGreaterThan(kelly(0.6, 0.5));
    expect(PILOTS.map((p) => p.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('cada piloto compra como mucho una vez por ventana con su propio saldo y se liquida con el resultado oficial', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-tn-'));
    const clk = { t: T0 + 25 };
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 'test', labDir: dir, now: () => new Date(clk.t * 1000) });
    core.forward.setConfig({ ...core.forward.config(), enabled: false, pairs: [] });
    expect(schemas['tournament.setConfig'].safeParse({ enabled: true, x: 1 }).success).toBe(false);
    for (const t of [25, 60, 125, 200, 240, 245, 250, 285]) { clk.t = T0 + t; await core.tick(); }
    let st = core.tournament.status();
    expect(st.data_mode).toBe('simulado');
    const a = st.pilots.find((p) => p.id === 'A')!;
    expect(a.trades).toBe(1); // a 180 s del cierre compra siempre
    expect(Number(a.balance)).toBeLessThan(10);
    expect(Number(a.open_stake)).toBeGreaterThanOrEqual(1);
    for (const p of st.pilots) expect(p.trades).toBeLessThanOrEqual(1);
    expect(st.recent.every((r) => r.slug === `btc-updown-5m-${T0}`)).toBe(true);
    // Tras el cierre: resultado oficial.
    clk.t = T0 + 300 + 60;
    await core.tick();
    st = core.tournament.status();
    const a2 = st.pilots.find((p) => p.id === 'A')!;
    expect(a2.resolved).toBe(1);
    const tr = st.recent.find((r) => r.pilot === 'A')!;
    expect(['ganada', 'perdida']).toContain(tr.status);
    expect(new Decimal(tr.pnl!).toFixed(6)).toBe(new Decimal(tr.payout!).minus(tr.cost).toFixed(6));
    expect(new Decimal(a2.balance).toFixed(2)).toBe(new Decimal(10).plus(tr.pnl!).toFixed(2));
    expect(a2.light).toBe('gris'); // pocos datos
    expect(a2.curve.length).toBe(2);
    // La cuenta ficticia principal no se toca.
    expect(core.paper.positions({ limit: 50 })).toHaveLength(0);
    // Pausado: no compra.
    core.tournament.setConfig({ enabled: false });
    clk.t = T0 + 600 + 130;
    await core.tick();
    expect(core.tournament.status().pilots.find((p) => p.id === 'A')!.trades).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
