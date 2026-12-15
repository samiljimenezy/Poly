import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import { fitToBudget, pilotBudget, PILOT_MAX_SECONDS, PILOT_MIN_SECONDS } from '../src/services/pilot';
import { Db } from '../src/storage/db';

const T0 = 1797163200; // múltiplo de 300 (inicio de ventana)
type Raw = Record<string, unknown>;
type Level = { price: string; size: string };

/** Subyacente, libros y resolución controlados a mano. Up = token que termina en 1. */
class Scripted extends FixtureProvider {
  price: (t: number) => number = () => 100.5; // claramente por encima del price to beat (100) ⇒ P(Up) alta
  upAsks: Level[] = [{ price: '0.60', size: '1000' }];
  downAsks: Level[] = [{ price: '0.45', size: '1000' }];
  upBids: Level[] = [{ price: '0.58', size: '1000' }];
  downBids: Level[] = [{ price: '0.40', size: '1000' }];
  winner: 'Up' | 'Down' | null = 'Up'; // null ⇒ la fuente no publica resolución
  failBooks = 0;
  noEvent = false;
  slugsAsked: string[] = [];
  constructor(private clk: { t: number }) { super(() => clk.t); }
  override async getEventBySlug(slug: string) {
    this.slugsAsked.push(slug);
    if (this.noEvent) return null;
    const e = (await super.getEventBySlug(slug)) as Raw | null;
    if (!e) return null;
    const meta = e.eventMetadata as Raw;
    if (meta.priceToBeat) meta.priceToBeat = 100;
    const m = (e.markets as Raw[])[0]!;
    if (m.closed) {
      if (this.winner) m.outcomePrices = JSON.stringify(this.winner === 'Up' ? ['1', '0'] : ['0', '1']);
      else { m.closed = false; m.outcomePrices = JSON.stringify(['0.5', '0.5']); }
    }
    return e;
  }
  override async getReferenceKlines(_a: never, from: number, to: number) {
    const out = [];
    const ws = Math.floor(this.clk.t / 300) * 300;
    // Antes de la ventana: ruido pequeño alrededor de 100. Dentro: el precio guionizado.
    for (let t = Math.floor(from / 60) * 60; t < to; t += 60) out.push({ t, open: t >= ws ? this.price(t) : 100 + ((t / 60) % 2) * 0.02, close: t >= ws ? this.price(Math.min(t + 60, this.clk.t)) : 100 + ((t / 60 + 1) % 2) * 0.02 });
    return out;
  }
  override async getReferenceSeconds(_a: never, from: number, to: number) {
    const out: { t: number; price: number }[] = [];
    for (let t = from; t < Math.min(to, this.clk.t); t++) out.push({ t, price: t < Math.floor(this.clk.t / 300) * 300 ? 100 : this.price(t) });
    return out;
  }
  override async getBooks(ids: string[]) {
    if (this.failBooks > 0) { this.failBooks--; throw new Error('HTTP 503 del CLOB'); }
    return ids.map((id) => ({ asset_id: id, bids: id.endsWith('1') ? this.upBids : this.downBids, asks: id.endsWith('1') ? this.upAsks : this.downAsks }));
  }
}

async function setup(opts: { file?: string; clk?: { t: number }; provider?: Scripted } = {}) {
  const clk = opts.clk ?? { t: T0 + 10 };
  const provider = opts.provider ?? new Scripted(clk);
  const db = await Db.open({ filePath: opts.file ?? null });
  const core = createCore({ db, provider, appVersion: 'test', now: () => new Date(clk.t * 1000) });
  core.forward.setConfig({ ...core.forward.config(), enabled: false, pairs: [] }); // aislar: sólo el piloto
  core.recorder.setConfig({ enabled: false });
  core.tournament.setConfig({ enabled: false });
  if (!opts.file) core.pilot.setConfig({ decision_seconds: 60, strategy: 'siempre' }); // las pruebas usan 60 s y «comprar siempre» salvo que digan otra cosa
  /** Lleva el reloj a `s` segundos antes del cierre de la ventana `w` (0 = la que empieza en T0) y ejecuta un paso. */
  const at = async (s: number, w = 0) => { clk.t = T0 + 300 * (w + 1) - s; return core.tick(); };
  const rows = () => core.pilot.history({ limit: 500 });
  return { core, db, provider, clk, at, rows };
}

