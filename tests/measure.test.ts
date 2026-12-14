import { describe, expect, it } from 'vitest';
import { agitation, clusteredMean, evaluateRule, summarize, type MeasureRow } from '../src/analytics/measure';
import { FixtureProvider } from '../src/connectors/fixtures';
import { schemas } from '../src/main/ipc-schemas';
import { createCore } from '../src/services/core';
import { bookProbUp, unitCost } from '../src/services/measure';
import { Db } from '../src/storage/db';

const row = (o: Partial<MeasureRow> = {}): MeasureRow => ({ window_end_utc: 'a', asset: 'btc', interval: '5m', p_up: 0.95, market_p_up: 0.8, up_cost: 0.8, down_cost: 0.3, up_cost_delayed: 0.8, down_cost_delayed: 0.3, delayed_ok: true, agitation: 1, winner: 'Up', ...o });

describe('estadística de la medición', () => {
  it('ROI, punto de equilibrio y demora a mano', () => {
    // Gana a 0,8 (+25 %) y pierde a 0,5 (−100 %): −37,5 %; equilibrio = 1/media(1,25; 2) = 0,61538.
    const o = evaluateRule([row({ up_cost: 0.5 }), row({ window_end_utc: 'b', up_cost_delayed: 0.5, winner: 'Down' })], () => 'up');
    expect(o.roi).toBeCloseTo(-0.375, 10);
    expect(o.breakeven).toBeCloseTo(0.6153846, 6);
    expect(o.hit_rate).toBe(0.5);
    expect(o.roi_instant).toBeCloseTo(0, 10); // 1/0,5−1 = +100 % y −100 %
  });

  it('decide con el precio visto, no con el posterior; y separa señal de compra', () => {
    const rows = [row({ up_cost: 0.94, up_cost_delayed: 0.5 }), row({ up_cost: 0.8, up_cost_delayed: null }), row({ delayed_ok: false }), row({ up_cost: null })];
    const r = summarize(rows, { min_prob: 0.9, min_edge: 0.03 }).rules[0]!.outcome;
    expect(r.signals).toBe(2); // la 1.ª sólo tenía 1 ¢ de ventaja al decidir; la 4.ª no se podía comprar
    expect(r.n).toBe(0);
  });

  it('el margen de error agrupa pares que cierran a la vez', () => {
    const same = clusteredMean([{ v: 1, g: 'a' }, { v: 1, g: 'a' }, { v: -1, g: 'b' }, { v: -1, g: 'b' }]);
    const indep = clusteredMean([{ v: 1, g: 'a' }, { v: 1, g: 'b' }, { v: -1, g: 'c' }, { v: -1, g: 'd' }]);
    expect(same.ci).toBeCloseTo(1.96, 6); // ss = 2²+2² = 8, G = 2 ⇒ 1,96·√16/4
    expect(same.ci!).toBeGreaterThan(indep.ci!);
    expect(clusteredMean([{ v: 1, g: 'a' }]).ci).toBeNull();
  });

  it('reparte por ventaja, calibra y compara con el favorito', () => {
    const s = summarize([row(), row({ window_end_utc: 'b', p_up: 0.1, market_p_up: 0.8, winner: 'Up', up_cost: 0.82, down_cost: 0.85 })], { min_prob: 0.9, min_edge: 0.03 });
    expect(s.edges.map((e) => e.outcome.signals)).toEqual([0, 0, 1, 1]);
    expect(s.rules[2]!.outcome.hit_rate).toBe(1);
    expect(s.model.accuracy).toBe(0.5);
    expect(s.market.accuracy).toBe(1);
    expect(s.calibration[3]).toMatchObject({ n: 2, real: 0.5 });
  });

  it('agitación: 1 si es constante, mayor si lo último se movió más', () => {
    const steady = Array.from({ length: 61 }, (_, i) => 100 + (i % 2));
    expect(agitation(steady)).toBeCloseTo(1, 6);
    expect(agitation([...steady.slice(0, 56), 110, 100, 110, 100, 110])!).toBeGreaterThan(2);
    expect(agitation([1, 2])).toBeNull();
  });

  it('coste real: exige cubrir todo el importe; libro sin vendedores conserva su probabilidad', () => {
    const book = { token_id: 'x', captured_at_utc: '', bids: [{ price: '0.99', size: '5' }], asks: [{ price: '0.5', size: '10' }] } as never;
    expect(Number(unitCost(book, '5', 0))).toBe(0.5);
    expect(unitCost(book, '6', 0)).toBeNull();
    expect(bookProbUp({ ...(book as object), asks: [] } as never)).toBe(0.99);
    expect(bookProbUp(undefined)).toBeNull();
  });
});

