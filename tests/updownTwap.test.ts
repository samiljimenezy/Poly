import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { simPrice } from '../src/connectors/fixtures-updown';
import { createCore } from '../src/services/core';
import { Db } from '../src/storage/db';
import type { Dataset } from '../src/backtest/engine';
import type { UpDownLive } from '../src/services/updown';

const T0 = 1797163200;
type Raw = Record<string, unknown>;

/** Simulador con la forma de la API real: TWAP de 60 s, Chainlink 6 pb por debajo de Binance y punto de liquidación al final del histórico. */
class RealShapeProvider extends FixtureProvider {
  constructor(private now: () => number) { super(now); }
  override async getEventBySlug(slug: string) {
    const e = (await super.getEventBySlug(slug)) as Raw | null;
    if (!e) return null;
    const meta = e.eventMetadata as Raw;
    if (meta.priceToBeat) meta.priceToBeat = Number(meta.priceToBeat) * (1 - 0.0006);
    (e.markets as Raw[])[0]!.cryptoMarketConfig = { twapEnabled: true, twapLookbackSeconds: 60 };
    return e;
  }
  override async getPriceHistoryRange(tokenId: string, a: number, b: number, bucket: number) {
    const r = await super.getPriceHistoryRange(tokenId, a, b, bucket);
    const end = b;
    r.data = [...r.data.filter((p) => Number(p.timestamp) < end), { timestamp: end - 63, price: 1, resolution_seconds: 0 }];
    return r;
  }
}

const setup = async (clock: number) => {
  const db = await Db.open({ filePath: null });
  const core = createCore({ db, provider: new RealShapeProvider(() => clock), appVersion: 'test', now: () => new Date(clock * 1000) });
  return { db, core };
};

describe('TWAP y diferencia de base de extremo a extremo', () => {
  it('en vivo mide y descuenta la diferencia Binance/Chainlink, también en el último minuto', async () => {
    for (const at of [T0 + 200, T0 + 270]) {
      const { core } = await setup(at);
      const live = (await core.dispatch('ud.live', { asset: 'btc', interval: '5m', history: 1 })) as UpDownLive;
      const p = live.current!.prediction!;
      expect(p.error).toBeUndefined();
      const opening = simPrice('btc', T0 - 60); // el simulador es constante dentro de cada minuto
      expect(live.current!.reference_to_beat).toBeCloseTo(opening, 4);
      expect(p.basis_bps).toBeCloseTo((opening / live.current!.price_to_beat! - 1) * 1e4, 6);
      expect(Math.sign(live.current!.move_bps!)).toBe(Math.sign(live.current!.underlying_last!.price / opening - 1));
    }
  });

  it('dataset: descarta el punto de liquidación y guarda los promedios de la referencia', async () => {
    const { core, db } = await setup(T0);
    const r = (await core.dispatch('ud.build', { asset: 'btc', interval: '5m', from_utc: new Date((T0 - 7200) * 1000).toISOString(), to_utc: new Date(T0 * 1000).toISOString(), max_windows: 10, with_reference: true })) as { id: string };
    const ds = JSON.parse(db.get<{ payload: string }>('SELECT payload FROM datasets WHERE id = ?', [r.id])!.payload) as Dataset;
    expect(ds.markets).toHaveLength(10);
    for (const m of ds.markets) {
      expect(m.reference!.opening_average).toBeGreaterThan(0);
      expect(m.reference!.final_seconds).toHaveLength(60);
      const start = Date.parse(m.start_at_utc!) / 1000;
      for (const o of m.outcomes) {
        expect(o.series.every((p) => (p.t - start) % 60 === 0)).toBe(true); // sin ticks ni liquidación
        expect(o.series.some((p) => p.t === start + 240)).toBe(true); // precio del momento a 60 s del cierre
      }
    }
  });

  it('el marcador no mezcla predicciones de versiones anteriores del modelo', async () => {
    const { core, db } = await setup(T0 + 250);
    expect((await core.forward.tick()).recorded).toBe(1);
    db.run("UPDATE updown_predictions SET status = 'resuelta', winner = 'Up'");
    expect(core.forward.stats().n).toBe(1);
    db.run("UPDATE updown_predictions SET model_version = 'poly-updown-model-1.0.0'");
    expect(core.forward.stats().n).toBe(0);
  });
});