describe('piloto de prueba: configuración', () => {
  it('sólo BTC, ETH o SOL; porcentaje entero 1–100; segundos dentro del rango', async () => {
    const s = await setup();
    const v = schemas['pilot.setConfig'];
    expect(v.safeParse({ asset: 'xrp' }).success).toBe(false);
    expect(v.safeParse({ percent: 0 }).success).toBe(false);
    expect(v.safeParse({ percent: 101 }).success).toBe(false);
    expect(v.safeParse({ percent: 2.5 }).success).toBe(false);
    expect(v.safeParse({ decision_seconds: PILOT_MIN_SECONDS - 1 }).success).toBe(false);
    expect(v.safeParse({ decision_seconds: PILOT_MAX_SECONDS + 1 }).success).toBe(false);
    expect(v.safeParse({ interval: '15m' }).success).toBe(false); // no se puede elegir otra duración
    for (const p of [1, 37, 100]) expect(s.core.pilot.setConfig({ percent: p }).config.percent).toBe(p);
    expect(() => s.core.pilot.setConfig({ percent: 0 })).toThrow(/entre 1 y 100/);
    expect(() => s.core.pilot.setConfig({ decision_seconds: 5 })).toThrow(/entre 15 y 280/);
    expect(() => s.core.pilot.setConfig({ asset: 'xrp' as never })).toThrow(/BTC, ETH o SOL/);
  });

  it('presupuesto = saldo × % (a la baja, al céntimo) y el coste con comisión nunca lo supera', () => {
    expect(pilotBudget('10', 37).toFixed(2)).toBe('3.70');
    expect(pilotBudget('10.07', 33).toFixed(2)).toBe('3.32');
    expect(pilotBudget('10', 100).toFixed(2)).toBe('10.00');
    const asks = [{ price: '0.50', size: '4' }, { price: '0.70', size: '100' }];
    for (const b of ['1', '3.33', '10', '57.91']) {
      const { fill, cost } = fitToBudget(asks, new Decimal(b), new Decimal('0.07'));
      expect(cost.lte(b)).toBe(true);
      expect(cost.gt(new Decimal(b).minus('0.05'))).toBe(true); // usa casi todo el presupuesto
      expect(fill.shares.gt(0)).toBe(true);
    }
  });

  it('un cambio rige desde la primera ventana que aún no llegó a su decisión, y se dice cuál', async () => {
    const s = await setup();
    s.clk.t = T0 + 100; // 200 s antes del cierre
    const a = s.core.pilot.setConfig({ enabled: true, decision_seconds: 60 });
    expect(a.applies_from.start_utc).toBe(new Date(T0 * 1000).toISOString()); // la decisión (a 60 s) aún no llegó
    const b = s.core.pilot.setConfig({ decision_seconds: 250 }); // su momento (50 s tras abrir) ya pasó
    expect(b.applies_from.start_utc).toBe(new Date((T0 + 300) * 1000).toISOString());
    expect(b.applies_from.label).toMatch(/^\d\d:\d\d–\d\d:\d\d UTC$/);
    await s.at(250, 0); // la ventana actual no se decide con la nueva configuración
    expect(s.rows()).toHaveLength(0);
    await s.at(250, 1);
    expect(s.rows()).toHaveLength(1);
  });
});

