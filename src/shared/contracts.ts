/**
 * Contratos de datos compartidos — versión 1.7.0 (ver docs/CONTRATOS.md).
 * Reglas:
 *  - Fechas: ISO 8601 en UTC con sufijo Z (`*_utc`).
 *  - Importes y precios finales: string decimal (nunca float binario). Moneda: USDC.
 *  - Precios: string decimal en [0, 1] = USDC por participación.
 *  - Campos opcionales (`?`) ausentes significan "la fuente no lo facilitó", nunca 0.
 */
export const CONTRACT_VERSION = '1.7.0';

export type DecimalString = string;
export type IsoUtc = string;

export type DataSource = 'gamma-api' | 'clob' | 'data-api' | 'fixture-simulado' | 'manual';

export type QualityFlag =
  | 'simulated_fixture'
  | 'stale'
  | 'missing_prices'
  | 'missing_book'
  | 'crossed_book'
  | 'outcome_token_mismatch'
  | 'price_sum_off'
  | 'closed'
  | 'not_accepting_orders'
  | 'no_rules'
  | 'rules_changed'
  | 'fee_unknown'
  | 'from_cache';

export type MarketStatus = 'open' | 'closed' | 'resolved' | 'archived' | 'unknown';

export interface OutcomeQuote {
  outcome_token_id: string;
  outcome_label: string;
  /** Precio indicativo de Gamma (outcomePrices). NO es ejecutable. */
  indicative_price?: DecimalString;
  bid?: DecimalString;
  ask?: DecimalString;
  mid?: DecimalString;
  last?: DecimalString;
  /** Profundidad total (participaciones) en el lado ask del libro, si se obtuvo libro. */
  available_depth?: DecimalString;
}

export interface FeeInfo {
  /** verified: obtenida de la fuente y con fórmula documentada; unknown: no verificable. */
  status: 'verified' | 'unknown';
  fees_enabled?: boolean;
  rate?: DecimalString;
  exponent?: number;
  taker_only?: boolean;
  note: string;
}

export interface MarketSnapshot {
  snapshot_id: string;
  event_id: string;
  event_title?: string;
  market_id: string;
  condition_id?: string;
  /** Token del resultado al que se refieren bid/ask/mid/last. */
  outcome_token_id: string;
  outcome_label: string;
  question: string;
  status: MarketStatus;
  rules_text?: string;
  rules_source_url?: string;
  resolution_source?: string;
  close_at_utc?: IsoUtc;
  captured_at_utc: IsoUtc;
  source: DataSource;
  bid?: DecimalString;
  ask?: DecimalString;
  mid?: DecimalString;
  last?: DecimalString;
  available_depth?: DecimalString;
  currency?: 'USDC';
  quality_flags: QualityFlag[];
}

export interface BookLevel {
  price: DecimalString;
  size: DecimalString;
}

export interface OrderBook {
  token_id: string;
  /** Ordenados de mejor a peor: bids desc, asks asc (normalizado por POLY). */
  bids: BookLevel[];
  asks: BookLevel[];
  tick_size?: DecimalString;
  min_order_size?: DecimalString;
  source_timestamp_ms?: string;
  captured_at_utc: IsoUtc;
  source: DataSource;
}

export interface MarketDetail {
  event_id: string;
  event_title: string;
  event_slug?: string;
  market_id: string;
  market_slug?: string;
  condition_id?: string;
  question: string;
  description?: string;
  resolution_source?: string;
  category?: string;
  tags: string[];
  status: MarketStatus;
  active?: boolean;
  closed?: boolean;
  accepting_orders?: boolean;
  close_at_utc?: IsoUtc;
  url?: string;
  volume?: DecimalString;
  volume_24h?: DecimalString;
  liquidity?: DecimalString;
  spread?: DecimalString;
  outcomes: OutcomeQuote[];
  fee: FeeInfo;
  clarifications: { content: string; created_at_utc?: IsoUtc; state?: string }[];
  captured_at_utc: IsoUtc;
  updated_at_utc?: IsoUtc;
  source: DataSource;
  quality_flags: QualityFlag[];
  /** Marca de resolución sugerida por la API (outcomePrices 1/0 en mercado cerrado). Requiere confirmación humana. */
  suggested_resolution?: { winner_token_id: string; basis: string };
}

