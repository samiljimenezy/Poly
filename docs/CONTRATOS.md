# Contratos de datos — versión 1.8.0

Fuente de verdad en código: `src/shared/contracts.ts` (`CONTRACT_VERSION = '1.8.0'`), `src/connectors/updown.ts` y `src/backtest/engine.ts`. Cualquier cambio de forma sube la versión aquí y en el código **antes** de tocar productores o consumidores.

## Reglas generales

| Tema | Política |
|---|---|
| Fechas | ISO 8601 en **UTC** con `Z` (campos `*_utc`). Epoch sólo en series de precio (`t`, segundos). |
| Dinero | **USDC**. Importes y precios finales como **string decimal** (`"102.523456"`), nunca float binario. Cálculo con `decimal.js` (precisión 40, `ROUND_HALF_UP`). |
| Precisión | Importes: 6 decimales almacenados, 2 mostrados. Precio efectivo: 8 almacenados. Comisión: 5 (regla de Polymarket). Participaciones: 6. |
| Precios | `[0, 1]` = USDC por participación. Se valida `0 < p < 1` para ejecutar. |
| Opcionales | Ausente = «la fuente no lo dio». Nunca se rellena con 0. |
| Errores IPC | `{ ok: false, error: { kind: 'validation'|'network'|'timeout'|'rate_limit'|'http'|'parse'|'error', message } }`. |
| Calidad | `quality_flags[]`: `simulated_fixture`, `stale`, `missing_prices`, `missing_book`, `crossed_book`, `outcome_token_mismatch`, `price_sum_off`, `closed`, `not_accepting_orders`, `no_rules`, `rules_changed`, `fee_unknown`, `from_cache`. |

## MarketSnapshot

Instantánea de un resultado concreto de un mercado en un instante.

| Campo | Tipo | Nota |
|---|---|---|
| `snapshot_id` | string (UUID) | |
| `event_id`, `market_id` | string | IDs Gamma |
| `condition_id?` | string | |
| `outcome_token_id` | string | token CLOB del resultado |
| `outcome_label` | string | «Yes», «No», nombre del candidato… |
| `question` | string | |
| `status` | `open|closed|resolved|archived|unknown` | |
| `rules_text?`, `rules_source_url?`, `resolution_source?` | string | |
| `close_at_utc?`, `captured_at_utc` | ISO UTC | |
| `source` | `gamma-api|clob|data-api|fixture-simulado|manual` | |
| `bid?`, `ask?`, `mid?`, `last?`, `available_depth?` | decimal string | del libro de **ese** token |
| `currency?` | `"USDC"` | |
| `quality_flags` | string[] | |

```json
{
  "snapshot_id": "3f1c…", "event_id": "5001", "market_id": "6001", "condition_id": "0xcond6001",
  "outcome_token_id": "TOKEN_YES_6001", "outcome_label": "Yes", "question": "¿Ocurrirá el evento ficticio X?",
  "status": "open", "rules_text": "This market will resolve to \"Yes\" if …", "close_at_utc": "2027-01-31T23:59:00.000Z",
  "captured_at_utc": "2026-12-13T12:00:00.000Z", "source": "gamma-api",
  "bid": "0.36", "ask": "0.38", "mid": "0.37", "available_depth": "1050", "currency": "USDC", "quality_flags": []
}
```

En la base de datos (`market_snapshots.payload`) se guarda el `MarketDetail` completo + el libro del token analizado, para reproducir el análisis.

## AnalysisInput

| Campo | Tipo | Nota |
|---|---|---|
| `snapshot_id` | string | snapshot usado |
| `market_id`, `selected_outcome_token_id`, `selected_outcome_label` | string | |
| `user_probability` | decimal string `[0,1]` | probabilidad propia de que **ese** resultado ocurra |
| `hypothetical_stake` | decimal string `> 0` | USDC para participaciones, **sin** comisión |
| `pricing_basis` | `orderbook_walk|best_ask|indicative|manual` | |
| `manual_price?` | decimal `(0,1)` | sólo `manual` |
| `fee_assumption?` | decimal `[0,0.25]` | sólo si la comisión de la fuente es desconocida |
| `slippage_assumption?` | decimal `[0,0.5]` | puntos de precio sumados (no aplica a `orderbook_walk`) |
| `thesis`, `assumptions` | string | |
| `created_at_utc` | ISO UTC | |

