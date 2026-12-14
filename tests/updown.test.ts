import { describe, expect, it } from 'vitest';
import ev from './fixtures/gamma-updown-event.json';
import { normalizeUpDownEvent, parseUpDownSlug, updownSlug, windowStartFor } from '../src/connectors/updown';
import { FixtureProvider } from '../src/connectors/fixtures';
import { simEvent, simPrice } from '../src/connectors/fixtures-updown';
import { createCore } from '../src/services/core';
import { Db } from '../src/storage/db';
import { DEFAULT_UPDOWN_STRATEGY, runBacktest, type Dataset, type DatasetMarket, type Strategy } from '../src/backtest/engine';
import type { UpDownLive } from '../src/services/updown';

const T0 = 1797163200; // 2026-12-13T12:00:00Z (múltiplo de 900)

describe('Up/Down: slugs y normalización', () => {
  it('slug determinista y ventana actual', () => {
    expect(updownSlug('btc', '15m', T0)).toBe('btc-updown-15m-1797163200');
    expect(windowStartFor(T0 + 899, '15m')).toBe(T0);
    expect(windowStartFor(T0 + 301, '5m')).toBe(T0 + 300);
    expect(parseUpDownSlug('eth-updown-5m-1797163500')).toEqual({ asset: 'eth', interval: '5m', start: 1797163500 });
    expect(parseUpDownSlug('doge-updown-5m-1797163500')).toBeNull();
  });

  it('empareja Up/Down por ETIQUETA (no por posición) y lee price to beat / final', () => {
    const w = normalizeUpDownEvent(ev as never, ev.slug, T0 + 2000)!;
    expect(w.up_token_id).toBe('TOK_UP');
    expect(w.down_token_id).toBe('TOK_DOWN');
    expect(w.winner).toBe('Down');
    expect(w.price_to_beat).toBe(91234.56);
    expect(w.final_price).toBe(91200.01);
    expect(w.twap_lookback_seconds).toBe(60);
    expect(w.status).toBe('resuelta');
  });

  it('eventMetadata como texto JSON o ausente', () => {
    const asText = normalizeUpDownEvent({ ...ev, eventMetadata: JSON.stringify({ priceToBeat: '100.5' }) } as never, ev.slug, T0)!;
    expect(asText.price_to_beat).toBe(100.5);
    const none = normalizeUpDownEvent({ ...ev, eventMetadata: undefined } as never, ev.slug, T0)!;
    expect(none.price_to_beat).toBeUndefined();
    expect(none.flags).toContain('sin_price_to_beat');
  });

  it('simulador aplica la regla oficial: Up si final ≥ price to beat', () => {
    for (let i = 0; i < 40; i++) {
      const s = T0 - i * 300;
      const e = simEvent('btc', '5m', s, T0 + 3600) as Record<string, any>;
      const w = normalizeUpDownEvent(e, e.slug, T0 + 3600)!;
      const up = simPrice('btc', s + 300) >= simPrice('btc', s);
      expect(w.winner).toBe(up ? 'Up' : 'Down');
    }
  });
});

