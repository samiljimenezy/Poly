/**
 * Núcleo de servicios independiente de Electron: construye los servicios y despacha métodos.
 * El proceso principal añade validación (zod), diálogos y funciones del sistema.
 */
import crypto from 'node:crypto';
import { DEFAULT_MODEL_STRATEGY, DEFAULT_STRATEGY, DEFAULT_UPDOWN_STRATEGY, type Strategy } from '../backtest/engine';
import type { MarketProvider } from '../connectors/polymarket';
import { normalizeBook } from '../connectors/normalize';
import type { Db } from '../storage/db';
import { BacktestService, type BuildDatasetRequest } from './backtest';
import type { ServiceContext } from './context';
import { DataService } from './data';
import { JournalService } from './journal';
import { MarketService } from './markets';
import { NoRemoteChannel, UpdateService } from '../updates/updates';
import { UpDownService } from './updown';
import { ForwardTester } from './forward';
import { PaperService } from './paper';
import { MeasureService } from './measure';
import { Cache } from './context';
import { PilotService } from './pilot';
import { LiveService } from './live';
import type { PriceFeed } from '../connectors/rtds';
import type { MarketFeed } from '../connectors/clobws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BinanceHistorySource, SimulatedHistorySource, type BinaryFetch } from '../connectors/binanceHistory';
import { LabStore } from '../storage/labStore';
import { LabService } from './lab';
import { SimulatedSignalSource, type LiquidationFeed, type SignalSource } from '../connectors/signals';
import { SignalRecorder } from './recorder';
import { shareProvider } from '../connectors/shared';
import { ForecastService } from './forecast';
import { PretrainedService } from './pretrained';
import { TournamentService } from './tournament';
import { countError, VerdictService } from './verdict';
import type { ExternalModelClient } from '../connectors/externalModel';

export interface CoreOptions {
  db: Db;
  provider: MarketProvider;
  appVersion: string;
  log?: ServiceContext['log'];
  now?: () => Date;
  onProgress?: (task: string, done: number, total: number) => void;
  /** Precio en vivo (RTDS de Polymarket). Sin él se usa REST. */
  feed?: PriceFeed;
  /** Libro y operaciones en tiempo real (canal de mercado CLOB). Sin él, REST. */
  marketFeed?: MarketFeed;
  /** Carpeta del Laboratorio (filas de aprendizaje comprimidas, fuera de la base). */
  labDir?: string;
  /** Descarga binaria para la historia pública de Binance. Sin ella, el Laboratorio real no puede descargar. */
  historyFetch?: BinaryFetch;
  /** Señales públicas en vivo (Binance, Coinbase, RSS, calendario). Sin ella, el recolector real no consulta nada. */
  signals?: SignalSource;
  /** Liquidaciones de futuros (socket público). */
  liquidations?: LiquidationFeed;
  /** Complemento local de modelos preentrenados (opcional). */
  externalModel?: ExternalModelClient;
  externalFolder?: string;
}

