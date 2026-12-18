/**
 * Contratos de datos compartidos — versión 1.12.0 (ver docs/CONTRATOS.md).
 * Reglas:
 *  - Fechas: ISO 8601 en UTC con sufijo Z (`*_utc`).
 *  - Importes y precios finales: string decimal (nunca float binario). Moneda: USDC.
 *  - Precios: string decimal en [0, 1] = USDC por participación.
 *  - Campos opcionales (`?`) ausentes significan "la fuente no lo facilitó", nunca 0.
 */
export const CONTRACT_VERSION = '1.19.0';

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

// ─── Piloto de prueba Up/Down 5 min (1.9.0) ──────────────────────────────────

export type PilotAsset = 'btc' | 'eth' | 'sol';

/** Configuración del piloto de prueba: una moneda, sólo ventanas de 5 minutos, dinero ficticio. */
export interface PilotConfig {
  enabled: boolean;
  asset: PilotAsset;
  /** % entero (1–100) del saldo disponible que se intenta usar en cada compra, comisión incluida. */
  percent: number;
  /** Segundos antes del cierre en que se decide y se compra (PILOT_MIN_SECONDS–PILOT_MAX_SECONDS). */
  decision_seconds: number;
  /**
   * Si nadie vende el lado elegido: `assume` = comprar igualmente a un precio supuesto pesimista (≥ 0,99), marcado;
   * `wait` = reintentar hasta 10 s antes del cierre y, si no aparece vendedor, no comprar.
   */
  no_seller: 'assume' | 'wait';
  /**
   * 1.13.0 — Estrategia: `siempre` = compra el lado más probable aunque no haya ventaja (sólo para probar);
   * `ventaja` = compra sólo si (probabilidad − precio real recorriendo el libro − comisión) ≥ `min_edge_pts` puntos
   * y el precio medio no supera `max_price`; si no, reintenta hasta el cierre y, si nunca aparece, no compra.
   */
  strategy: 'siempre' | 'ventaja' | 'pronostico';
  /** Ventaja mínima en puntos porcentuales (0–30). */
  min_edge_pts: number;
  /** Tope de precio medio por participación (0,50–0,99), string decimal. */
  max_price: string;
  /** Inicio (UTC) de la primera ventana en la que rige esta configuración. */
  effective_from_utc: IsoUtc;
  updated_at_utc: IsoUtc;
}

export type PilotStatusCode = 'sin_compra' | 'abierta' | 'ganada' | 'perdida' | 'vendida' | 'sin_resolucion';

/** Una decisión del piloto (una por ventana y fuente). Importes en string decimal; ausente = null, nunca 0. */
export interface PilotDecision {
  id: string;
  source: string;
  data_mode: 'simulado' | 'real';
  asset: PilotAsset;
  interval: '5m';
  window_seconds: number;
  slug: string;
  market_id: string | null;
  window_start_utc: IsoUtc;
  window_end_utc: IsoUtc;
  scheduled_decision_utc: IsoUtc;
  decided_at_utc: IsoUtc;
  seconds_before_close: number;
  /** JSON de la PilotConfig vigente en la decisión. */
  config: string;
  balance_before: DecimalString | null;
  percent: number;
  /** Presupuesto = saldo × % (comisión incluida). */
  requested_amount: DecimalString | null;
  /** Coste real total (participaciones + comisión). */
  used_amount: DecimalString | null;
  stake_filled: DecimalString | null;
  fee: DecimalString | null;
  fee_rate: DecimalString | null;
  shares: DecimalString | null;
  avg_price: DecimalString | null;
  best_ask: DecimalString | null;
  /** JSON [{price,size}] de los niveles del libro (asks) del lado elegido, hasta 10. */
  book_levels: string | null;
  p_up: number | null;
  p_down: number | null;
  side: 'Up' | 'Down' | null;
  side_reason: string;
  analyzer_action: 'up' | 'down' | 'none' | null;
  analyzer_reason: string | null;
  analyzer_ev: number | null;
  market_p_up: number | null;
  price_to_beat: number | null;
  price_used: number | null;
  ptb_source: string | null;
  model_version: string | null;
  position_id: string | null;
  /** Cómo se llenó la compra: `libro` (ofertas reales), `parcial` (el libro no alcanzaba), `supuesto` (nadie vendía: precio supuesto). */
  fill_mode: 'libro' | 'parcial' | 'supuesto' | null;
  status: PilotStatusCode;
  /** Explicación en lenguaje sencillo (por qué compró o por qué no). */
  reason: string;
  error: string | null;
  winner: 'Up' | 'Down' | null;
  payout: DecimalString | null;
  pnl: DecimalString | null;
  resolved_at_utc: IsoUtc | null;
  last_check_utc: IsoUtc | null;
  check_count: number;
}

