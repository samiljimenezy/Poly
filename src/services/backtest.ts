import { buildDatasetMarket } from '../backtest/dataset';
import { datasetHash, describeDecision, ENGINE_VERSION, runBacktest, strategyHash, validateStrategy, type Dataset, type DatasetMarket, type Strategy } from '../backtest/engine';
import { FixtureProvider } from '../connectors/fixtures';
import type { BacktestRunSummary } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';

type Raw = Record<string, unknown>;

export interface BuildDatasetRequest {
  name: string;
  end_date_min?: string;
  end_date_max?: string;
  limit: number;
  simulated?: boolean;
}

export class BacktestService {
  constructor(private ctx: ServiceContext) {}

  listDatasets() {
    return this.ctx.db.all('SELECT id, name, source, content_hash, market_count, created_at_utc FROM datasets ORDER BY created_at_utc DESC');
  }

  private dataset(id: string): Dataset {
    const r = this.ctx.db.get<{ payload: string }>('SELECT payload FROM datasets WHERE id = ?', [id]);
    if (!r) throw new Error('Dataset no encontrado');
    return JSON.parse(r.payload) as Dataset;
  }

  /**
   * Construye un dataset temporal: mercados cerrados + histórico de precios de CADA token
   * (no se deriva NO = 1 − YES). Las reglas se capturan ahora: se registra como limitación.
   */
  async buildDataset(req: BuildDatasetRequest, progress?: (done: number, total: number) => void) {
    const provider = req.simulated ? new FixtureProvider() : this.ctx.provider;
    const capturedAt = nowIso(this.ctx);
    const raws = await provider.listClosedMarkets({ end_date_min: req.end_date_min, end_date_max: req.end_date_max, limit: Math.min(Math.max(req.limit, 1), 300) });
    const markets: DatasetMarket[] = [];
    const skipped: { market_id: string; reason: string }[] = [];
    let i = 0;
    for (const m of raws) {
      i++;
      progress?.(i, raws.length);
      const toks = (() => {
        try {
          const v = (m as Raw).clobTokenIds ?? (m as Raw).positionIds;
          return (typeof v === 'string' ? JSON.parse(v) : v) as string[] | undefined;
        } catch {
          return undefined;
        }
      })();
      const hist = new Map<string, Raw>();
      if (toks && toks.length <= 4) {
        for (const t of toks) {
          try {
            hist.set(String(t), (await provider.getPriceHistory(String(t), 'max', 43200)) as Raw);
          } catch (e) {
            this.ctx.log('warn', `Histórico no disponible para token ${t}: ${(e as Error).message}`);
          }
        }
      }
      const dm = buildDatasetMarket(m as Raw, hist, capturedAt);
      if ('reason' in dm) skipped.push(dm);
      else markets.push(dm);
    }
    const ds: Dataset = {
      name: req.name.trim() || `Dataset ${capturedAt.slice(0, 10)}`,
      source: provider.source === 'fixture-simulado' ? 'fixture-simulado' : 'api-publica',
      created_at_utc: capturedAt,
      notes: [
        `Construido con ${provider.source} el ${capturedAt}.`,
        'Histórico: data-api /v2/prices-history interval=max, buckets de 12 h; disponibilidad = inicio de bucket + duración.',
        'Texto de reglas capturado en la fecha de construcción, no histórico.',
        ...(skipped.length ? [`${skipped.length} mercado(s) omitidos al construir: ${[...new Set(skipped.map((s) => s.reason))].join('; ')}.`] : []),
      ],
      markets,
    };
    const id = this.ctx.newId();
    this.ctx.db.run('INSERT INTO datasets(id, name, source, content_hash, market_count, payload, created_at_utc) VALUES (?,?,?,?,?,?,?)', [
      id, ds.name, ds.source, datasetHash(ds), markets.length, JSON.stringify(ds), capturedAt,
    ]);
    return { id, market_count: markets.length, skipped };
  }

  deleteDataset(id: string) {
    this.ctx.db.tx(() => {
      this.ctx.db.raw.run('DELETE FROM backtest_runs WHERE dataset_id = ?', [id]);
      this.ctx.db.raw.run('DELETE FROM datasets WHERE id = ?', [id]);
    });
  }

  run(datasetId: string, strategy: Strategy) {
    const errs = validateStrategy(strategy);
    if (errs.length) throw new Error(errs.join(' '));
    const ds = this.dataset(datasetId);
    const report = runBacktest(ds, strategy);
    const id = this.ctx.newId();
    const now = nowIso(this.ctx);
    const summary: BacktestRunSummary = {
      run_id: id,
      strategy_version: `${strategy.name} v${strategy.version}`,
      strategy_hash: report.strategy_hash,
      dataset_version: report.dataset_hash,
      engine_version: ENGINE_VERSION,
      app_version: this.ctx.appVersion,
      decision_time_rule: describeDecision(strategy.decision),
      entry_price_basis: 'último precio histórico disponible + deslizamiento declarado (APROXIMADO)',
      fees: `tasa ${strategy.costs.fee_rate} × p × (1 − p)`,
      slippage: `${strategy.costs.slippage} puntos de precio`,
      seed: strategy.seed,
      sample_count: report.coverage.traded,
      excluded_count: report.coverage.excluded,
      result_hash: report.result_hash,
      limitations: report.limitations,
      created_at_utc: now,
    };
    this.ctx.db.run('INSERT INTO backtest_runs(id, dataset_id, strategy, strategy_hash, summary, report, result_hash, created_at_utc) VALUES (?,?,?,?,?,?,?,?)', [
      id, datasetId, JSON.stringify(strategy), strategyHash(strategy), JSON.stringify(summary), JSON.stringify(report), report.result_hash, now,
    ]);
    return { id, summary, report };
  }

  listRuns() {
    return this.ctx.db.all<{ id: string; dataset_id: string; summary: string; created_at_utc: string }>('SELECT id, dataset_id, summary, created_at_utc FROM backtest_runs ORDER BY created_at_utc DESC')
      .map((r) => ({ id: r.id, dataset_id: r.dataset_id, created_at_utc: r.created_at_utc, summary: JSON.parse(r.summary) as BacktestRunSummary }));
  }

  getRun(id: string) {
    const r = this.ctx.db.get<{ strategy: string; summary: string; report: string; dataset_id: string }>('SELECT * FROM backtest_runs WHERE id = ?', [id]);
    if (!r) throw new Error('Corrida no encontrada');
    return { id, dataset_id: r.dataset_id, strategy: JSON.parse(r.strategy) as Strategy, summary: JSON.parse(r.summary) as BacktestRunSummary, report: JSON.parse(r.report) };
  }

  /** Reproduce una corrida guardada con el mismo dataset y compara hashes. */
  reproduce(id: string) {
    const prev = this.getRun(id);
    const report = runBacktest(this.dataset(prev.dataset_id), prev.strategy);
    return { identical: report.result_hash === prev.summary.result_hash, original_hash: prev.summary.result_hash, new_hash: report.result_hash, engine_version: ENGINE_VERSION, original_engine: prev.summary.engine_version };
  }
}
