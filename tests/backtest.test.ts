import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGY, PointInTimeSeries, LookaheadError, runBacktest, type Dataset, type DatasetMarket, type Strategy } from '../src/backtest/engine';

const H = 3600;
const CLOSE = Date.parse('2026-11-20T00:00:00Z') / 1000;
const iso = (t: number) => new Date(t * 1000).toISOString();

function market(id: string, yesSeries: [number, number, number][], winner: 'yes' | 'no', resolvedAt = CLOSE + 2 * H): DatasetMarket {
  const mk = (pts: [number, number, number][]) => pts.map(([t, price, r]) => ({ t, price, resolution_seconds: r }));
  return {
    market_id: id, question: `m${id}`, category: 'Test', close_at_utc: iso(CLOSE), resolved_at_utc: iso(resolvedAt), rules_captured_at_utc: iso(CLOSE - 100 * H),
    outcomes: [
      { token_id: `${id}Y`, label: 'Yes', series: mk(yesSeries) },
      { token_id: `${id}N`, label: 'No', series: mk(yesSeries.map(([t, p, r]) => [t, +(1 - p).toFixed(4), r])) },
    ],
    resolution: { kind: 'token', winner_token_id: winner === 'yes' ? `${id}Y` : `${id}N` },
  };
}

const strat: Strategy = {
  ...DEFAULT_STRATEGY,
  universe: { categories: [], min_points_before_decision: 2, max_staleness_hours: 48, exclude_extreme_prices: true },
  decision: { rule: 'hours_before_close', hours: 24 },
  signal: { kind: 'price_band', outcome: 'YES', min_price: 0.2, max_price: 0.45 },
  costs: { fee_rate: '0', slippage: '0' },
  split: { evaluation_start_utc: '2030-01-01T00:00:00Z' },
};
const DECISION = CLOSE - 24 * H;

describe('backtest honesto', () => {
  it('un dato publicado después de la decisión no puede producir una ganancia falsa', () => {
    // Antes de la decisión el precio disponible es 0.80 (fuera de banda → no operar).
    // Un bucket que EMPIEZA antes de la decisión pero termina después (disponible en DECISION+2h) marca 0.30 y el mercado gana YES.
    // Un motor ingenuo (timestamp ≤ decisión) compraría a 0.30 y "ganaría" 233 USDC.
    const m = market('1', [[DECISION - 10 * H, 0.8, 3600], [DECISION - 5 * H, 0.8, 3600], [DECISION - 1 * H, 0.3, 3 * 3600]], 'yes');
    const ds: Dataset = { name: 'lookahead', source: 'fixture-simulado', created_at_utc: iso(CLOSE), notes: [], markets: [m] };
    const r = runBacktest(ds, strat);
    expect(r.trades).toHaveLength(0);
    expect(r.coverage.no_signal).toBe(1);
    expect(r.coverage.hidden_future_points).toBeGreaterThanOrEqual(1);
    expect(r.warnings.join(' ')).toMatch(/ocultados a la señal/);
  });

  it('la vista punto-en-el-tiempo lanza error si se piden datos futuros', () => {
    const v = new PointInTimeSeries([{ t: 0, price: 0.5, resolution_seconds: 10 }], 100);
    expect(() => v.at(101)).toThrow(LookaheadError);
    expect(v.at(100)?.price).toBe(0.5);
  });

  it('excluye mercados resueltos antes de la decisión', () => {
    const m = market('2', [[DECISION - 10 * H, 0.3, 3600], [DECISION - 5 * H, 0.3, 3600]], 'yes', DECISION - H);
    const r = runBacktest({ name: 'x', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [m] }, strat);
    expect(r.trades).toHaveLength(0);
    expect(r.exclusions[0]!.reason).toBe('resuelto antes del instante de decisión');
  });

  it('calcula P&L de una operación ganadora y perdedora a mano', () => {
    const win = market('3', [[DECISION - 10 * H, 0.4, 3600], [DECISION - 5 * H, 0.4, 3600]], 'yes');
    const lose = market('4', [[DECISION - 10 * H, 0.25, 3600], [DECISION - 5 * H, 0.25, 3600]], 'no');
    const r = runBacktest({ name: 'x', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [win, lose] }, strat);
    expect(r.trades).toHaveLength(2);
    const t3 = r.trades.find((t) => t.market_id === '3')!;
    expect(t3.shares).toBe('250');
    expect(t3.pnl).toBe('150');
    const t4 = r.trades.find((t) => t.market_id === '4')!;
    expect(t4.pnl).toBe('-100');
    expect(r.segments.total.pnl).toBe('50');
    expect(r.segments.total.max_drawdown).toBe("100"); // mismo instante: orden por id → +150 y luego −100
    expect(r.warnings.join(' ')).toMatch(/Muestra pequeña/);
  });

  it('es reproducible: misma estrategia y dataset ⇒ mismo hash', () => {
    const ms = Array.from({ length: 12 }, (_, i) => market(String(10 + i), [[DECISION - 10 * H, 0.2 + i * 0.03, 3600], [DECISION - 5 * H, 0.22 + i * 0.03, 3600]], i % 3 === 0 ? 'yes' : 'no'));
    const ds: Dataset = { name: 'rep', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: ms };
    const a = runBacktest(ds, strat);
    const b = runBacktest(ds, strat);
    expect(a.result_hash).toBe(b.result_hash);
    expect(a.strategy_hash).toBe(b.strategy_hash);
    const c = runBacktest(ds, { ...strat, seed: 7 });
    expect(c.strategy_hash).not.toBe(a.strategy_hash);
    expect(a.sensitivity).toHaveLength(9);
    expect(a.benchmarks.map((x) => x.name)[0]).toBe('Favorito');
  });

  it('valida la estrategia antes de ejecutar', () => {
    expect(() => runBacktest({ name: 'x', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [] }, { ...strat, signal: { kind: 'price_band', outcome: 'YES', min_price: 0.6, max_price: 0.4 } })).toThrow(/Banda/);
  });
});