describe('piloto de prueba: decisiones', () => {
  it('una sola moneda y sólo 5 min: decide en el momento elegido, una vez por ventana', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true, asset: 'eth', percent: 10, decision_seconds: 45 });
    await s.at(80);
    await s.at(50);
    expect(s.rows()).toHaveLength(0); // aún no es la hora
    await s.at(45);
    await s.at(40);
    await s.at(30);
    const r = s.rows();
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({ asset: 'eth', interval: '5m', window_seconds: 300, status: 'abierta', side: 'Up' });
    expect(r[0]!.slug).toBe(`eth-updown-5m-${T0}`);
    expect(r[0]!.scheduled_decision_utc).toBe(new Date((T0 + 255) * 1000).toISOString());
    expect(r[0]!.decided_at_utc).toBe(new Date((T0 + 255) * 1000).toISOString());
    expect(r[0]!.seconds_before_close).toBe(45);
    expect(s.provider.slugsAsked.every((x) => x.startsWith('eth-updown-5m-'))).toBe(true);
    expect(s.core.paper.positions({ limit: 50 })).toHaveLength(1);
  });

  it('si POLY no estaba abierto a la hora (pasada la tolerancia) no decide esa ventana', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true, decision_seconds: 120 });
    await s.at(30); // 90 s tarde
    expect(s.rows()).toHaveLength(0);
    expect(s.core.pilot.status().next!.window_start_sec).toBe(T0 + 300);
  });

  it('intenta comprar aunque el análisis diga NO OPERAR, y lo dice sin contradecirse', async () => {
    const s = await setup();
    s.provider.upAsks = [{ price: '0.97', size: '1000' }]; // ambos lados caros: sin ventaja tras comisión
    s.provider.downAsks = [{ price: '0.97', size: '1000' }];
    s.core.pilot.setConfig({ enabled: true, percent: 50 });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r.analyzer_action).toBe('none');
    expect(r.side).toBe('Up');
    expect(r.status).toBe('abierta');
    expect(r.p_up).toBeGreaterThan(0.7);
    expect(r.side_reason).toMatch(/de que SUBA.*elige SUBE \(Up\)/);
    expect(r.reason).toMatch(/^Compró SUBE \(Up\).*NO OPERAR.*compra igualmente el lado más probable/);
    expect(Number(r.avg_price)).toBeCloseTo(0.97, 6);
  });

  it('elige BAJA cuando el modelo ve más probable que baje', async () => {
    const s = await setup();
    s.provider.price = () => 99.5;
    s.core.pilot.setConfig({ enabled: true });
    await s.at(60);
    expect(s.rows()[0]!).toMatchObject({ side: 'Down', status: 'abierta' });
    expect(s.rows()[0]!.p_up!).toBeLessThan(0.3);
    expect(s.rows()[0]!.side_reason).toMatch(/elige BAJA \(Down\)/);
  });

  it('usa el % del saldo disponible en el momento de comprar, comisión incluida', async () => {
    const s = await setup();
    s.provider.winner = null; // sin liquidar entre ventanas: el saldo sólo cambia por la compra
    s.core.paper.reset('10');
    s.core.pilot.setConfig({ enabled: true, percent: 37 });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r.balance_before).toBe('10.00');
    expect(r.requested_amount).toBe('3.70');
    expect(new Decimal(r.used_amount!).lte('3.70')).toBe(true);
    expect(new Decimal(r.used_amount!).gt('3.60')).toBe(true);
    expect(new Decimal(r.stake_filled!).plus(r.fee!).toFixed(6)).toBe(new Decimal(r.used_amount!).toFixed(6));
    expect(s.core.paper.account().balance).toBe(new Decimal('10').minus(r.used_amount!).toDecimalPlaces(6).toFixed());
    // Siguiente ventana: el 37 % se calcula sobre el saldo de ese momento, no sobre los 10 iniciales.
    await s.at(60, 1);
    const r2 = s.rows()[0]!;
    expect(r2.balance_before).toBe(new Decimal(10).minus(r.used_amount!).toFixed(2));
    expect(r2.requested_amount).toBe(pilotBudget(new Decimal(10).minus(r.used_amount!), 37).toFixed(2));
  });

  it('100 % nunca gasta más que el saldo', async () => {
    const s = await setup();
    s.core.paper.reset('10');
    s.core.pilot.setConfig({ enabled: true, percent: 100 });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(new Decimal(r.used_amount!).lte('10')).toBe(true);
    expect(new Decimal(s.core.paper.account().balance).gte(0)).toBe(true);
  });
});