/** Cuenta ficticia desglosada. `null` = no se puede valorar con datos actuales (nunca 0 inventado). */
export interface AccountView {
  source: string;
  data_mode: 'simulado' | 'real';
  since_utc: IsoUtc;
  contributed: DecimalString;
  available: DecimalString;
  committed: DecimalString;
  open_positions: number;
  /** Valor de venta estimado (bids actuales, comisión descontada) de las posiciones que sí se pueden valorar. */
  estimated_value: DecimalString | null;
  valued_positions: number;
  unvalued_positions: number;
  unvalued_cost: DecimalString;
  realized_pnl: DecimalString;
  unrealized_pnl: DecimalString | null;
  /** Realizado + no realizado (sólo de lo valorable). */
  total_pnl: DecimalString;
  total_return: DecimalString | null;
  /** true si el total incluye una estimación o si quedan posiciones sin valorar. */
  includes_estimate: boolean;
  closed: number;
  wins: number;
  losses: number;
  /** Posiciones antiguas (≤0.7.0) cerradas por supuesto «coste devuelto tras 3 h»: no son resultados reales. */
  legacy_assumed: number;
  valued_at_utc: IsoUtc;
}

// ─── Mercado en vivo (1.10.0) ────────────────────────────────────────────────

/** Origen del precio del subyacente. Sólo `chainlink` es el que usa Polymarket para resolver Up/Down. */
export type LivePriceSource = 'chainlink' | 'binance-rtds' | 'binance-rest' | 'simulado';

export interface LiveTick { t_ms: number; price: number; source: LivePriceSource }

export interface LiveBookSide {
  /** Mejor oferta de compra / venta (null = nadie). */
  bid: DecimalString | null;
  ask: DecimalString | null;
  /** Punto medio; si no hay ambos lados, null. */
  mid: DecimalString | null;
  /** Precio indicativo de Gamma (outcomePrices), por si el libro está vacío. */
  indicative: DecimalString | null;
  /** Hasta 8 niveles, asks de menor a mayor y bids de mayor a menor. */
  asks: { price: DecimalString; size: DecimalString }[];
  bids: { price: DecimalString; size: DecimalString }[];
}

export interface LiveSnapshot {
  asset: string;
  slug: string;
  question: string | null;
  window_start_sec: number;
  window_end_sec: number;
  now_sec: number;
  data_mode: 'simulado' | 'real';
  /** Precio a superar (Chainlink al inicio, publicado por Polymarket). null = aún no publicado. */
  price_to_beat: number | null;
  price: LiveTick | null;
  /** Fuente principal del precio y aviso si no es la de Polymarket. */
  price_source: LivePriceSource | null;
  price_note: string | null;
  /** Precio desde el inicio de la ventana (máx. ~600 puntos). */
  series: LiveTick[];
  /** Diferencia con el precio a superar (null si falta alguno). */
  diff: number | null;
  diff_pct: number | null;
  up: LiveBookSide | null;
  down: LiveBookSide | null;
  /** Probabilidad de Up según el mercado (punto medio de Up; si falta, indicativo). */
  market_p_up: number | null;
  books_at_utc: IsoUtc | null;
  /** 1.12.0: de dónde sale el libro: canal en tiempo real (`ws`) o consulta cada segundo (`rest`). */
  books_source: 'ws' | 'rest' | null;
  /** 1.12.0: operaciones públicas recientes de esta ventana (más recientes primero, máx. 30). */
  trades: LiveTrade[];
  errors: string[];
}

/** Operación pública casada en Polymarket (sin datos de quién la hizo). */
export interface LiveTrade {
  t_ms: number;
  outcome: 'Up' | 'Down';
  /** Lado del que tomó la operación (taker): BUY = compró ese resultado, SELL = lo vendió. */
  side: 'BUY' | 'SELL';
  price: DecimalString;
  size: DecimalString;
  /** `ws` = canal en tiempo real; `data-api` = /v2/trades; `simulado` = demostración. */
  source: 'ws' | 'data-api' | 'simulado';
}

