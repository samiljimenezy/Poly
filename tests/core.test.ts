/**
 * Integración de extremo a extremo del núcleo (sin Electron): búsqueda → ficha → cálculo → registro →
 * paper trading → diario → backtest; además estado sin internet y datos de caché identificables.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FixtureProvider } from '../src/connectors/fixtures';
import { HttpClient } from '../src/connectors/http';
import { PolymarketProvider } from '../src/connectors/polymarket';
import { createCore } from '../src/services/core';
import { DEFAULT_STRATEGY } from '../src/backtest/engine';
import { Db } from '../src/storage/db';
import type { EventPage } from '../src/shared/contracts';
import type { MarketView } from '../src/services/markets';

describe('núcleo de servicios (datos SIMULADOS)', () => {
  it('flujo completo: buscar, ficha, analizar, guardar, simular, resolver, métricas', async () => {
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test' });

    const page = (await core.dispatch('markets.search', { status: 'open', q: 'Norvia' })) as EventPage;
    expect(page.source).toBe('fixture-simulado');
    expect(page.items.length).toBeGreaterThan(0);
    const marketId = page.items[0]!.markets[0]!.market_id;

    const view = (await core.dispatch('markets.get', { market_id: marketId })) as MarketView;
    expect(view.detail.quality_flags).toContain('simulated_fixture');
    expect(view.rules_snapshot?.text).toContain('[SIMULADO]');
    const yes = view.detail.outcomes.find((o) => o.outcome_label === 'Yes')!;
    expect(yes.ask).toBeDefined();
    expect(Number(yes.ask)).toBeGreaterThan(Number(yes.bid));

    const req = { market_id: marketId, outcome_token_id: yes.outcome_token_id, basis: 'orderbook_walk' as const, stake: '100', user_probability: '0.55' };
    const a = (await core.dispatch('analysis.compute', req)) as { result: { shares: string; warnings: string[]; fee_status: string } };
    expect(Number(a.result.shares)).toBeGreaterThan(0);
    expect(a.result.warnings[0]).toMatch(/SIMULADOS/);
    expect(a.result.fee_status).toBe('verified');

    const saved = (await core.dispatch('analysis.save', { ...req, thesis: 'tesis', assumptions: 'supuestos', create_trade: true })) as { id: string };
    const trades = (await core.dispatch('trades.list', undefined)) as { id: string; state: string }[];
    expect(trades).toHaveLength(1);
    expect(trades[0]!.state).toBe('propuesta');
    await core.dispatch('trades.simulate', { id: trades[0]!.id });
    await expect(core.dispatch('trades.simulate', { id: trades[0]!.id })).rejects.toThrow(/Transición no permitida/);
    await core.dispatch('trades.resolve', { id: trades[0]!.id, resolution: 'gana' });
    const m = (await core.dispatch('journal.metrics', undefined)) as { settled: { n: number; pnl: string }; calibration: { n: number }; analyses: number };
    expect(m.settled.n).toBe(1);
    expect(Number(m.settled.pnl)).toBeGreaterThan(0);
    expect(m.calibration.n).toBe(1);
    expect(m.analyses).toBe(1);

    const detail = (await core.dispatch('analysis.get', { id: saved.id })) as { market_snapshot: { detail: { market_id: string } }; rules_snapshot: unknown };
    expect(detail.market_snapshot.detail.market_id).toBe(marketId);
    expect(detail.rules_snapshot).toBeTruthy();

    // Exportación sin secretos y con versión de esquema
    const bundle = core.data.exportAll();
    expect(bundle.schema_version).toBeGreaterThan(0);
    expect(JSON.stringify(bundle)).not.toMatch(/private.?key|secret|password/i);
    const csv = core.data.csv('analyses');
    expect(csv.split('\n')[0]).toContain('user_probability');

    // Importación en una base nueva conserva registros
    const db2 = await Db.open({ filePath: null });
    const core2 = createCore({ db: db2, provider: new FixtureProvider(), appVersion: 'test' });
    core2.data.importAll(JSON.parse(JSON.stringify(bundle)));
    expect(core2.data.counts().analyses).toBe(1);
    expect(core2.data.counts().paper_trades).toBe(1);
  });

  it('detecta cambio de reglas y alerta en análisis previos', async () => {
    const db = await Db.open({ filePath: null });
    const prov = new FixtureProvider();
    const core = createCore({ db, provider: prov, appVersion: 'test' });
    const v1 = (await core.dispatch('markets.get', { market_id: '800201' })) as MarketView;
    const yes = v1.detail.outcomes[0]!;
    await core.dispatch('analysis.save', { market_id: '800201', outcome_token_id: yes.outcome_token_id, basis: 'best_ask', stake: '50', user_probability: '0.6', thesis: '', assumptions: '', create_trade: false });
    // La fuente cambia el texto de reglas
    const orig = prov.getMarket.bind(prov);
    prov.getMarket = async (id: string) => ({ ...(await orig(id)), description: 'Reglas NUEVAS: resolverá a Yes sólo si ocurre antes del 15 de diciembre.' });
    const v2 = (await core.dispatch('markets.get', { market_id: '800201', force: true })) as MarketView;
    expect(v2.rules_changed).toBe(true);
    expect(v2.detail.quality_flags).toContain('rules_changed');
    expect(v2.rules_diff?.added.join(' ')).toContain('NUEVAS');
    const list = (await core.dispatch('analysis.list', undefined)) as { rules_changed_since: boolean }[];
    expect(list[0]!.rules_changed_since).toBe(true);
    // Texto fuente original conservado
    const hist = (await core.dispatch('rules.history', { market_id: '800201' })) as { text: string }[];
    expect(hist).toHaveLength(2);
    expect(hist[1]!.text).toContain('[SIMULADO]');
  });

  it('interpretación automática no se puede confirmar sin revisión humana', async () => {
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test' });
    const v = (await core.dispatch('markets.get', { market_id: '800101' })) as MarketView;
    const sug = (await core.dispatch('rules.suggest', { snapshot_id: v.rules_snapshot!.id })) as { label: string; passages: { text: string }[] };
    expect(sug.label).toMatch(/NO VERIFICADA/);
    const draft = { origin: 'auto', yes_condition: 'a', no_condition: 'b', exact_condition: '', primary_source: 'c', close_rule: '', ambiguities: '', cancellation: '', special_cases: '', passages: [sug.passages[0]!.text] };
    await expect(core.dispatch('rules.save', { snapshot_id: v.rules_snapshot!.id, draft, confirm: true, human_reviewed: false })).rejects.toThrow(/revisión humana/);
    const id = await core.dispatch('rules.save', { snapshot_id: v.rules_snapshot!.id, draft, confirm: false, human_reviewed: false });
    expect(id).toBeTruthy();
    await core.dispatch('rules.save', { snapshot_id: v.rules_snapshot!.id, draft, confirm: true, human_reviewed: true, id });
    const ints = (await core.dispatch('rules.interpretations', { market_id: '800101' })) as { status: string }[];
    expect(ints[0]!.status).toBe('confirmada');
  });

  it('sin internet: usa caché vencida marcada; sin caché: error claro', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-off-'));
    const db = await Db.open({ filePath: path.join(dir, 'p.sqlite') });
    let online = true;
    let now = Date.parse('2026-12-13T12:00:00Z');
    const fake = async (url: string) => {
      if (!online) throw new Error('getaddrinfo ENOTFOUND');
      const body = url.includes('/events/keyset') ? JSON.stringify({ events: [{ id: '1', title: 'Real?', markets: [] }] }) : '[]';
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
    };
    const http = new HttpClient(fake, { sleep: async () => {}, minIntervalMs: 0, maxRetries: 0 });
    const core = createCore({ db, provider: new PolymarketProvider(http), appVersion: 'test', now: () => new Date(now) });
    const p1 = (await core.dispatch('markets.search', { status: 'open' })) as EventPage & { stale?: boolean };
    expect(p1.from_cache).toBe(false);
    expect(p1.source).toBe('gamma-api');
    online = false;
    now += 10 * 60 * 1000; // caché vencida
    const p2 = (await core.dispatch('markets.search', { status: 'open' })) as EventPage & { stale?: boolean };
    expect(p2.from_cache).toBe(true);
    expect(p2.stale).toBe(true);
    expect(p2.captured_at_utc).toBe(p1.captured_at_utc);
    expect(core.status.last_error).toMatch(/ENOTFOUND|conexión/);
    await expect(core.dispatch('markets.search', { status: 'closed' })).rejects.toThrow(/Sin conexión/);
  });

  it('backtest de demostración reproducible desde el servicio', async () => {
    const db = await Db.open({ filePath: null });
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test' });
    const ds = (await core.dispatch('bt.build', { name: 'demo', limit: 48, simulated: true })) as { id: string; market_count: number };
    expect(ds.market_count).toBe(48);
    const run = (await core.dispatch('bt.run', { dataset_id: ds.id, strategy: DEFAULT_STRATEGY })) as { id: string; report: { coverage: { traded: number; excluded: number }; warnings: string[] } };
    expect(run.report.coverage.traded + run.report.coverage.excluded).toBeGreaterThan(0);
    expect(run.report.warnings.join(' ')).toMatch(/SIMULADO/);
    const rep = (await core.dispatch('bt.reproduce', { id: run.id })) as { identical: boolean };
    expect(rep.identical).toBe(true);
  });
});