describe('Up/Down: servicio (SIMULADO)', () => {
  it('ventana en vivo con libro, price to beat, movimiento e historial', async () => {
    const db = await Db.open({ filePath: null });
    const now = T0 + 400; // 6:40 dentro de la ventana de 15 m
    const core = createCore({ db, provider: new FixtureProvider(() => now), appVersion: 'test', now: () => new Date(now * 1000) });
    const live = (await core.dispatch('ud.live', { asset: 'btc', interval: '15m', history: 6 })) as UpDownLive;
    expect(live.current?.status).toBe('abierta');
    expect(live.current?.start_sec).toBe(T0);
    expect(live.current?.price_to_beat).toBeGreaterThan(0);
    expect(Number(live.current?.up?.ask)).toBeGreaterThan(Number(live.current?.up?.bid));
    expect(live.current?.move_bps).toBeTypeOf('number');
    expect(live.previous).toHaveLength(6);
    expect(live.previous.every((w) => w.winner)).toBe(true);
    expect(live.stats.up + live.stats.down).toBe(6);
    expect(live.next?.status).toBe('futura');
    // La ficha del mercado actual funciona para el analizador
    const view = (await core.dispatch('markets.get', { market_id: live.current!.market_id })) as { detail: { outcomes: { outcome_label: string }[] } };
    expect(view.detail.outcomes.map((o) => o.outcome_label)).toEqual(['Up', 'Down']);
  });

  it('dataset histórico + backtest Up/Down reproducible', async () => {
    const db = await Db.open({ filePath: null });
    const now = T0;
    const core = createCore({ db, provider: new FixtureProvider(() => now), appVersion: 'test', now: () => new Date(now * 1000) });
    const ds = (await core.dispatch('ud.build', { asset: 'btc', interval: '5m', from_utc: new Date((T0 - 86400) * 1000).toISOString(), to_utc: new Date(T0 * 1000).toISOString(), max_windows: 120, with_reference: true })) as { id: string; market_count: number };
    expect(ds.market_count).toBe(120);
    const st: Strategy = { ...DEFAULT_UPDOWN_STRATEGY, split: { evaluation_start_utc: new Date((T0 - 4 * 3600) * 1000).toISOString() } };
    const run = (await core.dispatch('bt.run', { dataset_id: ds.id, strategy: st })) as { id: string; report: { coverage: { traded: number; no_signal: number }; segments: { evaluacion: { n: number } }; benchmarks: { name: string }[]; warnings: string[] } };
    expect(run.report.coverage.traded + run.report.coverage.no_signal).toBeGreaterThan(0);
    expect(run.report.segments.evaluacion.n).toBeGreaterThanOrEqual(0);
    expect(run.report.benchmarks.map((b) => b.name)).toContain('Siempre YES / Up');
    expect(run.report.warnings.join(' ')).toMatch(/Chainlink/);
    const rep = (await core.dispatch('bt.reproduce', { id: run.id })) as { identical: boolean };
    expect(rep.identical).toBe(true);
  });
});