describe('piloto de prueba: intentos sin compra (con su motivo)', () => {
  it('si el % da menos de 1 USDC pero hay saldo, usa el mínimo de 1 USDC (caso real: 10 % de 9,60)', async () => {
    const s = await setup();
    s.core.paper.reset('9.60');
    s.core.pilot.setConfig({ enabled: true, percent: 10 });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r).toMatchObject({ status: 'abierta', requested_amount: '1.00', fill_mode: 'libro' });
    expect(new Decimal(r.used_amount!).lte('1.00')).toBe(true);
    expect(r.reason).toMatch(/el 10 % de 9,60 USDC eran 0,96 USDC; se usa el mínimo de 1,00 USDC/);
  });

  it('con menos de 1 USDC de saldo no compra y dice por qué', async () => {
    const s = await setup();
    s.core.paper.reset('0.80');
    s.core.pilot.setConfig({ enabled: true, percent: 100 });
    await s.at(60);
    expect(s.rows()[0]!).toMatchObject({ status: 'sin_compra', position_id: null });
    expect(s.rows()[0]!.reason).toMatch(/saldo disponible \(0,80 USDC\) es menor que el mínimo/);
  });

  it('modo «esperar vendedor»: reintenta cada paso y compra en cuanto aparece un vendedor', async () => {
    const s = await setup();
    s.provider.upAsks = [];
    s.core.pilot.setConfig({ enabled: true, no_seller: 'wait' });
    await s.at(60);
    await s.at(55);
    expect(s.rows()).toHaveLength(0); // no se rinde: sigue esperando vendedor
    expect(s.core.pilot.status().pending_retry).toMatchObject({ tries: 2, side: 'Up' });
    expect(s.core.pilot.status().pending_retry!.reason).toMatch(/nadie vendía Up/);
    s.provider.upAsks = [{ price: '0.97', size: '1000' }];
    await s.at(50);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(r.seconds_before_close).toBe(50);
    expect(r.scheduled_decision_utc).toBe(new Date((T0 + 240) * 1000).toISOString());
    expect(r.reason).toMatch(/Compró al intento 3 \(a 50 s del cierre\): antes nadie vendía Up/);
  });

  it('modo «esperar vendedor»: si nadie vende en toda la ventana, lo registra al final con el motivo', async () => {
    const s = await setup();
    s.provider.upAsks = [];
    s.core.pilot.setConfig({ enabled: true, no_seller: 'wait' });
    for (let x = 60; x >= 10; x -= 5) await s.at(x);
    const r = s.rows()[0]!;
    expect(r.status).toBe('sin_compra');
    expect(r.reason).toMatch(/nadie vendía Up.*hasta 10 s antes del cierre.*tampoco se habría podido comprar.*Lo intentó 11 veces/);
  });

  it('10 % de 10 USDC (1,00 USDC exacto) sí compra: el mínimo se aplica al importe decidido, no a lo que queda tras la comisión', async () => {
    const s = await setup();
    s.core.paper.reset('10');
    s.core.pilot.setConfig({ enabled: true, percent: 10 });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(r.requested_amount).toBe('1.00');
    expect(new Decimal(r.used_amount!).lte('1.00')).toBe(true);
    expect(new Decimal(r.used_amount!).gte('0.95')).toBe(true);
  });

  it('liquidez escasa: compra lo que haya y lo dice (aunque sea menos de 1 USDC)', async () => {
    const s = await setup();
    s.provider.upAsks = [{ price: '0.60', size: '3' }]; // 1,80 USDC disponibles
    s.core.pilot.setConfig({ enabled: true, percent: 50 });
    await s.at(60);
    expect(s.rows()[0]!.status).toBe('abierta');
    expect(s.rows()[0]!.reason).toMatch(/Compra parcial/);
    s.provider.upAsks = [{ price: '0.60', size: '1' }]; // 0,60 USDC
    await s.at(60, 1);
    expect(s.rows()[0]!.status).toBe('abierta');
    expect(Number(s.rows()[0]!.shares)).toBeCloseTo(1, 6);
  });

  it('fallo de la API: reintenta dentro de la tolerancia y, si sigue, registra el error', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true, decision_seconds: 60 });
    s.provider.failBooks = 1;
    await s.at(60);
    expect(s.rows()).toHaveLength(0); // primer fallo: reintenta
    expect(s.core.pilot.status().pending_retry!.reason).toMatch(/503/);
    await s.at(55);
    expect(s.rows()[0]!.status).toBe('abierta'); // el reintento funcionó
    s.provider.failBooks = 99;
    for (let x = 60; x >= 10; x -= 5) await s.at(x, 1); // reintenta hasta 10 s antes del cierre
    const r = s.rows()[0]!;
    expect(r.status).toBe('sin_compra');
    expect(r.error).toMatch(/503/);
    expect(r.reason).toMatch(/no se pudieron obtener los datos/);
  });

  it('ventana no publicada en la fuente', async () => {
    const s = await setup();
    s.provider.noEvent = true;
    s.core.pilot.setConfig({ enabled: true });
    for (let x = 60; x >= 10; x -= 5) await s.at(x);
    expect(s.rows()[0]!.status).toBe('sin_compra');
    expect(s.rows()[0]!.error).toMatch(/no publicada/);
  });
});