// ─────────────────────────── Laboratorio (1.13.0, esquema v8) ───────────────────────────

export type LabAsset = 'btc' | 'eth' | 'sol';
export interface LabConfig {
  assets: LabAsset[];
  /** Días completos hacia atrás desde ayer (UTC). */
  days: number;
  /** Incluir velas de 1 min de futuros USD-M (diferencia con el contado y flujo en futuros). */
  futures: boolean;
  /** 1.19.0: días recientes (0–30) para los que se bajan los precios REALES de Polymarket de cada ventana. */
  pm_days?: number;
}
export type LabJobState = 'inactivo' | 'descargando' | 'analizando' | 'listo' | 'cancelado' | 'error';
export interface LabJob {
  state: LabJobState;
  /** Archivos (moneda × día) procesados / totales. */
  done: number;
  total: number;
  current: string | null;
  bytes_downloaded: number;
  /** Días no publicados aún (404) u omitidos, con motivo. */
  skipped: { asset: LabAsset; day: string; reason: string }[];
  message: string;
  started_at_utc: string | null;
  finished_at_utc: string | null;
  config: LabConfig | null;
}
export interface LabStoredAsset { asset: LabAsset; days: number; first_day: string | null; last_day: string | null; rows: number; with_futures: number }
export interface LabStatus {
  data_mode: 'simulado' | 'real';
  job: LabJob;
  stored: LabStoredAsset[];
  store_bytes: number;
  /** Estimación aproximada de descarga por día y moneda (MB). */
  estimate_mb_per_day: { spot: number; futures: number };
  last_run: LabRunSummary | null;
}
export interface LabModelScore { n: number; accuracy: number; accuracy_ci: number; brier: number; logloss: number; buckets: { from: number; to: number; n: number; mean_forecast: number; observed: number }[] }
export interface LabTradeSim { trades: number; wins: number; roi: number; roi_ci: number; pnl: number; price_note: string }
export interface LabCheckpointResult {
  seconds_left: number;
  test_rows: number;
  dropped_rows: number;
  up_share: number;
  base: LabModelScore;
  model: LabModelScore;
  /** Aciertos de «sigue el impulso del último minuto». */
  momentum_accuracy: number;
  /** Mejora de Brier del modelo sobre el base (positiva = mejor) y su estadístico z. */
  gain: number;
  gain_z: number;
  sim_model: LabTradeSim;
  /** 1.19.0 — Contra el precio REAL de Polymarket en ese momento (sólo ventanas con historial de precios). */
  market: LabModelScore | null;
  /** Mejora de POLY solo sobre el mercado (z; positivo = POLY acierta mejor que el precio). */
  vs_market_z: number | null;
  /** «POLY + mercado» contra el mercado solo, en la parte más reciente que no vio (z) y cuántos casos. */
  stack_vs_market_z: number | null;
  stack_holdout: number;
  /** Compras simuladas al precio real de Polymarket con la combinación, en la parte más reciente. */
  sim_stack: LabTradeSim | null;
  features: string[];
  /** Señales que más pesan en el modelo final (coeficiente estandarizado). */
  top_features: { feature: string; label: string; weight: number }[];
}
export interface LabRunSummary {
  id: string;
  created_at_utc: string;
  data_mode: 'simulado' | 'real';
  assets: LabAsset[];
  first_day: string;
  last_day: string;
  days: number;
  folds: number;
  min_edge: number;
  fee_rate: number;
  verdict: 'verde' | 'rojo' | 'gris';
  verdict_text: string;
  checkpoints: LabCheckpointResult[];
  model_id: string | null;
  notes: string[];
  /** 1.19.0: ventanas con precio real de Polymarket y coincidencia del resultado reconstruido con el oficial. */
  market_windows?: number;
  official_match?: { n: number; same: number } | null;
}

// ─────────────────────────── Recolector de señales en vivo (1.14.0, esquema v9) ───────────────────────────

