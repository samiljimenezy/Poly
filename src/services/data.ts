/** Exportación/importación de datos propios (sin secretos) y ajustes. */
import { LATEST_SCHEMA_VERSION } from '../storage/migrations';
import type { ServiceContext } from './context';
import { nowIso } from './context';

export const EXPORT_TABLES = ['watchlist', 'notes', 'market_snapshots', 'rules_snapshots', 'rules_interpretations', 'analyses', 'paper_trades', 'resolutions', 'datasets', 'backtest_runs', 'updown_predictions', 'paper_accounts', 'paper_ledger', 'paper_positions', 'measure_runs', 'measure_checks', 'pilot_decisions', 'lab_runs', 'models', 'signal_pending', 'tournament_trades', 'arb_events', 'settings'] as const;
// Orden de inserción respetando claves foráneas.
const IMPORT_ORDER = ['settings', 'watchlist', 'notes', 'market_snapshots', 'rules_snapshots', 'rules_interpretations', 'analyses', 'paper_trades', 'resolutions', 'datasets', 'backtest_runs', 'updown_predictions', 'paper_accounts', 'paper_ledger', 'paper_positions', 'measure_runs', 'measure_checks', 'pilot_decisions', 'lab_runs', 'models', 'signal_pending', 'tournament_trades', 'arb_events'] as const;

export interface ExportBundle {
  format: 'poly-export';
  schema_version: number;
  app_version: string;
  exported_at_utc: string;
  tables: Record<string, Record<string, unknown>[]>;
}

export class DataService {
  constructor(private ctx: ServiceContext) {}

  exportAll(): ExportBundle {
    const tables: ExportBundle['tables'] = {};
    for (const t of EXPORT_TABLES) tables[t] = this.ctx.db.all(`SELECT * FROM ${t}`);
    return { format: 'poly-export', schema_version: this.ctx.db.schemaVersion(), app_version: this.ctx.appVersion, exported_at_utc: nowIso(this.ctx), tables };
  }

  csv(kind: 'analyses' | 'trades' | 'measure' | 'tournament'): string {
    const rows = kind === 'tournament'
      ? this.ctx.db.all<Record<string, unknown>>('SELECT data_mode, pilot, asset, slug, window_start_utc, decided_at_utc, side, avg_price, shares, cost, fee, p_used, edge_pts, status, payout, pnl, resolved_at_utc, reason FROM tournament_trades ORDER BY decided_at_utc')
      : kind === 'measure'
      ? this.ctx.db.all<Record<string, unknown>>('SELECT r.source, r.model_version, c.* FROM measure_checks c JOIN measure_runs r ON r.id = c.run_id ORDER BY c.checked_at_utc')
      : kind === 'analyses'
      ? this.ctx.db.all<Record<string, unknown>>('SELECT id, created_at_utc, market_id, question, outcome_label, user_probability, stake, effective_price, data_source, thesis FROM analyses ORDER BY created_at_utc')
      : this.ctx.db.all<Record<string, unknown>>('SELECT id, analysis_id, market_id, outcome_label, state, entry_price, shares, entry_fee, entry_cost, exit_price, exit_fee, resolution, payout, pnl, created_at_utc, updated_at_utc FROM paper_trades ORDER BY created_at_utc');
    if (!rows.length) return '';
    const cols = Object.keys(rows[0]!);
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      // Evita inyección de fórmulas al abrir en hojas de cálculo.
      const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
      return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  }

  validateBundle(b: unknown): ExportBundle {
    const x = b as ExportBundle;
    if (!x || x.format !== 'poly-export' || typeof x.schema_version !== 'number' || typeof x.tables !== 'object') throw new Error('El archivo no es una exportación de POLY válida.');
    if (x.schema_version > LATEST_SCHEMA_VERSION) throw new Error(`La exportación usa esquema v${x.schema_version}, más nuevo que el de esta versión (v${LATEST_SCHEMA_VERSION}). Actualiza POLY.`);
    return x;
  }

  /** Reemplaza los datos personales por los del archivo (tras crear copia de seguridad). */
  importAll(b: ExportBundle) {
    const bundle = this.validateBundle(b);
    this.ctx.db.tx(() => {
      for (const t of [...IMPORT_ORDER].reverse()) this.ctx.db.raw.run(`DELETE FROM ${t}`);
      for (const t of IMPORT_ORDER) {
        const rows = bundle.tables[t] ?? [];
        const colsInfo = this.ctx.db.all<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name);
        for (const r of rows) {
          const cols = Object.keys(r).filter((c) => colsInfo.includes(c));
          if (!cols.length) continue;
          this.ctx.db.raw.run(`INSERT INTO ${t}(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => (r[c] ?? null) as string | number | null));
        }
      }
    });
    return Object.fromEntries(IMPORT_ORDER.map((t) => [t, (bundle.tables[t] ?? []).length]));
  }

  getSettings(): Record<string, string> {
    return Object.fromEntries(this.ctx.db.all<{ key: string; value: string }>('SELECT key, value FROM settings').map((r) => [r.key, r.value]));
  }

  setSetting(key: string, value: string) {
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [key, value]);
  }

  counts() {
    const c = (t: string) => Number(this.ctx.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)?.n ?? 0);
    return { watchlist: c('watchlist'), notes: c('notes'), analyses: c('analyses'), paper_trades: c('paper_trades'), rules_snapshots: c('rules_snapshots'), datasets: c('datasets'), backtest_runs: c('backtest_runs') };
  }
}