describe('piloto de prueba: resultados y contabilidad', () => {
  it('liquida sólo con resultado oficial y actualiza registro y cuenta', async () => {
    const s = await setup();
    s.core.paper.reset('10');
    s.core.pilot.setConfig({ enabled: true, percent: 50 });
    await s.at(60);
    const open = s.rows()[0]!;
    let v = await s.core.paper.view();
    expect(v.contributed).toBe('10.00');
    expect(v.committed).toBe(new Decimal(open.used_amount!).toFixed(2));
    expect(v.available).toBe(new Decimal(10).minus(open.used_amount!).toFixed(2));
    // valor estimado = venta a los bids actuales (0,58) con comisión: no es el coste
    expect(v.estimated_value).not.toBeNull();
    expect(new Decimal(v.estimated_value!).lt(open.used_amount!)).toBe(true);
    expect(v.unrealized_pnl).toBe(new Decimal(v.estimated_value!).minus(new Decimal(open.used_amount!).toFixed(2)).toFixed(2));
    expect(v.realized_pnl).toBe('0.00');
    expect(v.includes_estimate).toBe(true);
    // Tras el cierre, sin bids válidos de la ventana cerrada: sin valorar (nunca 0 ni coste)
    s.clk.t = T0 + 301;
    v = await s.core.paper.view();
    expect(v.estimated_value).toBeNull();
    expect(v.unvalued_positions).toBe(1);
    expect(s.core.pilot.history()[0]!.display_state).toBe('esperando_resultado');
    // Resolución oficial: Up gana
    await s.at(-40);
    const done = s.rows()[0]!;
    expect(done).toMatchObject({ status: 'ganada', winner: 'Up', payout: new Decimal(open.shares!).toDecimalPlaces(6).toFixed() });
    expect(done.pnl).toBe(new Decimal(open.shares!).minus(open.used_amount!).toDecimalPlaces(6).toFixed());
    v = await s.core.paper.view();
    expect(v.open_positions).toBe(0);
    expect(v.realized_pnl).toBe(new Decimal(done.pnl!).toFixed(2));
    expect(v.total_pnl).toBe(v.realized_pnl);
    expect(v.available).toBe(new Decimal(10).plus(done.pnl!).toFixed(2));
    expect(v.wins).toBe(1);
  });

  it('pérdida: paga 0 y la pérdida es el coste', async () => {
    const s = await setup();
    s.provider.winner = 'Down';
    s.core.pilot.setConfig({ enabled: true });
    await s.at(60);
    await s.at(-40);
    const r = s.rows()[0]!;
    expect(r).toMatchObject({ status: 'perdida', winner: 'Down', payout: '0' });
    expect(r.pnl).toBe(new Decimal(r.used_amount!).neg().toDecimalPlaces(6).toFixed());
  });

  it('sin resolución publicada: NO devuelve el coste a las 3 h, sigue comprometido y se resuelve cuando la fuente publica', async () => {
    const s = await setup();
    s.core.paper.reset('10');
    s.provider.winner = null;
    s.core.pilot.setConfig({ enabled: true, percent: 50 });
    await s.at(60);
    const bal = s.core.paper.account().balance;
    for (const h of [1, 3.5, 5]) { s.clk.t = T0 + 300 + h * 3600; await s.core.tick(); }
    expect(s.core.paper.account().balance).toBe(bal);
    expect(s.core.paper.positions({ limit: 5 })[0]!.status).toBe('abierta');
    const r = s.core.pilot.history()[0]!;
    expect(r.status).toBe('abierta');
    expect(r.display_state).toBe('sin_resolucion');
    expect(r.check_count).toBeGreaterThan(0);
    expect((await s.core.paper.view()).unvalued_positions).toBe(1);
    s.provider.winner = 'Up';
    s.clk.t += 700;
    await s.core.tick();
    expect(s.core.pilot.history()[0]!.status).toBe('ganada');
  });

  it('corrige posiciones antiguas que ≤0.7.0 cerró «devolviendo el coste» si la fuente ya resolvió', async () => {
    const s = await setup();
    s.core.paper.reset('100');
    s.core.pilot.setConfig({ enabled: true, percent: 10 });
    await s.at(60);
    const p = s.core.paper.positions({ limit: 1 })[0]!;
    // Simula lo que hacía 0.7.0: sin resolución en 3 h ⇒ coste devuelto y estado sin_resolucion
    s.db.run("UPDATE paper_positions SET status = 'sin_resolucion', payout = cost, pnl = '0', closed_at_utc = ? WHERE id = ?", [new Date().toISOString(), p.id]);
    s.db.run('UPDATE paper_accounts SET balance = ?', ['100']);
    let v = await s.core.paper.view();
    expect(v.legacy_assumed).toBe(1);
    s.provider.winner = 'Down';
    s.clk.t = T0 + 300 + 4 * 3600;
    await s.core.tick();
    v = await s.core.paper.view();
    expect(v.legacy_assumed).toBe(0);
    expect(v.available).toBe(new Decimal(100).minus(p.cost).toFixed(2)); // se descuenta la pérdida real
    expect(s.core.paper.positions({ limit: 1 })[0]!.status).toBe('perdida');
  });
});