export interface CollectorConfig {
  /** Grabar señales de BTC, ETH y SOL en cada momento de cada ventana mientras POLY esté abierto. */
  enabled: boolean;
  /** Al cerrar la ventana, POLY sigue en la bandeja de Windows (junto al reloj). */
  tray: boolean;
  /** Evitar que el equipo se suspenda mientras recolecta. */
  keep_awake: boolean;
  /** Abrir POLY minimizado al iniciar Windows. */
  start_with_windows: boolean;
}
export type HealthState = 'verde' | 'amarillo' | 'rojo' | 'apagado';
export interface SourceHealth { key: string; label: string; state: HealthState; last_ok_utc: string | null; error: string | null }
export interface LiveSignalExtra {
  book_imbalance: number | null;
  funding_rate: number | null;
  mark_basis_bps: number | null;
  oi_change_5m_pct: number | null;
  liq_long_5m_usd: number | null;
  liq_short_5m_usd: number | null;
  coinbase_premium_bps: number | null;
  chainlink_basis_bps: number | null;
  news_active: number;
  calendar_event: number;
}
/** Una fila de aprendizaje grabada en vivo (mismas señales que la historia + extras sólo disponibles en vivo). */
export interface LiveSignalRow {
  asset: LabAsset;
  slug: string;
  start: number;
  left: number;
  t: number;
  p_base: number;
  x: (number | null)[];
  extra: LiveSignalExtra;
  /** Precio medio de Up en Polymarket en ese instante (probabilidad del mercado), si había libro. */
  market_p_up: number | null;
  /** Pronóstico de POLY en ese instante (0.13.0+), si había modelo. */
  p_model: number | null;
  /** 1.19.0: precio a superar OFICIAL publicado por Polymarket (Chainlink), si ya estaba. */
  ptb_official?: number | null;
  /** Opinión del modelo preentrenado (complemento local, 0.14.0+), si estaba conectado. */
  p_pretrained?: number | null;
  /** 1 = ganó SUBE. null mientras no se conozca. */
  y: 0 | 1 | null;
  /** true = resultado oficial de Polymarket; false = reconstruido con Binance (Polymarket no publicó a tiempo). */
  official: boolean;
  move_bps: number | null;
}
export interface CollectorStatus {
  data_mode: 'simulado' | 'real';
  config: CollectorConfig;
  sources: SourceHealth[];
  rows_today: number;
  rows_total: number;
  live_days: number;
  pending: number;
  last_row_utc: string | null;
  news: { active: boolean; reason: string | null; until_utc: string | null; headlines: { time_utc: string; title: string; source: string }[] };
  calendar: { active: { time_utc: string; title: string } | null; next: { time_utc: string; title: string } | null };
  basis: { asset: LabAsset; chainlink_basis_bps: number | null }[];
}

// ─────────────────────────── Pronóstico 5 min (1.15.0) ───────────────────────────

export interface ForecastReason { label: string; /** Aporte aproximado en puntos de probabilidad (+ = SUBE). */ pts: number }
export interface Forecast {
  ok: boolean;
  error?: string;
  data_mode: 'simulado' | 'real';
  asset: LabAsset;
  slug: string;
  start: number;
  t: number;
  seconds_left: number;
  /** Modelo base (paseo aleatorio): sólo distancia al precio a superar. */
  p_base: number;
  /** Modelo que aprende, sin calibrar. null si no hay modelo o faltan señales. */
  p_model: number | null;
  /** POLY calibrado (su propia opinión). */
  p_poly: number;
  /** Probabilidad de SUBE que da Polymarket (precio medio de Up). */
  p_market: number | null;
  /** Peso de POLY en la mezcla (0–1) y de dónde sale. */
  weight_poly: number;
  weight_source: 'datos' | 'por defecto';
  /** Mezcla POLY + mercado: la que usa el piloto. */
  p_final: number;
  side: 'Up' | 'Down';
  /** Puntos que POLY va por delante del mercado en su lado (null sin precio de mercado). */
  lead_pts: number | null;
  reasons: ForecastReason[];
  price: number;
  ref_price: number;
  /** Precio esperado al cierre (misma fuente que el precio actual) y ±1 desviación. */
  expected_price: number;
  band: number;
  flags: { calendar: string | null; news: string | null; missing: string[] };
  model: { id: string; trained_from: string; trained_to: string; created_at_utc: string; live_rows: number } | null;
}
export interface ForecastScore {
  data_mode: 'simulado' | 'real';
  n: number;
  needed: number;
  poly: { accuracy: number; brier: number };
  market: { accuracy: number; brier: number };
  /** Mejora de Brier de POLY sobre el mercado (positiva = POLY acierta mejor) y su z. */
  gain: number;
  gain_z: number;
  by_checkpoint: { seconds_left: number; n: number; poly_accuracy: number; market_accuracy: number; gain_z: number }[];
  sim: LabTradeSim;
  verdict: 'verde' | 'rojo' | 'gris';
  text: string;
  blend: { weight_poly: number; source: 'datos' | 'por defecto'; rows: number };
  last_retrain_utc: string | null;
}

