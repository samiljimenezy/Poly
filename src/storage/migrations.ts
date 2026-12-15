/**
 * Migraciones del esquema SQLite. NUNCA editar una migración ya publicada: añadir una nueva.
 * Cada cambio se documenta en docs/DECISIONES.md (sección "Esquema").
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'esquema_inicial_v1',
    sql: `
CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE http_cache (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at_utc TEXT NOT NULL,
  expires_at_utc TEXT NOT NULL
);
CREATE TABLE watchlist (
  market_id TEXT PRIMARY KEY,
  event_id TEXT,
  question TEXT NOT NULL,
  added_at_utc TEXT NOT NULL
);
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) <= 20000),
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX idx_notes_market ON notes(market_id);
CREATE TABLE market_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  captured_at_utc TEXT NOT NULL,
  source TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX idx_msnap_market ON market_snapshots(market_id, captured_at_utc);
CREATE TABLE rules_snapshots (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  captured_at_utc TEXT NOT NULL,
  source_url TEXT,
  text TEXT NOT NULL,
  resolution_source TEXT,
  clarifications TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL
);
CREATE INDEX idx_rsnap_market ON rules_snapshots(market_id, captured_at_utc);
CREATE TABLE rules_interpretations (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  rules_snapshot_id TEXT NOT NULL REFERENCES rules_snapshots(id),
  origin TEXT NOT NULL CHECK (origin IN ('manual','auto')),
  status TEXT NOT NULL CHECK (status IN ('borrador','confirmada')),
  yes_condition TEXT NOT NULL DEFAULT '',
  no_condition TEXT NOT NULL DEFAULT '',
  exact_condition TEXT NOT NULL DEFAULT '',
  primary_source TEXT NOT NULL DEFAULT '',
  close_rule TEXT NOT NULL DEFAULT '',
  ambiguities TEXT NOT NULL DEFAULT '',
  cancellation TEXT NOT NULL DEFAULT '',
  special_cases TEXT NOT NULL DEFAULT '',
  passages TEXT NOT NULL DEFAULT '[]',
  reviewed_at_utc TEXT,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX idx_rint_market ON rules_interpretations(market_id);
CREATE TABLE analyses (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  event_id TEXT,
  question TEXT NOT NULL,
  outcome_token_id TEXT NOT NULL,
  outcome_label TEXT NOT NULL,
  market_snapshot_id TEXT NOT NULL REFERENCES market_snapshots(snapshot_id),
  rules_snapshot_id TEXT REFERENCES rules_snapshots(id),
  user_probability TEXT NOT NULL,
  stake TEXT NOT NULL,
  effective_price TEXT,
  input TEXT NOT NULL,
  result TEXT NOT NULL,
  thesis TEXT NOT NULL DEFAULT '',
  assumptions TEXT NOT NULL DEFAULT '',
  data_source TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX idx_analyses_market ON analyses(market_id);
CREATE TABLE paper_trades (
  id TEXT PRIMARY KEY,
  analysis_id TEXT NOT NULL REFERENCES analyses(id),
  market_id TEXT NOT NULL,
  outcome_token_id TEXT NOT NULL,
  outcome_label TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('propuesta','simulada','cerrada','resuelta')),
  entry_price TEXT,
  shares TEXT,
  entry_fee TEXT,
  entry_cost TEXT,
  entered_at_utc TEXT,
  exit_price TEXT,
  exit_fee TEXT,
  exited_at_utc TEXT,
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('gana','pierde','50-50','cancelado')),
  resolved_at_utc TEXT,
  payout TEXT,
  pnl TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX idx_trades_state ON paper_trades(state);
CREATE TABLE resolutions (
  market_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('token','50-50','cancelado')),
  winner_token_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual','api-confirmada')),
  resolved_at_utc TEXT,
  recorded_at_utc TEXT NOT NULL,
  CHECK ((kind = 'token' AND winner_token_id IS NOT NULL) OR (kind <> 'token'))
);
CREATE TABLE datasets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  market_count INTEGER NOT NULL,
  payload TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);
CREATE TABLE backtest_runs (
  id TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL REFERENCES datasets(id),
  strategy TEXT NOT NULL,
  strategy_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  report TEXT NOT NULL,
  result_hash TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'watchlist_fijados',
    sql: `
ALTER TABLE watchlist ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
CREATE INDEX idx_watchlist_pinned ON watchlist(pinned DESC, added_at_utc DESC);
`,
  },
  {
    version: 3,
    name: 'predicciones_updown',
    sql: `
CREATE TABLE updown_predictions (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  source TEXT NOT NULL,
  asset TEXT NOT NULL,
  interval TEXT NOT NULL,
  market_id TEXT NOT NULL,
  window_start_utc TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  decided_at_utc TEXT NOT NULL,
  seconds_before_close INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  price_to_beat REAL NOT NULL,
  ptb_source TEXT NOT NULL,
  price_used REAL NOT NULL,
  price_time_utc TEXT NOT NULL,
  sigma REAL NOT NULL,
  p_up REAL NOT NULL CHECK (p_up >= 0 AND p_up <= 1),
  market_p_up REAL CHECK (market_p_up IS NULL OR (market_p_up >= 0 AND market_p_up <= 1)),
  up_ask TEXT,
  down_ask TEXT,
  fee_rate TEXT NOT NULL,
  fee_status TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('up','down','none')),
  ev_per_share REAL,
  min_edge TEXT NOT NULL,
  stake TEXT NOT NULL,
  entry_price TEXT,
  shares TEXT,
  cost TEXT,
  status TEXT NOT NULL CHECK (status IN ('pendiente','resuelta','sin_resolucion')),
  winner TEXT CHECK (winner IS NULL OR winner IN ('Up','Down')),
  pnl TEXT,
  resolved_at_utc TEXT,
  inputs TEXT NOT NULL,
  UNIQUE (slug, source)
);
CREATE INDEX idx_pred_status ON updown_predictions(status, window_end_utc);
CREATE INDEX idx_pred_pair ON updown_predictions(source, asset, interval, window_end_utc);
`,
  },
  {
    version: 4,
    name: 'cuenta_ficticia',
    sql: `
CREATE TABLE paper_accounts (
  source TEXT PRIMARY KEY,
  balance TEXT NOT NULL,
  initial_balance TEXT NOT NULL,
  net_deposits TEXT NOT NULL DEFAULT '0',
  reset_at_utc TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE TABLE paper_ledger (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  ts_utc TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('apertura','deposito','retiro','reinicio','compra','cobro','venta')),
  amount TEXT NOT NULL,
  balance_after TEXT NOT NULL,
  ref_id TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_ledger_source ON paper_ledger(source, ts_utc);
CREATE TABLE paper_positions (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('manual','poly-auto')),
  prediction_id TEXT,
  slug TEXT NOT NULL,
  asset TEXT NOT NULL,
  interval TEXT NOT NULL,
  market_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('Up','Down')),
  token_id TEXT NOT NULL,
  window_start_utc TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  opened_at_utc TEXT NOT NULL,
  stake TEXT NOT NULL,
  shares TEXT NOT NULL,
  avg_price TEXT NOT NULL,
  fee TEXT NOT NULL,
  fee_rate TEXT NOT NULL,
  cost TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('abierta','ganada','perdida','vendida','sin_resolucion')),
  payout TEXT,
  pnl TEXT,
  closed_at_utc TEXT,
  p_up_at_entry REAL,
  epoch INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_pos_status ON paper_positions(source, status, window_end_utc);
`,
  },
  {
    version: 5,
    name: 'modo_medicion',
    sql: `
CREATE TABLE measure_runs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  started_at_utc TEXT NOT NULL,
  ended_at_utc TEXT,
  end_reason TEXT,
  model_version TEXT NOT NULL,
  config TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_measure_active ON measure_runs(source) WHERE ended_at_utc IS NULL;
CREATE TABLE measure_checks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES measure_runs(id),
  slug TEXT NOT NULL,
  asset TEXT NOT NULL,
  interval TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  checkpoint INTEGER NOT NULL,
  seconds_left INTEGER NOT NULL,
  checked_at_utc TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  p_up REAL NOT NULL,
  market_p_up REAL,
  expected_move_bps REAL,
  move_bps REAL,
  basis_bps REAL,
  agitation REAL,
  fee_rate TEXT NOT NULL,
  up_bid TEXT, up_bid_size TEXT, up_ask TEXT, up_ask_size TEXT,
  down_bid TEXT, down_bid_size TEXT, down_ask TEXT, down_ask_size TEXT,
  up_cost TEXT, down_cost TEXT,
  delayed_status TEXT NOT NULL CHECK (delayed_status IN ('pendiente','ok','fallo')),
  up_cost_delayed TEXT, down_cost_delayed TEXT,
  status TEXT NOT NULL CHECK (status IN ('pendiente','resuelta','sin_resolucion')),
  winner TEXT CHECK (winner IS NULL OR winner IN ('Up','Down')),
  UNIQUE (run_id, slug, checkpoint)
);
CREATE INDEX idx_measure_status ON measure_checks(status, window_end_utc);
`,
  },
  {
    version: 6,
    name: 'piloto_de_prueba',
    sql: `
CREATE TABLE pilot_decisions (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  asset TEXT NOT NULL,
  interval TEXT NOT NULL,
  window_seconds INTEGER NOT NULL,
  slug TEXT NOT NULL,
  market_id TEXT,
  window_start_utc TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  scheduled_decision_utc TEXT NOT NULL,
  decided_at_utc TEXT NOT NULL,
  seconds_before_close INTEGER NOT NULL,
  config TEXT NOT NULL,
  balance_before TEXT,
  percent INTEGER NOT NULL,
  requested_amount TEXT,
  used_amount TEXT,
  stake_filled TEXT,
  fee TEXT,
  fee_rate TEXT,
  shares TEXT,
  avg_price TEXT,
  best_ask TEXT,
  book_levels TEXT,
  p_up REAL,
  p_down REAL,
  side TEXT CHECK (side IS NULL OR side IN ('Up','Down')),
  side_reason TEXT NOT NULL DEFAULT '',
  analyzer_action TEXT CHECK (analyzer_action IS NULL OR analyzer_action IN ('up','down','none')),
  analyzer_reason TEXT,
  analyzer_ev REAL,
  market_p_up REAL,
  price_to_beat REAL,
  price_used REAL,
  ptb_source TEXT,
  model_version TEXT,
  position_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('sin_compra','abierta','ganada','perdida','vendida','sin_resolucion')),
  reason TEXT NOT NULL DEFAULT '',
  error TEXT,
  winner TEXT CHECK (winner IS NULL OR winner IN ('Up','Down')),
  payout TEXT,
  pnl TEXT,
  resolved_at_utc TEXT,
  last_check_utc TEXT,
  check_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (source, slug)
);
CREATE INDEX idx_pilot_time ON pilot_decisions(source, window_start_utc);
CREATE INDEX idx_pilot_status ON pilot_decisions(status, window_end_utc);
`,
  },
  {
    version: 7,
    name: 'piloto_tipo_de_compra',
    sql: `
ALTER TABLE pilot_decisions ADD COLUMN fill_mode TEXT CHECK (fill_mode IS NULL OR fill_mode IN ('libro','parcial','supuesto'));
UPDATE pilot_decisions SET fill_mode = CASE WHEN reason LIKE '%Compra parcial%' THEN 'parcial' ELSE 'libro' END WHERE position_id IS NOT NULL;
`,
  },
  {
    version: 8,
    name: 'laboratorio_y_modelos',
    sql: `
CREATE TABLE lab_runs (
  id TEXT PRIMARY KEY,
  created_at_utc TEXT NOT NULL,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  config TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('verde','rojo','gris')),
  summary TEXT NOT NULL,
  app_version TEXT
);
CREATE INDEX idx_lab_runs_time ON lab_runs(data_mode, created_at_utc);
CREATE TABLE models (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  created_at_utc TEXT NOT NULL,
  trained_from TEXT,
  trained_to TEXT,
  rows INTEGER NOT NULL DEFAULT 0,
  params TEXT NOT NULL,
  metrics TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  source TEXT
);
CREATE INDEX idx_models_active ON models(kind, data_mode, active);
`,
  },
  {
    version: 9,
    name: 'recolector_en_vivo',
    sql: `
CREATE TABLE signal_pending (
  id TEXT PRIMARY KEY,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  asset TEXT NOT NULL,
  slug TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  seconds_left INTEGER NOT NULL,
  created_at_utc TEXT NOT NULL,
  last_check_utc TEXT,
  row TEXT NOT NULL,
  UNIQUE (data_mode, asset, window_start, seconds_left)
);
CREATE INDEX idx_signal_pending_window ON signal_pending(data_mode, window_start);
`,
  },
  {
    version: 10,
    name: 'torneo_de_pilotos',
    sql: `
CREATE TABLE tournament_trades (
  id TEXT PRIMARY KEY,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  pilot TEXT NOT NULL CHECK (pilot IN ('A','B','C','D','E')),
  asset TEXT NOT NULL,
  slug TEXT NOT NULL,
  window_start_utc TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  decided_at_utc TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('Up','Down')),
  token_id TEXT,
  avg_price TEXT NOT NULL,
  shares TEXT NOT NULL,
  cost TEXT NOT NULL,
  fee TEXT NOT NULL,
  p_used REAL NOT NULL,
  edge_pts REAL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('abierta','ganada','perdida','sin_resolucion')),
  payout TEXT,
  pnl TEXT,
  resolved_at_utc TEXT,
  UNIQUE (data_mode, pilot, slug)
);
CREATE INDEX idx_tournament_time ON tournament_trades(data_mode, pilot, decided_at_utc);
CREATE TABLE arb_events (
  id TEXT PRIMARY KEY,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('simulado','real')),
  asset TEXT NOT NULL,
  slug TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  end_utc TEXT,
  best_cost REAL NOT NULL
);
CREATE INDEX idx_arb_time ON arb_events(data_mode, start_utc);
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