describe('piloto de prueba: persistencia y exportación', () => {
  it('tras reiniciar POLY: conserva historial y configuración y no repite la compra de la ventana', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-pilot-'));
    const file = path.join(dir, 'poly.sqlite');
    const clk = { t: T0 + 10 };
    const a = await setup({ file, clk });
    a.core.pilot.setConfig({ enabled: true, asset: 'sol', percent: 20, decision_seconds: 60 });
    await a.at(60);
    expect(a.rows()).toHaveLength(1);
    a.db.saveNow();
    // «Reinicio»: nueva base abierta desde el mismo archivo, nuevo núcleo, mismo minuto
    const b = await setup({ file, clk });
    expect(b.core.pilot.config()).toMatchObject({ enabled: true, asset: 'sol', percent: 20, decision_seconds: 60 });
    await b.at(55);
    await b.at(50);
    expect(b.rows()).toHaveLength(1);
    expect(b.core.paper.positions({ limit: 10 })).toHaveLength(1);
    await b.at(60, 1);
    expect(b.rows()).toHaveLength(2);
  });

  it('exporta CSV y JSON con todas las columnas, sólo de la fuente activa', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true });
    await s.at(60);
    s.provider.upAsks = [];
    for (let x = 60; x >= 10; x -= 5) await s.at(x, 1);
    const csv = s.core.pilot.exportCsv();
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    for (const col of ['decided_at_utc', 'scheduled_decision_utc', 'asset', 'window_start_utc', 'config', 'balance_before', 'percent', 'requested_amount', 'used_amount', 'p_up', 'side', 'side_reason', 'analyzer_action', 'book_levels', 'fee', 'shares', 'position_id', 'status', 'data_mode', 'error', 'winner', 'payout', 'pnl', 'display_state']) {
      expect(lines[0]!.split(',')).toContain(col);
    }
    const j = s.core.pilot.exportJson('test');
    expect(j).toMatchObject({ format: 'poly-pilot-history', source: 'fixture-simulado', data_mode: 'simulado' });
    expect(j.rows).toHaveLength(2);
    expect(schemas['pilot.export'].safeParse({ format: 'xml' }).success).toBe(false);
  });
});

describe('piloto de prueba: ejecutar siempre la decisión (0.9.1)', () => {
  it('por defecto, si nadie vende, compra en el momento programado a precio supuesto pesimista y lo marca', async () => {
    const s = await setup();
    s.core.paper.reset('10');
    s.provider.upAsks = [];
    s.provider.upBids = [{ price: '0.99', size: '500' }]; // 99 compradores a 0,99 y ningún vendedor (caso real)
    s.core.pilot.setConfig({ enabled: true, percent: 50 });
    expect(s.core.pilot.config().no_seller).toBe('assume');
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r).toMatchObject({ status: 'abierta', fill_mode: 'supuesto', side: 'Up', seconds_before_close: 60 });
    expect(Number(r.avg_price)).toBeCloseTo(0.991, 6); // un tick por encima de la mejor compra: nunca más barato
    expect(new Decimal(r.used_amount!).lte('5.00')).toBe(true);
    expect(r.reason).toMatch(/PRECIO SUPUESTO: nadie vendía Up.*peor precio razonable \(0,991\).*no se habría podido comprar/);
    expect(s.core.paper.positions({ limit: 1 })[0]!.note).toMatch(/Precio supuesto 0.991/);
    expect(s.core.pilot.status().counts).toMatchObject({ bought: 1, assumed: 1 });
    // Sin compradores tampoco: 0,99
    s.provider.downAsks = []; s.provider.downBids = []; s.provider.price = () => 99.5;
    await s.at(60, 1);
    expect(Number(s.rows()[0]!.avg_price)).toBeCloseTo(0.99, 6);
    // Se liquida igual que cualquier compra (gana 1 USDC por participación si acierta)
    s.provider.winner = 'Up';
    await s.at(-40);
    const done = s.rows().find((x) => x.slug === r.slug)!;
    expect(done.status).toBe('ganada');
    expect(done.pnl).toBe(new Decimal(r.shares!).minus(r.used_amount!).toDecimalPlaces(6).toFixed());
  });

  it('la opción se valida y se exporta la columna fill_mode', async () => {
    const s = await setup();
    expect(schemas['pilot.setConfig'].safeParse({ no_seller: 'inventar' }).success).toBe(false);
    s.core.pilot.setConfig({ enabled: true });
    await s.at(60);
    expect(s.core.pilot.exportCsv().split('\r\n')[0]!.split(',')).toContain('fill_mode');
  });
});