```json
{ "snapshot_id": "3f1c…", "market_id": "6001", "selected_outcome_token_id": "TOKEN_YES_6001", "selected_outcome_label": "Yes",
  "user_probability": "0.5", "hypothetical_stake": "100", "pricing_basis": "manual", "manual_price": "0.40",
  "thesis": "Ejemplo", "assumptions": "Sin comisión", "created_at_utc": "2026-12-13T12:00:00.000Z" }
```

## AnalysisResult (`formula_version = poly-formulas-1.0.0`)

| Campo | Fórmula |
|---|---|
| `effective_price` | stake_ejecutado / participaciones |
| `shares` | Σ niveles `min(tamaño, restante/precio)` ó `stake/precio` |
| `stake_filled` | parte del stake ejecutable (puede ser < stake si falta profundidad) |
| `fee`, `fee_status` | Σ part × tasa × p × (1−p), redondeo 5 dec.; `verified|user_input|unknown` |
| `total_cost` = `max_loss` | stake_filled + fee |
| `net_win` | shares − total_cost |
| `expected_value` | q × shares − total_cost |
| `roi`, `expected_roi` | net_win / total_cost ; EV / total_cost |
| `breakeven_probability` | total_cost / shares |
| `edge` | q − breakeven |
| `warnings[]`, `formulas[]` | avisos y fórmulas con valores |

Caso de referencia (comprobado en `tests/analytics.test.ts`): precio 0.40, 100 USDC, sin comisión → `shares=250`, `net_win=150`, `max_loss=100`.

```json
{ "input_id": "a1…", "pricing_basis": "manual", "effective_price": "0.4", "shares": "250", "stake_filled": "100", "fee": "0", "fee_status": "verified",
  "total_cost": "100", "max_loss": "100", "net_win": "150", "expected_value": "25", "roi": "1.5", "expected_roi": "0.25",
  "breakeven_probability": "0.4", "edge": "0.1", "warnings": [], "formulas": [], "formula_version": "poly-formulas-1.0.0" }
```

## BacktestRun (resumen persistido) y BacktestReport

| Campo | Nota |
|---|---|
| `strategy_version`, `strategy_hash` | nombre+versión y SHA-256 de la estrategia canónica |
| `dataset_version` | SHA-256 del dataset (mercados ordenados) |
| `engine_version` | `poly-backtest-1.0.0` |
| `app_version`, `seed` | |
| `decision_time_rule` | p.ej. «72 h antes del cierre programado» |
| `entry_price_basis` | «último precio histórico disponible + deslizamiento declarado (APROXIMADO)» |
| `fees`, `slippage` | supuestos declarados |
| `sample_count`, `excluded_count` | |
| `result_hash` | SHA-256 de métricas+operaciones: reproducción idéntica ⇒ mismo hash |
| `limitations[]` | |

El `report` completo (JSON) incluye: `coverage` (total, en universo, operados, sin señal, excluidos por motivo, puntos futuros ocultados), `segments` (desarrollo/evaluación/total con N, P&L, ROI, acierto, drawdown, Brier), `benchmarks` (Favorito, Aleatorio con semilla, No operar), `sensitivity` (comisión ×0/1/2 × deslizamiento ×0/1/2), `equity`, `trades`, `exclusions`, `warnings`, `limitations`.

### Strategy

```json
{ "name": "Banda de precio YES 0,20–0,45", "version": "1",
  "universe": { "categories": [], "min_points_before_decision": 4, "max_staleness_hours": 48, "exclude_extreme_prices": true },
  "decision": { "rule": "hours_before_close", "hours": 72 },
  "signal": { "kind": "price_band", "outcome": "YES", "min_price": 0.2, "max_price": 0.45 },
  "sizing": { "stake": "100" }, "costs": { "fee_rate": "0.05", "slippage": "0.01" },
  "split": { "evaluation_start_utc": "2026-10-15T00:00:00Z" }, "seed": 42 }
```

### Dataset (`datasets.payload`)