const END = 1797163200 + 300;
async function setup() {
  const clk = { t: END - 200, books: 0, fail: false };
  class P extends FixtureProvider {
    override async getBooks(ids: string[]) { clk.books++; if (clk.fail) throw new Error('caído'); return super.getBooks(ids); }
  }
  const db = await Db.open({ filePath: null });
  const core = createCore({ db, provider: new P(() => clk.t), appVersion: 'test', now: () => new Date(clk.t * 1000) });
  const measure = (core.forward as unknown as { measure: import('../src/services/measure').MeasureService }).measure;
  measure.sleep = async () => {};
  core.forward.setConfig({ ...core.forward.config(), enabled: false });
  const at = async (left: number) => { clk.t = END - left; const r = await core.forward.tick(); await measure.flush(); return r; };
  return { core, db, clk, measure, at, checks: () => db.all<Record<string, unknown>>('SELECT * FROM measure_checks ORDER BY checkpoint DESC') };
}
const START = { pairs: ['btc:5m'], min_prob: 0.9, min_edge: 0.03, stake: '10' };

describe('registro de la medición', () => {
  it('guarda cada instante una vez, con piloto apagado, sin comprar, y resuelve', async () => {
    const s = await setup();
    await s.at(60);
    expect(s.checks()).toHaveLength(0);
    s.measure.start(START);
    for (const l of [119, 115, 75, 60, 55, 44, 30, 28, 20, 18, 8]) await s.at(l);
    expect(s.checks().map((c) => [c.checkpoint, c.seconds_left])).toEqual([[120, 119], [60, 60], [45, 44], [30, 30], [20, 20]]);
    expect(s.checks().every((c) => c.delayed_status === 'ok' && c.status === 'pendiente')).toBe(true);
    expect(s.core.paper.positions({ limit: 10 })).toHaveLength(0);
    await s.at(-60);
    expect(s.checks().every((c) => c.status === 'resuelta' && c.winner)).toBe(true);
    const r = s.measure.report(60)!;
    expect(r.summary.n).toBe(1);
    expect([r.captured, r.expected]).toEqual([1, 1]);
    expect(r.verdict.conclusive).toBe(false);
    expect(s.measure.report(30)!.verdict.text).toMatch(/orientativo/);
  });

  it('piloto y medición comparten descarga', async () => {
    const s = await setup();
    s.core.forward.setConfig({ ...s.core.forward.config(), enabled: true, pairs: ['btc:5m'], trade_mode: 'edge', auto_trade: false });
    s.measure.start(START);
    s.clk.books = 0;
    const r = await s.at(60);
    expect([r.recorded, r.measured]).toEqual([1, 1]);
    expect(s.clk.books).toBe(2); // evaluación + lectura tras la demora
  });

  it('si falla la segunda lectura queda marcada, no inventada', async () => {
    const s = await setup();
    s.measure.start(START);
    s.measure.sleep = async () => { s.clk.fail = true; };
    await s.at(60);
    expect(s.checks()[0]).toMatchObject({ delayed_status: 'fallo', up_cost_delayed: null });
  });

  it('reglas congeladas: cambiar el piloto no la altera, no hay dos a la vez y un modelo nuevo la cierra', async () => {
    const s = await setup();
    const run = s.measure.start(START);
    s.core.forward.setConfig({ ...s.core.forward.config(), late_min_prob: 0.6, stake: '99' });
    expect(s.measure.active()!.config).toEqual(run.config);
    expect(() => s.measure.start(START)).toThrow(/Ya hay/);
    s.db.run("UPDATE measure_runs SET model_version = 'viejo'");
    expect(s.measure.active()).toBeNull();
    expect(s.measure.runs()[0]!.end_reason).toMatch(/modelo cambió/);
  });

  it('exporta, importa y valida la entrada', async () => {
    const s = await setup();
    s.measure.start(START);
    await s.at(60);
    const b = s.core.data.exportAll();
    s.core.data.importAll(b);
    expect(s.checks()).toHaveLength(1);
    expect(s.core.data.csv('measure').split('\n')).toHaveLength(2);
    expect(schemas['ms.start'].safeParse(START).success).toBe(true);
    expect(schemas['ms.start'].safeParse({ ...START, pairs: [] }).success).toBe(false);
    expect(schemas['ms.start'].safeParse({ ...START, stake: '0.5' }).success).toBe(false);
  });
});