describe('piloto de prueba: ajuste 0.8.2', () => {
  it('el valor por defecto es 180 s; quien tenía el antiguo (60 s) pasa a 180 con aviso; otro valor no se toca', async () => {
    const T = 1797163200;
    const mk = async (saved?: number) => {
      const db = await Db.open({ filePath: null });
      if (saved) db.run("INSERT INTO settings(key, value) VALUES ('pilot', ?)", [JSON.stringify({ enabled: true, asset: 'btc', percent: 10, decision_seconds: saved, effective_from_utc: new Date(T * 1000).toISOString(), updated_at_utc: 'x' })]);
      return createCore({ db, provider: new FixtureProvider(() => T + 10), appVersion: 't', now: () => new Date((T + 10) * 1000) });
    };
    expect((await mk()).pilot.config().decision_seconds).toBe(180);
    const a = await mk(60);
    expect(a.pilot.config().decision_seconds).toBe(180);
    expect(a.pilot.config().enabled).toBe(true);
    expect(a.pilot.status().notice).toMatch(/de 60 s a 180 s/);
    a.pilot.dismissNotice();
    expect(a.pilot.status().notice).toBeNull();
    expect((await mk(45)).pilot.config().decision_seconds).toBe(45);
  });

  it('el panel tiene contadores de compras, ganadas, perdidas y sin compra', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true, no_seller: 'wait' });
    await s.at(60);
    s.provider.downAsks = []; s.provider.upAsks = [];
    for (let x = 60; x >= 10; x -= 5) await s.at(x, 1);
    await s.at(60, 2); // también liquida la primera (gana Up)
    expect(s.core.pilot.status().counts).toMatchObject({ bought: 1, won: 1, no_buy: 1 });
  });
});