`{ name, source: 'fixture-simulado'|'api-publica', created_at_utc, notes[], markets: DatasetMarket[] }` con `DatasetMarket = { market_id, question, category?, close_at_utc, resolved_at_utc, rules_captured_at_utc, outcomes: [{ token_id, label, series: PricePoint[] }], resolution: { kind: 'token'|'50-50'|'unknown', winner_token_id? } }`.

## Up/Down (1.1.0)

### UpDownWindow (`src/connectors/updown.ts`)

| Campo | Tipo | Nota |
|---|---|---|
| `slug` | string | `{activo}-updown-{5m|15m}-{inicio unix s}` |
| `asset`, `interval` | `btc|eth|sol|xrp`, `5m|15m` | |
| `start_sec/end_sec`, `start_utc/end_utc` | número / ISO UTC | inicio desde el slug; fin desde `endDate` |
| `event_id`, `market_id` | string | |
| `status` | `futura|abierta|cerrada|resuelta` | |
| `up_token_id`, `down_token_id` | string? | emparejados por **etiqueta** «Up»/«Down», no por posición |
| `up_indicative`, `down_indicative` | decimal string? | `outcomePrices` (no ejecutable) |
| `price_to_beat`, `final_price` | número? | `eventMetadata.priceToBeat` / `.finalPrice` (observados, no documentados oficialmente). Ausente ⇒ bandera `sin_price_to_beat` |
| `winner` | `Up|Down`? | sólo si mercado cerrado con `outcomePrices` exactamente 1/0 |
| `twap_lookback_seconds` | número? | `cryptoMarketConfig.twapLookbackSeconds` |
| `flags` | string[] | |

`UpDownLive` (pantalla en vivo) = ventana actual (+ libro Up/Down, serie del token Up a 1 min, velas del subyacente, `move_bps`), siguiente, anteriores, recuento Up/Down y nota/errores de la referencia.

### Dataset Up/Down

`DatasetMarket` añade: `start_at_utc?` y `reference?: { kind: 'updown', asset, interval, price_to_beat?, price_to_beat_source: 'gamma-eventMetadata'|'binance-proxy'|'simulado'|'ausente', final_price?, underlying?: { source: 'binance'|'simulado', series: PricePoint[] } }`. Velas del subyacente como `PricePoint` con `t` = inicio de vela, `price` = cierre, `resolution_seconds` = 60 (disponible en `t+60`).

### Strategy 1.1.0

```json
{ "decision": { "rule": "seconds_before_close", "seconds": 120 },
  "signal": { "kind": "underlying_move", "direction": "follow", "min_move_bps": 5, "max_entry_price": 0.85, "ptb_policy": "official_only" } }
```

- `decision.rule`: `hours_before_close` (hours) | `seconds_before_close` (seconds) | `seconds_after_start` (seconds).
- `underlying_move`: mueve = (último cierre del subyacente disponible / price to beat − 1) × 10 000 pb; si |mueve| ≥ mínimo, compra Up (follow y mueve>0) o Down; sólo si el precio del token ≤ `max_entry_price`. El price to beat se considera publicado en inicio + 10 s (`PTB_AVAILABLE_AFTER_SECONDS`). Con `official_only` se excluyen ventanas con price to beat aproximado.
- Etiquetas: `YES` acepta «Yes/Up», `NO` acepta «No/Down».
- Nueva referencia en reportes: «Siempre YES / Up».

## Predicción Up/Down (1.2.0)

`LivePrediction` (`src/services/updown.ts`): `{ ok, error?, output?: ModelOutput, sigma?, vol_returns?, price_used?, price_time_sec?, ptb_source?, market_p_up?, fee_rate, fee_status: 'verificada'|'categoria-docs', min_edge, recommendation?, computed_at_sec }`.

`ModelOutput`: `{ model_version, p_up, p_down, z, move_bps, effective_seconds, expected_move_bps, direction: 'up'|'down', confidence }`.

`Recommendation`: `{ action: 'up'|'down'|'none', up/down: { ask, fee_per_share, cost_per_share, prob, ev_per_share } | null, best_ev, min_edge, reason }`.