describe('Up/Down: backtest honesto', () => {
  const S = T0;
  const mk = (under: [number, number][], winner: 'Up' | 'Down', ptb = 100, ptbSource: 'gamma-eventMetadata' | 'binance-proxy' = 'gamma-eventMetadata'): DatasetMarket => ({
    market_id: '1', question: 'BTC Up/Down test', category: 'Crypto', start_at_utc: new Date(S * 1000).toISOString(), close_at_utc: new Date((S + 300) * 1000).toISOString(),
    resolved_at_utc: new Date((S + 320) * 1000).toISOString(), rules_captured_at_utc: new Date(S * 1000).toISOString(),
    reference: { kind: 'updown', asset: 'btc', interval: '5m', price_to_beat: ptb, price_to_beat_source: ptbSource, twap_seconds: 0, underlying: { source: 'binance', series: under.map(([t, p]) => ({ t, price: p, resolution_seconds: 60 })) } },
    outcomes: [
      { token_id: 'U', label: 'Up', series: [0, 60, 120, 180].map((o) => ({ t: S + o, price: 0.5, resolution_seconds: 0 })) },
      { token_id: 'D', label: 'Down', series: [0, 60, 120, 180].map((o) => ({ t: S + o, price: 0.5, resolution_seconds: 0 })) },
    ],
    resolution: { kind: 'token', winner_token_id: winner === 'Up' ? 'U' : 'D' },
  });
  const ds = (m: DatasetMarket): Dataset => ({ name: 't', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [m] });
  const st: Strategy = { ...DEFAULT_UPDOWN_STRATEGY, decision: { rule: 'seconds_before_close', seconds: 120 }, costs: { fee_rate: '0', slippage: '0' }, signal: { kind: 'underlying_move', direction: 'follow', min_move_bps: 10, max_entry_price: 0.9, ptb_policy: 'official_only' }, universe: { ...DEFAULT_UPDOWN_STRATEGY.universe, max_staleness_hours: 0.05 } };

  it('una vela del subyacente publicada DESPUÉS de la decisión no dispara la señal', () => {
    // Decisión en S+180. La vela que empieza en S+180 (disponible en S+240) muestra +50 pb y Up gana: ganancia falsa si se usara.
    const r = runBacktest(ds(mk([[S - 60, 100], [S, 100], [S + 60, 100], [S + 120, 100], [S + 180, 100.5]], 'Up')), st);
    expect(r.trades).toHaveLength(0);
    expect(r.coverage.no_signal).toBe(1);
    expect(r.coverage.hidden_future_points).toBeGreaterThanOrEqual(1);
  });

  it('con movimiento visible antes de la decisión compra el lado del movimiento', () => {
    const r = runBacktest(ds(mk([[S, 100.1], [S + 60, 100.2], [S + 120, 100.3]], 'Up')), st);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]!.outcome_label).toBe('Up');
    expect(r.trades[0]!.pnl).toBe('10'); // 10 USDC a 0.5 → 20 participaciones → +10
    const fade = runBacktest(ds(mk([[S, 100.1], [S + 60, 100.2], [S + 120, 100.3]], 'Up')), { ...st, signal: { ...(st.signal as Extract<Strategy['signal'], { kind: 'underlying_move' }>), direction: 'fade' } });
    expect(fade.trades[0]!.outcome_label).toBe('Down');
    expect(fade.trades[0]!.pnl).toBe('-10');
  });

  it('price to beat: no se usa antes de publicarse ni si es aproximado con política oficial', () => {
    const early = runBacktest(ds(mk([[S, 101]], 'Up')), { ...st, decision: { rule: 'seconds_after_start', seconds: 5 } });
    expect(early.exclusions[0]!.reason).toBe('price to beat aún no publicado en la decisión');
    const proxy = runBacktest(ds(mk([[S, 101], [S + 60, 101], [S + 120, 101]], 'Up', 100, 'binance-proxy')), st);
    expect(proxy.exclusions[0]!.reason).toMatch(/aproximado/);
    const allowed = runBacktest(ds(mk([[S, 101], [S + 60, 101], [S + 120, 101]], 'Up', 100, 'binance-proxy')), { ...st, signal: { ...(st.signal as Extract<Strategy['signal'], { kind: 'underlying_move' }>), ptb_policy: 'allow_proxy' } });
    expect(allowed.trades).toHaveLength(1);
    expect(allowed.warnings.join(' ')).toMatch(/APROXIMADO/);
  });
});

import { DEFAULT_MODEL_STRATEGY } from '../src/backtest/engine';