describe('piloto: sólo con ventaja y tope de precio (0.11.0)', () => {
  it('por defecto en una instalación nueva: ventaja de 3 puntos y tope 0,90', async () => {
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new Scripted({ t: T0 }), appVersion: 'test' });
    const c = core.pilot.config();
    expect(c.strategy).toBe('ventaja');
    expect(c.min_edge_pts).toBe(3);
    expect(c.max_price).toBe('0.90');
    expect(core.pilot.notice()).toBeNull();
    expect(schemas['pilot.setConfig'].safeParse({ max_price: '0.995' }).success).toBe(false);
    expect(schemas['pilot.setConfig'].safeParse({ max_price: '0.4' }).success).toBe(false);
    expect(schemas['pilot.setConfig'].safeParse({ max_price: '0.85', min_edge_pts: 5, strategy: 'ventaja' }).success).toBe(true);
    expect(() => core.pilot.setConfig({ min_edge_pts: 31 })).toThrow(/entre 0 y 30/);
  });

  it('compra el lado con ventaja al precio real del libro y lo explica', async () => {
    const s = await setup();
    s.core.pilot.setConfig({ enabled: true, strategy: 'ventaja' });
    await s.at(60);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(r.side).toBe('Up');
    expect(r.side_reason).toMatch(/Con ventaja: Up: POLY/);
    expect(r.reason).toMatch(/sólo con ventaja/);
  });

  it('sin ventaja (precio sobre el tope) sigue mirando y compra en el primer momento en que aparece', async () => {
    const s = await setup();
    s.provider.upAsks = [{ price: '0.97', size: '1000' }];
    s.provider.downAsks = [{ price: '0.20', size: '1000' }]; // Down es improbable: ventaja negativa
    s.core.pilot.setConfig({ enabled: true, strategy: 'ventaja', decision_seconds: 120 });
    await s.at(120);
    expect(s.rows()).toHaveLength(0); // espera
    expect(s.core.pilot.status().pending_retry?.reason).toMatch(/sin ventaja suficiente/);
    s.provider.upAsks = [{ price: '0.80', size: '1000' }];
    await s.at(90);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(Number(r.avg_price)).toBeCloseTo(0.8, 5);
  });

  it('si la ventaja nunca aparece, no compra y deja el motivo al final', async () => {
    const s = await setup();
    s.provider.upAsks = [{ price: '0.98', size: '1000' }];
    s.provider.downAsks = [{ price: '0.20', size: '1000' }];
    s.core.pilot.setConfig({ enabled: true, strategy: 'ventaja', decision_seconds: 60 });
    for (const t of [60, 45, 30, 15, 11]) await s.at(t);
    const r = s.rows()[0]!;
    expect(r.status).toBe('sin_compra');
    expect(r.reason).toMatch(/sin ventaja suficiente.*tope 0,90.*no compra/);
    expect(r.position_id).toBeNull();
  });

  it('al actualizar desde 0.10.0 pasa a «sólo con ventaja» con un aviso que se puede cerrar', async () => {
    const db = await Db.open({ filePath: null });
    db.run("INSERT INTO settings(key, value) VALUES ('pilot', ?)", [JSON.stringify({ enabled: true, asset: 'eth', percent: 11, decision_seconds: 180, no_seller: 'assume' })]);
    db.run("INSERT INTO settings(key, value) VALUES ('pilot_v082_init', '2026-12-01T00:00:00.000Z')");
    const core = createCore({ db, provider: new Scripted({ t: T0 }), appVersion: 'test' });
    const c = core.pilot.config();
    expect(c.strategy).toBe('ventaja');
    expect(c.asset).toBe('eth');
    expect(c.percent).toBe(11);
    expect(core.pilot.notice()).toMatch(/0\.11\.0.*sólo compra cuando ve ventaja/);
    core.pilot.dismissNotice();
    expect(core.pilot.notice()).toBeNull();
    core.pilot.init0110(); // idempotente
    expect(core.pilot.notice()).toBeNull();
  });
});

describe('piloto: modo pronóstico 5 min (0.13.0)', () => {
  it('vigila desde el segundo 20 y compra en el primer momento con ventaja según el pronóstico', async () => {
    const s = await setup();
    let p = 0.55;
    s.core.pilot.forecast = async () => ({ p_up: p, text: 'prueba', calendar: false, news: false });
    s.core.pilot.setConfig({ enabled: true, strategy: 'pronostico' });
    expect(s.core.pilot.nextDecision()!.decision_sec).toBe(T0 + 20);
    s.clk.t = T0 + 10;
    await s.core.tick();
    expect(s.core.pilot.status().pending_retry).toBeNull(); // todavía no empieza
    await s.at(280); // segundo 20: 0,55 contra 0,60 ⇒ sin ventaja, sigue mirando
    expect(s.rows()).toHaveLength(0);
    p = 0.8;
    await s.at(250);
    const r = s.rows()[0]!;
    expect(r.status).toBe('abierta');
    expect(r.side).toBe('Up');
    expect(r.p_up).toBeCloseTo(0.8, 5);
    expect(r.side_reason).toMatch(/Pronóstico 5 min: prueba/);
    expect(r.seconds_before_close).toBe(250);
  });

  it('durante un evento económico no compra; con modo noticia pide el doble de ventaja', async () => {
    const s = await setup();
    s.core.pilot.forecast = async () => ({ p_up: 0.9, text: 'x', calendar: true, news: false });
    s.core.pilot.setConfig({ enabled: true, strategy: 'pronostico', min_edge_pts: 10 });
    for (const t of [280, 200, 100, 20, 11]) await s.at(t);
    expect(s.rows()[0]!.status).toBe('sin_compra');
    expect(s.rows()[0]!.reason).toMatch(/evento económico/);
    const s2 = await setup();
    // 0,75 − (0,60 + comisión 0,0168) ≈ 13 puntos: pasa con 10, no con 20 (noticia).
    s2.core.pilot.forecast = async () => ({ p_up: 0.75, text: 'x', calendar: false, news: true });
    s2.core.pilot.setConfig({ enabled: true, strategy: 'pronostico', min_edge_pts: 10 });
    for (const t of [280, 100, 11]) await s2.at(t);
    expect(s2.rows()[0]!.status).toBe('sin_compra');
    expect(s2.rows()[0]!.reason).toMatch(/mínimo 20 puntos/);
  });
});