`updown_predictions` (tabla, esquema v3): `slug, source, asset, interval, market_id, window_start_utc, window_end_utc, decided_at_utc, seconds_before_close, model_version, price_to_beat, ptb_source, price_used, price_time_utc, sigma, p_up, market_p_up, up_ask, down_ask, fee_rate, fee_status, action, ev_per_share, min_edge, stake, entry_price, shares, cost, status ('pendiente'|'resuelta'|'sin_resolucion'), winner, pnl, resolved_at_utc, inputs(JSON)`. Inmutable salvo la resolución.

Señal de backtest `{ kind: 'model', min_edge, ptb_policy }`; el reporte añade `model_eval { model_version, n, accuracy_model, accuracy_market, brier_model, brier_market, calibration, note }` sobre todas las ventanas evaluadas.

## Dinero ficticio (1.3.0)

`PaperAccount` (`paper_accounts`): `source, balance, initial_balance, net_deposits, reset_at_utc, epoch, created_at_utc, updated_at_utc` (importes decimal string, USDC ficticios).

`paper_ledger`: `id, source, ts_utc, kind ('apertura'|'deposito'|'retiro'|'reinicio'|'compra'|'cobro'|'venta'), amount (con signo), balance_after, ref_id, note`.

`PaperPosition` (`paper_positions`): `id, source, origin ('manual'|'poly-auto'), prediction_id, slug, asset, interval, market_id, side ('Up'|'Down'), token_id, window_start_utc, window_end_utc, opened_at_utc, stake, shares, avg_price, fee, fee_rate, cost, status ('abierta'|'ganada'|'perdida'|'vendida'|'sin_resolucion'), payout, pnl, closed_at_utc, p_up_at_entry, epoch, note`.

`AutoConfig` añade `auto_trade`, `stake_mode ('fixed'|'percent')`, `stake_percent`.

## Piloto automático (1.4.0)

`AutoConfig` añade `trade_mode ('edge'|'direction')`, `max_entry_price` (0–1, sólo modo `direction`), `min_confidence` (0–1: |2·P−1| mínima del lado elegido). Por defecto `edge`, 0,8 y 0,1.

`fw.activity({limit})` → `[{ id, asset, interval, slug, window_start_utc, decided_at_utc, p_up, market_p_up, action, note, status, winner, paper_side, paper_cost, paper_status, paper_pnl }]` (más reciente primero; `note` = motivo de operar o no operar).

`fw.schedule()` → `[{ pair, window_start_sec, next_decision_sec }]` por par activo.

`Strategy.capital?` = `{ initial, mode: 'fixed'|'percent', percent }`; el reporte añade `capital: { initial, final, pnl, roi, mode, percent?, taken, skipped_insufficient, max_drawdown, max_drawdown_pct, min_balance, equity[] }`. Motor `poly-backtest-1.3.0`.

## Actualización manual desde archivo (1.5.0)

`InstallerCandidate`: `path, file_name, folder, size_bytes, modified_utc, version (string|null), is_poly, comparison ('nueva'|'igual'|'anterior'|'desconocida')`.

`InstallerInfo` = `InstallerCandidate` + `product_name, product_version, file_version, current_version, sha256, sums_file, sums_expected, sums_match (true|false|null), signed:false, problems[], can_install`.

IPC (sólo proceso principal): `updates.pickInstaller()` → `InstallerInfo|null` (diálogo de Windows); `updates.scanInstallers()` → `{ roots, installers: InstallerCandidate[] }` (Descargas, Escritorio, Documentos, 3 niveles); `updates.inspect({path})` y `updates.install({path, sha256})` sólo aceptan rutas elegidas o encontradas en la sesión. `install` vuelve a calcular el hash, exige `can_install`, pide confirmación nativa, copia la base a `backups/poly-antes-de-actualizar-<actual>-a-<nueva>-….sqlite`, lanza el Setup y cierra POLY.

## Promedios de la referencia Up/Down (1.6.0)

`UpDownReference` añade `opening_average?` (promedio de Binance en los `twap_seconds` previos al inicio: price to beat en la escala de la referencia) y `final_seconds?: PricePoint[]` (precio por segundo del tramo final, `resolution_seconds: 1`, disponible en `t + 1`).

Series de tokens de datasets Up/Down: `t` = instante observado y `resolution_seconds = 0`. Se descartan el último tick y el punto de liquidación de la fuente.