export interface EventSummary {
  event_id: string;
  title: string;
  slug?: string;
  category?: string;
  tags: string[];
  status: MarketStatus;
  close_at_utc?: IsoUtc;
  volume?: DecimalString;
  volume_24h?: DecimalString;
  liquidity?: DecimalString;
  markets: {
    market_id: string;
    question: string;
    status: MarketStatus;
    outcomes: { label: string; token_id?: string; indicative_price?: DecimalString }[];
  }[];
}

export interface EventPage {
  items: EventSummary[];
  next_cursor?: string;
  captured_at_utc: IsoUtc;
  source: DataSource;
  from_cache: boolean;
  cache_expires_at_utc?: IsoUtc;
}

export interface PricePoint {
  /** Inicio del bucket (segundos epoch UTC). */
  t: number;
  price: number;
  /** Duración del bucket; el dato se considera disponible en t + resolution_seconds (0 = observado en t). */
  resolution_seconds: number;
}

export interface PriceHistory {
  token_id: string;
  interval: string;
  points: PricePoint[];
  captured_at_utc: IsoUtc;
  source: DataSource;
  note?: string;
}

export type PricingBasis = 'orderbook_walk' | 'best_ask' | 'indicative' | 'manual';

export interface AnalysisInput {
  snapshot_id: string;
  market_id: string;
  selected_outcome_token_id: string;
  selected_outcome_label: string;
  /** Probabilidad propia de que el resultado seleccionado ocurra, [0,1]. */
  user_probability: DecimalString;
  /** Coste en USDC destinado a comprar participaciones (sin comisión). */
  hypothetical_stake: DecimalString;
  pricing_basis: PricingBasis;
  manual_price?: DecimalString;
  /** Tasa de comisión introducida por el usuario si la de la fuente es desconocida. */
  fee_assumption?: DecimalString;
  /** Deslizamiento en puntos de precio (p.ej. 0.01) para bases sin libro. */
  slippage_assumption?: DecimalString;
  thesis: string;
  assumptions: string;
  created_at_utc: IsoUtc;
}

export interface AnalysisResult {
  input_id: string;
  pricing_basis: PricingBasis;
  effective_price?: DecimalString;
  shares?: DecimalString;
  stake_filled?: DecimalString;
  fee?: DecimalString;
  fee_status: 'verified' | 'user_input' | 'unknown';
  total_cost?: DecimalString;
  max_loss?: DecimalString;
  net_win?: DecimalString;
  expected_value?: DecimalString;
  roi?: DecimalString;
  expected_roi?: DecimalString;
  breakeven_probability?: DecimalString;
  edge?: DecimalString;
  warnings: string[];
  formulas: { name: string; formula: string; value?: string }[];
  formula_version: string;
}

export type TradeState = 'propuesta' | 'simulada' | 'cerrada' | 'resuelta';

export interface BacktestRunSummary {
  run_id: string;
  strategy_version: string;
  strategy_hash: string;
  dataset_version: string;
  engine_version: string;
  app_version: string;
  decision_time_rule: string;
  entry_price_basis: string;
  fees: string;
  slippage: string;
  seed: number;
  sample_count: number;
  excluded_count: number;
  result_hash: string;
  limitations: string[];
  created_at_utc: IsoUtc;
}

export type UpdateState = 'idle' | 'sin_canal' | 'al_dia' | 'hay_nueva' | 'descargando' | 'lista' | 'error';

export interface UpdateStatus {
  state: UpdateState;
  message: string;
  current_version: string;
  available_version?: string;
  checked_at_utc?: IsoUtc;
}

/** Instalador local encontrado (vista rápida, sin hash). */
export interface InstallerCandidate {
  path: string;
  file_name: string;
  folder: string;
  size_bytes: number;
  modified_utc: IsoUtc;
  version: string | null;
  is_poly: boolean;
  comparison: 'nueva' | 'igual' | 'anterior' | 'desconocida';
}

/** Instalador local inspeccionado (recursos PE + SHA-256). */
export interface InstallerInfo extends InstallerCandidate {
  product_name: string | null;
  product_version: string | null;
  file_version: string | null;
  current_version: string;
  sha256: string;
  sums_file: string | null;
  sums_expected: string | null;
  sums_match: boolean | null;
  signed: false;
  problems: string[];
  can_install: boolean;
}

export interface AppInfo {
  version: string;
  build_date_utc: string;
  engine_version: string;
  formula_version: string;
  contract_version: string;
  schema_version: number;
  data_dir: string;
  db_path: string;
  demo_mode: boolean;
  electron: string;
  platform: string;
}