// ─────────────────────────── Modelos preentrenados (1.16.0) ───────────────────────────

export interface PretrainedStatus {
  state: 'conectado' | 'no-conectado' | 'error';
  model: string | null;
  fake: boolean;
  url: string;
  last_ok_utc: string | null;
  error: string | null;
  /** Filas en vivo con su opinión y resultado oficial. */
  live_rows: number;
  needed: number;
  /** ¿Entra en el pronóstico? Lo deciden los datos en vivo (mejora fuera de muestra) o queda apagado. */
  verdict: { state: 'entra' | 'apagado' | 'sin-datos'; text: string; weights: number[] | null; gain_z: number | null };
  lab_test: PretrainedLabTest | null;
  folder: string | null;
}
export interface PretrainedLabTest {
  at_utc: string;
  model: string;
  n: number;
  seconds_left: number[];
  base: { accuracy: number; brier: number };
  pretrained: { accuracy: number; brier: number };
  gain: number;
  gain_z: number;
  text: string;
}

// ─────────────────────────── Torneo de pilotos (1.17.0, esquema v10) ───────────────────────────

export type TournamentPilotId = 'A' | 'B' | 'C' | 'D' | 'E';
export interface TournamentPilot {
  id: TournamentPilotId;
  name: string;
  rule: string;
  start_balance: DecimalString;
  balance: DecimalString;
  /** Ganancia o pérdida realizada (ventanas resueltas). */
  pnl: DecimalString;
  open_stake: DecimalString;
  trades: number;
  resolved: number;
  wins: number;
  /** Ganancia media por dólar apostado (resueltas) ± margen al 95 %. */
  roi: number | null;
  roi_ci: number | null;
  /** Mayor caída desde un máximo del saldo, en %. */
  max_drawdown_pct: number;
  light: 'gris' | 'rojo' | 'verde';
  light_text: string;
  curve: { t: number; balance: number }[];
}
export interface TournamentTrade {
  id: string;
  pilot: TournamentPilotId;
  asset: LabAsset;
  slug: string;
  window_start_utc: IsoUtc;
  decided_at_utc: IsoUtc;
  side: 'Up' | 'Down';
  avg_price: DecimalString;
  shares: DecimalString;
  cost: DecimalString;
  fee: DecimalString;
  p_used: number;
  edge_pts: number | null;
  reason: string;
  status: 'abierta' | 'ganada' | 'perdida' | 'sin_resolucion';
  payout: DecimalString | null;
  pnl: DecimalString | null;
}
export interface ArbEvent { slug: string; asset: LabAsset; start_utc: IsoUtc; end_utc: IsoUtc | null; seconds: number; best_cost: number }
export interface TournamentStatus {
  data_mode: 'simulado' | 'real';
  enabled: boolean;
  asset: LabAsset;
  started_at_utc: IsoUtc | null;
  days_running: number;
  pilots: TournamentPilot[];
  recent: TournamentTrade[];
  arb: { events: number; total_seconds: number; last: ArbEvent | null };
  needed_days: number;
  needed_trades: number;
}

// ─────────────────────────── Veredicto (1.18.0) ───────────────────────────

export interface VerdictCriterion { key: string; label: string; ok: boolean; detail: string; /** 0–1 */ progress: number }
export interface VerdictReport {
  data_mode: 'simulado' | 'real';
  generated_at_utc: IsoUtc;
  app_version: string;
  /** `pendiente` mientras no se cumplan las condiciones de la 1.0.0. */
  state: 'pendiente' | 'verde' | 'rojo' | 'gris';
  headline: string;
  text: string;
  criteria: VerdictCriterion[];
  live: { n: number; poly_accuracy: number; market_accuracy: number; poly_brier: number; market_brier: number; gain_z: number; verdict: string };
  lab: { verdict: string; text: string; days: number; created_at_utc: string } | null;
  best_pilot: { id: string; name: string; light: string; roi: number | null; roi_ci: number | null; resolved: number; pnl: string } | null;
  recommendation: { action: 'pronostico' | 'observacion' | 'esperar'; text: string };
  error_days: { day: string; errors: number }[];
}