export function createCore(o: CoreOptions) {
  const ctx: ServiceContext = {
    db: o.db,
    provider: shareProvider(o.provider),
    appVersion: o.appVersion,
    now: o.now ?? (() => new Date()),
    log: (level, msg) => { o.log?.(level, msg); if (level === 'error') countError(ctx); },
    newId: () => crypto.randomUUID(),
  };
  const markets = new MarketService(ctx);
  const journal = new JournalService(ctx, markets);
  const backtest = new BacktestService(ctx);
  const updown = new UpDownService(ctx, (d, t) => o.onProgress?.('dataset', d, t));
  const paper = new PaperService(ctx);
  const measure = new MeasureService(ctx);
  const forward = new ForwardTester(ctx, paper, measure);
  const pilot = new PilotService(ctx, paper, forward);
  const live = new LiveService(ctx, o.feed, o.marketFeed);
  const simHistory = new SimulatedHistorySource();
  const realHistory = new BinanceHistorySource(o.historyFetch ?? (async () => { throw new Error('descarga de historia no disponible en este entorno'); }));
  const labStore = new LabStore(o.labDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'poly-lab-')));
  const simSignals = new SimulatedSignalSource(() => ctx.provider.nowSec());
  const recorder = new SignalRecorder(ctx, labStore, () => (ctx.provider.source === 'fixture-simulado' ? simSignals : o.signals ?? simSignals), o.feed, o.liquidations);
  const lab = new LabService(ctx, labStore, () => (ctx.provider.source === 'fixture-simulado' ? simHistory : realHistory), (d, t) => o.onProgress?.('lab', d, t), () => recorder.liveRows());
  const forecast = new ForecastService(ctx, lab, recorder, live);
  const pretrained = new PretrainedService(ctx, o.externalModel ?? null, recorder, lab, o.externalFolder ?? null);
  forecast.pretrained = pretrained;
  const tournament = new TournamentService(ctx, recorder, forecast, pretrained, () => pilot.config().asset);
  const verdict = new VerdictService(ctx, lab, forecast, tournament, recorder, pilot);
  pilot.forecast = async (asset) => {
    const f = await forecast.now(asset);
    if (!f.ok) return null;
    const pc = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`;
    return { p_up: f.p_final, text: `POLY ${pc(f.p_poly)} de SUBE, Polymarket ${f.p_market === null ? 'sin precio' : pc(f.p_market)}, combinado ${pc(f.p_final)}${f.model ? '' : ' (sin modelo entrenado: usa el modelo base)'}`, calendar: !!f.flags.calendar, news: !!f.flags.news };
  };
  pilot.init();
  pilot.init082();
  pilot.init0110();
  // 0.8.1: la caché HTTP no debe inflar la base (llegó a 70 MB que se reescribían en cada guardado).
  {
    const freed = new Cache(ctx).prune();
    if (freed > 1024 * 1024) {
      o.db.raw.run('VACUUM');
      o.db.saveNow();
      ctx.log('info', `caché compactada: ${(freed / 1048576).toFixed(1)} MB liberados de la base`);
    }
  }
  const data = new DataService(ctx);
  // 0.16.0: mantenimiento al arrancar (lo pendiente imposible de resolver y los eventos viejos no crecen sin límite).
  try {
    recorder.prune();
    o.db.run('DELETE FROM arb_events WHERE start_utc < ?', [new Date(ctx.now().getTime() - 90 * 86400_000).toISOString()]);
  } catch (e) { ctx.log('warn', `mantenimiento: ${(e as Error).message}`); }
  const updates = new UpdateService(new NoRemoteChannel(), o.appVersion);
  const status = { last_ok_utc: null as string | null, last_error: null as string | null, last_error_utc: null as string | null };

  const track = async <T>(p: Promise<T>): Promise<T> => {
    try {
      const r = await p;
      const anyR = r as { fetch_info?: { stale?: boolean; error?: string }; stale?: boolean; error?: string };
      const stale = anyR?.fetch_info?.stale || anyR?.stale;
      if (stale) {
        status.last_error = anyR?.fetch_info?.error ?? anyR?.error ?? 'Sin conexión (datos de caché)';
        status.last_error_utc = ctx.now().toISOString();
      } else status.last_ok_utc = ctx.now().toISOString();
      return r;
    } catch (e) {
      status.last_error = (e as Error).message;
      status.last_error_utc = ctx.now().toISOString();
      throw e;
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<string, (a: any) => unknown> = {
    'markets.search': (a) => track(markets.searchEvents(a)),
    'markets.get': (a) => track(markets.getMarket(a.market_id, a.force)),
    'markets.history': (a) => track(markets.priceHistory(a.token_id, a.interval)),
    'watch.list': () => markets.watchlist(),
    'watch.toggle': (a) => markets.toggleWatch(a.market_id, a.question, a.event_id),
    'watch.pin': (a) => markets.pinWatch(a.market_id, a.pinned),
    'notes.save': (a) => markets.saveNote(a.market_id, a.body, a.id),
    'notes.delete': (a) => markets.deleteNote(a.id),
    'rules.history': (a) => markets.rulesHistory(a.market_id),
    'rules.interpretations': (a) => markets.interpretations(a.market_id),
    'rules.suggest': (a) => markets.suggest(a.snapshot_id),
    'rules.save': (a) => markets.saveInterpretation(a.snapshot_id, a.draft, a.confirm, a.human_reviewed, a.id),
    'analysis.compute': (a) => journal.analyze(a),
    'analysis.save': (a) => journal.save(a),
    'analysis.list': () => journal.listAnalyses(),
    'analysis.get': (a) => journal.getAnalysis(a.id),
    'trades.list': () => journal.listTrades(),
    'trades.simulate': (a) => journal.simulateEntry(a.id),
    'trades.close': (a) => journal.closeTrade(a.id, a.exit_price, a.fee_rate),
    'trades.resolve': (a) => journal.resolveTrade(a.id, a.resolution),
    'market.resolve': (a) => journal.recordMarketResolution(a.market_id, a.kind, a.winner_token_id, a.source),
    'journal.metrics': () => journal.metrics(),
    'bt.datasets': () => backtest.listDatasets(),
    'bt.build': (a: BuildDatasetRequest) => track(backtest.buildDataset(a, (d, t) => o.onProgress?.('dataset', d, t))),
    'bt.deleteDataset': (a) => backtest.deleteDataset(a.id),
    'bt.run': (a: { dataset_id: string; strategy: Strategy }) => backtest.run(a.dataset_id, a.strategy),
    'bt.runs': () => backtest.listRuns(),
    'bt.getRun': (a) => backtest.getRun(a.id),
    'bt.reproduce': (a) => backtest.reproduce(a.id),
    'bt.defaultStrategy': () => DEFAULT_STRATEGY,
    'bt.defaultModelStrategy': () => ({ ...DEFAULT_MODEL_STRATEGY, split: { evaluation_start_utc: new Date(ctx.now().getTime() - 86400000).toISOString() } }),
    'bt.defaultUpDownStrategy': () => ({ ...DEFAULT_UPDOWN_STRATEGY, split: { evaluation_start_utc: new Date(ctx.now().getTime() - 86400000).toISOString() } }),
    'ud.live': (a) => track(updown.live(a.asset, a.interval, a.history ?? 8, Number(forward.config().min_edge))),
    'fw.config': () => forward.config(),
    'fw.setConfig': (a) => forward.setConfig(a),
    'fw.stats': (a) => ({ ...forward.stats(a?.pair), last_tick: forward.lastTick }),
    'fw.list': (a) => forward.list(a?.limit ?? 60),
    'fw.tick': () => forward.tick(),
    'fw.activity': (a) => forward.activity(a?.limit ?? 30),
    'fw.schedule': () => forward.schedule(),
    'fw.brakes': () => forward.brakes(),
    'fw.resumeBrakes': () => forward.resumeBrakes(),
    'ms.status': () => ({ active: measure.active(), runs: measure.runs() }),
    'ms.start': (a) => measure.start(a),
    'ms.stop': () => measure.stop(),
    'ms.report': (a) => measure.report(a.checkpoint, a.run_id),
    'live.snapshot': (a) => live.snapshot(a.asset),
    'pilot.status': () => pilot.status(),
    'pilot.setConfig': (a) => pilot.setConfig(a),
    'pilot.history': (a) => pilot.history({ limit: a?.limit ?? 50 }),
    'pilot.tick': () => pilot.tick(),
    'pilot.dismissNotice': () => { pilot.dismissNotice(); return true; },
    'pilot.recheck': async () => { paper.recheckNow(); await paper.settle(); return { synced: pilot.sync() }; },
    'paper.view': () => track(paper.view()),
    'lab.status': () => lab.status(),
    'lab.start': (a) => lab.start(a),
    'lab.cancel': () => lab.cancel(),
    'lab.analyze': async (a) => { await lab.idle(); return lab.analyze(a ?? {}); },
    'lab.runs': (a) => lab.runs(a?.limit ?? 20),
    'lab.getRun': (a) => lab.getRun(a.id),
    'lab.clear': () => lab.clearData(),
    'forecast.now': (a) => forecast.now(a.asset),
    'forecast.score': () => forecast.score(),
    'forecast.retrain': async () => { await forecast.retrain(new Date(ctx.provider.nowSec() * 1000).toISOString().slice(0, 10)); return forecast.score(); },
    'verdict.report': () => verdict.report(),
    'verdict.apply': () => verdict.apply(),
    'tournament.status': () => tournament.status(),
    'tournament.setConfig': (a) => tournament.setConfig(a),
    'pretrained.status': () => pretrained.status(),
    'pretrained.labTest': (a) => pretrained.labTest(a ?? {}),
    'pretrained.evaluate': () => pretrained.evaluate(),
    'collector.status': () => recorder.status(),
    'collector.setConfig': (a) => { recorder.setConfig(a); return recorder.status(); },
    'paper.summary': () => paper.summary(),
    'paper.deposit': (a) => paper.deposit(a.amount),
    'paper.withdraw': (a) => paper.withdraw(a.amount),
    'paper.reset': (a) => paper.reset(a.amount),
    'paper.buy': (a) => track(paper.buy(a.asset, a.interval, a.side, a.amount)),
    'paper.followPoly': async (a) => {
      const live = await updown.live(a.asset, a.interval, 0, Number(forward.config().min_edge));
      const rec = live.current?.prediction?.recommendation;
      if (!rec || rec.action === 'none') throw new Error(`POLY recomienda NO OPERAR ahora${rec ? `: ${rec.reason}` : ''}`);
      return paper.buy(a.asset, a.interval, rec.action === 'up' ? 'Up' : 'Down', a.amount, { origin: 'manual', p_up: live.current?.prediction?.output?.p_up });
    },
    'paper.sell': (a) => track(paper.sell(a.id)),
    'paper.positions': (a) => paper.positions(a ?? {}),
    'paper.movements': (a) => paper.movements(a?.limit ?? 50),
    'paper.live': async (a) => {
      const open = paper.positions({ status: 'abiertas', pair: `${a.asset}:${a.interval}` });
      if (!open.length) return [];
      const toks = [...new Set(open.map((p) => p.token_id))];
      try {
        const raw = (await ctx.provider.getBooks(toks)) as Record<string, unknown>[];
        const books = raw.map((b) => normalizeBook(b, String(b.asset_id ?? ''), ctx.now().toISOString(), 'clob'));
        return paper.markToMarket(open, books);
      } catch {
        return paper.markToMarket(open, []);
      }
    },
    'ud.build': (a) => track(updown.buildDataset(a)),
    'trades.suggestResolutions': () => track(journal.suggestResolutions()),
    'trades.applyResolutions': (a) => journal.applyResolutions(a.items),
    'settings.get': () => data.getSettings(),
    'settings.set': (a) => data.setSetting(a.key, a.value),
    'cache.stats': () => markets.cache.stats(),
    'cache.clear': () => markets.cache.clear(),
    'updates.status': () => updates.get(),
    'updates.check': () => updates.check(),
    'dashboard.summary': () => {
      const wl = markets.watchlist();
      const analyses = journal.listAnalyses(8);
      return {
        watchlist: wl,
        recent_analyses: analyses,
        counts: data.counts(),
        metrics: journal.metrics(),
        data_status: { source: ctx.provider.source, ...status, cache: markets.cache.stats() },
      };
    },
  };

  return {
    ctx, markets, journal, backtest, updown, forward, pilot, live, lab, recorder, forecast, pretrained, tournament, verdict, paper, data, updates, status, handlers,
    /** Un paso del programador: marcador/medición y piloto de prueba en paralelo (cada uno con su propio cerrojo). */
    async tick() {
      forecast.tick();
      const [fw, pl, rc, tn] = await Promise.all([
        forward.tick(), pilot.tick(),
        recorder.tick().catch((e) => { ctx.log('warn', `recolector: ${(e as Error).message}`); return { recorded: 0, resolved: 0 }; }),
        tournament.tick().catch((e) => { ctx.log('warn', `torneo: ${(e as Error).message}`); return { bought: 0, resolved: 0 }; }),
      ]);
      // La liquidación ocurre en forward.tick (en paralelo): se copia al registro del piloto al terminar ambos.
      return { ...fw, pilot: { ...pl, synced: pl.synced + pilot.sync() }, recorder: rc, tournament: tn };
    },
    setProvider(p: MarketProvider) {
      ctx.provider = shareProvider(p);
      markets.lastViews.clear();
    },
    async dispatch(method: string, args: unknown) {
      const h = handlers[method];
      if (!h) throw new Error(`Método no soportado: ${method}`);
      return h(args);
    },
  };
}

export type Core = ReturnType<typeof createCore>;