describe('backtest del modelo POLY', () => {
  const S = T0;
  const flatThenJump = (): DatasetMarket => {
    const under = [] as { t: number; price: number; resolution_seconds: number }[];
    for (let t = S - 3600; t < S + 300; t += 60) under.push({ t, price: t < S + 180 ? 100 * (1 + 0.0004 * Math.sin(t / 60)) : 101, resolution_seconds: 60 });
    return {
      market_id: 'm', question: 'q', category: 'Crypto', start_at_utc: new Date(S * 1000).toISOString(), close_at_utc: new Date((S + 300) * 1000).toISOString(),
      resolved_at_utc: new Date((S + 320) * 1000).toISOString(), rules_captured_at_utc: new Date(S * 1000).toISOString(),
      reference: { kind: 'updown', asset: 'btc', interval: '5m', price_to_beat: 100 * (1 + 0.0004 * Math.sin(S / 60)), price_to_beat_source: 'gamma-eventMetadata', twap_seconds: 60, opening_average: 100 * (1 + 0.0004 * Math.sin(S / 60)), underlying: { source: 'binance', series: under } },
      outcomes: [
        { token_id: 'U', label: 'Up', series: [{ t: S + 180, price: 0.5, resolution_seconds: 0 }] },
        { token_id: 'D', label: 'Down', series: [{ t: S + 180, price: 0.5, resolution_seconds: 0 }] },
      ],
      resolution: { kind: 'token', winner_token_id: 'U' },
    };
  };

  it('el salto del subyacente publicado tras la decisión no cambia la predicción', () => {
    const r = runBacktest({ name: 't', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [flatThenJump()] }, { ...DEFAULT_MODEL_STRATEGY, costs: { fee_rate: '0.07', slippage: '0' } });
    expect(r.model_eval?.n).toBe(1);
    // Sin el salto (+1 %), el modelo no puede estar seguro de Up: el último dato visible es de antes de S+180.
    expect(r.model_eval!.calibration.n).toBe(1);
    const p = r.model_eval!.calibration.buckets.find((b) => b.n === 1)!.mean_forecast;
    expect(p).toBeLessThan(0.9);
    expect(r.coverage.hidden_future_points).toBeGreaterThan(0);
  });

  const run1 = (m: DatasetMarket, seconds = 120) => runBacktest({ name: 't', source: 'fixture-simulado', created_at_utc: '', notes: [], markets: [m] }, { ...DEFAULT_MODEL_STRATEGY, decision: { rule: 'seconds_before_close', seconds }, costs: { fee_rate: '0', slippage: '0' } });

  it('precio del mercado atrasado ⇒ excluida con aviso (no inventa ganancias)', () => {
    const old = flatThenJump(); // formato anterior al motor 1.4.0: observado en S+120, "disponible" en S+180
    for (const o of old.outcomes) o.series = [{ t: S + 120, price: 0.5, resolution_seconds: 60 }];
    const r = run1(old);
    expect(r.trades).toHaveLength(0);
    expect(r.exclusions[0]!.reason).toMatch(/antigüedad/);
    expect(r.warnings.join(' ')).toMatch(/reconstruye/);
    expect(run1(flatThenJump(), 90).exclusions[0]!.reason).toMatch(/antigüedad/); // 30 s de atraso
  });

  it('sin promedio de inicio ⇒ excluida en vez de predecir con sesgo', () => {
    const m = flatThenJump();
    delete m.reference!.opening_average;
    expect(run1(m).exclusions[0]!.reason).toMatch(/promedio de la referencia/);
  });

  it('segundos finales posteriores a la decisión no cambian la predicción', () => {
    const mk = (later: number) => {
      const m = flatThenJump();
      for (const o of m.outcomes) o.series = [{ t: S + 270, price: 0.5, resolution_seconds: 0 }];
      m.reference!.underlying!.series = m.reference!.underlying!.series.map((p) => ({ ...p, price: p.t < S + 180 ? p.price : 100 }));
      m.reference!.final_seconds = Array.from({ length: 60 }, (_, i) => ({ t: S + 240 + i, price: i < 30 ? 100.001 : later, resolution_seconds: 1 }));
      return run1(m, 30).model_eval!.brier_model;
    };
    expect(mk(105)).not.toBeNull();
    expect(mk(105)).toBe(mk(95));
  });

  it('dataset simulado: modelo ≈ mercado (sin ventaja inventada) y corrida reproducible', async () => {
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(() => T0), appVersion: 'test', now: () => new Date(T0 * 1000) });
    const ds = (await core.dispatch('ud.build', { asset: 'eth', interval: '5m', from_utc: new Date((T0 - 86400) * 1000).toISOString(), to_utc: new Date(T0 * 1000).toISOString(), max_windows: 200, with_reference: true })) as { id: string };
    const run = (await core.dispatch('bt.run', { dataset_id: ds.id, strategy: { ...DEFAULT_MODEL_STRATEGY, split: { evaluation_start_utc: new Date((T0 - 6 * 3600) * 1000).toISOString() } } })) as { id: string; report: { model_eval: { n: number; brier_model: number; brier_market: number; accuracy_model: number } } };
    const me = run.report.model_eval;
    expect(me.n).toBeGreaterThan(150);
    expect(Math.abs(me.brier_model - me.brier_market)).toBeLessThan(0.05);
    expect(me.accuracy_model).toBeGreaterThan(0.6);
    const rep = (await core.dispatch('bt.reproduce', { id: run.id })) as { identical: boolean };
    expect(rep.identical).toBe(true);
  }, 60000);
});