`ModelOutput` añade `expected_final`; `move_bps` pasa a ser cierre esperado vs referencia. `LivePrediction` añade `basis_bps?`. `LiveWindow` añade `reference_to_beat?`. `MarketProvider` añade `getReferenceSeconds`.

**Compatibilidad**: los datasets Up/Down anteriores se pueden abrir, pero sus ventanas se excluyen con motivo (precio atrasado o sin promedio). Hay que reconstruirlos. «Reproducir corrida» de corridas anteriores dará otro hash.

## Piloto: último minuto y frenos (1.7.0)

`AutoConfig.trade_mode` admite `'late'` (por defecto en instalaciones nuevas; las configuraciones guardadas conservan su modo). Añade `late_from_seconds` (60), `late_to_seconds` (15), `late_min_prob` (0,9), `max_daily_loss` (decimal string, '50'; '0' = sin límite) y `max_loss_streak` (4; 0 = sin límite).

`fw.brakes()` y `fw.resumeBrakes()` → `BrakeStatus { paused, reason, pnl, open_cost, loss_streak }`. La reanudación se guarda en `settings.autopilot_brakes_reset`.

En `updown_predictions`, `inputs.paper` es la nota del piloto y se actualiza mientras vigila; la predicción sigue siendo inmutable.

## Modo de medición (1.8.0, esquema v5)

`measure_runs`: una fila por medición con `model_version` y `config` congelada `{ pairs, checkpoints, stake, delay_ms, min_prob, min_edge, primary }`. Como máximo una activa por fuente.

`measure_checks`: una fila por medición, ventana e instante (120, 60, 45, 30 y 20 s; tolerancia 10 s). Guarda probabilidades, mejores bid/ask y tamaños, `up_cost`/`down_cost` (coste por participación de comprar todo el importe, con comisión; null = no alcanzaba), los mismos costes tras `delay_ms` con `delayed_status` (`ok`, `fallo`, `pendiente`), `agitation`, `latency_ms` y el ganador.

`ms.status`, `ms.start`, `ms.stop`, `ms.report({ checkpoint, run_id? })` → `MeasureReport`. `data.export` admite `csv-measure`; las dos tablas entran en `poly-export`.

## Exportación (`poly-export`)

`{ format: 'poly-export', schema_version, app_version, exported_at_utc, tables: { watchlist, notes, market_snapshots, rules_snapshots, rules_interpretations, analyses, paper_trades, resolutions, datasets, backtest_runs, settings } }`. Sin secretos (POLY no guarda ninguno). La importación rechaza esquemas más nuevos que el instalado.

## Historial

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0.0 | 2026-12-13 | Contrato inicial V1. |
| 1.3.0 | 2026-12-13 | Dinero ficticio (cuenta, movimientos, posiciones), auto-operar de POLY con saldo, capital en backtest. |
| 1.4.0 | 2026-12-13 | Piloto automático: modos `edge`/`direction`, precio máximo, confianza mínima; `fw.activity`, `fw.schedule`. |
| 1.5.0 | 2026-12-14 | Actualización manual desde archivo: `InstallerCandidate`, `InstallerInfo`, `updates.pickInstaller/scanInstallers/inspect/install`. |
| 1.8.0 | 2026-12-14 | Modo de medición: `measure_runs`, `measure_checks`, `ms.*`, `csv-measure`. |
| 1.7.0 | 2026-12-14 | Piloto: modo `late`, frenos, `fw.brakes`, `fw.resumeBrakes`. |
| 1.6.0 | 2026-12-14 | Promedios de la referencia (`opening_average`, `final_seconds`), `expected_final`, `basis_bps`, `reference_to_beat`; series de tokens Up/Down sin liquidación ni atraso. |
| 1.2.0 | 2026-12-13 | Predicción POLY (modelo, recomendación), forward test (`updown_predictions`), señal `model` y `model_eval`; motor `poly-backtest-1.2.0`. |
| 1.1.0 | 2026-12-13 | Up/Down: `UpDownWindow`, referencias de dataset, reglas de decisión en segundos, señal `underlying_move`, motor `poly-backtest-1.1.0`. Compatible hacia atrás: datasets/estrategias 1.0.0 siguen siendo válidos. |
