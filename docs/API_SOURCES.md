# Fuentes de la API de Polymarket verificadas

Verificado el **2026-12-13** en la documentación oficial (`docs.polymarket.com`). Todas las rutas son públicas, de **sólo lectura** y sin autenticación. POLY no usa ninguna ruta de trading.

> Nota de verificación: desde el entorno donde se programó la V1 las APIs de Polymarket no eran accesibles por la red (el entorno sólo permite registros de paquetes). Por eso las pruebas usan **fixtures con la forma documentada** y etiquetados como SIMULADOS. La primera ejecución contra la API real ocurre en tu PC; si algún campo difiere, ver «Qué hacer si la API cambia» abajo.

## Páginas consultadas

| Página | Uso en POLY |
|---|---|
| https://docs.polymarket.com/market-data/overview | Modelo: evento → mercados → resultados (cada resultado con su ID de token). |
| https://docs.polymarket.com/market-data/discover-markets | `/events/keyset`, `/markets/keyset`, paginación por cursor, `closed`, `version` v1/v2. |
| https://docs.polymarket.com/market-data/market-details.md | Campos `outcomes`, `outcomePrices`, `clobTokenIds` (v1) / `positionIds` (v2), `feesEnabled`, `feeSchedule`. |
| https://docs.polymarket.com/market-data/prices-order-books.md | CLOB: `/book`, `/books`, `/price`, `/midpoint`, `/spread`; data-api: `/v2/prices-history`. |
| https://docs.polymarket.com/api-spec/gamma-openapi.yaml | Esquema completo de Market/Event y parámetros de listados. |
| https://docs.polymarket.com/api-reference/events/list-events-keyset-pagination.md | Respuesta `{ events, next_cursor }`; `offset` → 422. |
| https://docs.polymarket.com/api-reference/markets/get-a-tokens-price-history.md | `token_id`, `interval`, `bucket_seconds`, `cursor`; timestamp = **inicio** del bucket. |
| https://docs.polymarket.com/api-reference/markets/list-market-clarifications.md | `/market-clarifications?market_id=`. |
| https://docs.polymarket.com/trading/fees.md | Fórmula de comisión de taker. |
| https://docs.polymarket.com/concepts/resolution.md | Resolución UMA, 50/50, aclaraciones. |

## Up/Down (verificado 2026-12-13)

- Regla oficial (`concepts/resolution.md`, «Chainlink TWAP up-down markets»): el TWAP al inicio fija el *price to beat*, el TWAP al final el precio final; **Up si final ≥ price to beat**, Down si es menor; sin proceso de propuesta/disputa.
- `realtime-data.md`: precios cripto y TWAP de 60 s por WebSocket (`price.crypto`, `price.crypto.twap`); Chainlink requiere clave de API y el histórico sólo es un snapshot de ~2 min ⇒ **no sirve para backtest**. POLY no lo usa en V1.
- Slugs deterministas `btc-updown-15m-<inicio unix s>` y `…-5m-…` (BTC, ETH, SOL, XRP): no figuran en la documentación oficial; están observados en polymarket.com y en múltiples clientes públicos. POLY los consulta con `GET /events/slug/{slug}` (ruta oficial) y tolera 404.
- `eventMetadata.priceToBeat` / `eventMetadata.finalPrice` y `cryptoMarketConfig.twapLookbackSeconds`: **campos observados, no documentados**. Lectura defensiva (objeto o texto JSON); si faltan, POLY lo marca y nunca inventa el valor.
- Subyacente: **Binance** `GET https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1m&startTime&endTime&limit=1000` (espejo `data-api.binance.vision`). Es sólo una **referencia aproximada**; la resolución usa Chainlink. Si Binance no responde, la pantalla sigue funcionando sin referencia.
- Comisión: categoría Crypto, tasa 0,07 según `trading/fees.md`; POLY usa la `feeSchedule` del propio mercado cuando la publica.

- **Histórico de tokens, comprobado contra la API real (2026-12-14)**: la documentación sólo garantiza que el precio se observó dentro de `[timestamp, timestamp + resolution_seconds)`. En 1719 puntos de BTC 5m, el precio coincide con el del **inicio** del bucket (ajuste óptimo en 0 s, peor a ±1 s). `resolution_seconds = 0` marca el último tick y el punto de liquidación (resultado 0/1): nunca usarlos como precio.
- **Binance por segundo**: `/api/v3/klines` con `interval=1s`, para reproducir los promedios de 60 s de inicio y cierre.
- **Comisión observada (2026-12-14)**: `feeSchedule.rate` = 0,05 en BTC 5m/15m, no el 0,07 de la tabla general.

## Precio en vivo (verificado en la documentación 2026-12-15)

- **RTDS** `wss://ws-live-data.polymarket.com`, sin autenticación (docs.polymarket.com/market-data/websocket/rtds). Suscripción `{"action":"subscribe","subscriptions":[{"topic":"crypto_prices_chainlink","type":"*","filters":"{\"symbol\":\"btc/usd\"}"}]}` y, como segunda opción, `{"topic":"crypto_prices","type":"update","filters":"btcusdt"}`. Mensaje: `{"topic","type","timestamp","payload":{"symbol","timestamp","value"}}`. Hay que enviar el texto `PING` cada 5 s. Símbolos Chainlink `btc/usd`, `eth/usd`, `sol/usd`, `xrp/usd`.
- Puede quedarse conectado sin datos: POLY reconecta tras 45 s sin precios.
- **Aviso**: Polymarket documenta la migración a **PolyBolt** (`wss://ws-live-v2.polymarket.com/ws`), cuyos canales de precio exigen credenciales de la API CLOB (creadas con la billetera): fuera de alcance. Los temas de precio de RTDS se retirarán «un mes después de la versión 0.11.0 del SDK» (sin fecha). Si RTDS deja de responder, POLY usa Binance (`/api/v3/klines` 1 s) y lo indica en pantalla.
- **Canal de mercado en tiempo real (0.10.0)**: `wss://ws-subscriptions-clob.polymarket.com/ws/market`, público. Suscripción `{"assets_ids":[up,down],"type":"market","custom_feature_enabled":true}`; `PING` cada 10 s (responde `PONG`). Eventos usados: `book` (libro completo al suscribirse y tras cada operación), `price_change` (`price_changes[]` con `asset_id, price, size, side`; size "0" = nivel eliminado), `last_trade_price` (`asset_id, price, side, size, timestamp`). Cada ventana tiene tokens nuevos ⇒ suscripción nueva.
- Libro de respaldo: `POST https://clob.polymarket.com/books` cada segundo mientras el canal no tenga los dos libros.
- **Operaciones públicas (0.10.0)**: `GET https://data-api.polymarket.com/v2/trades?condition=<conditionId>&limit=50&taker_only=true`, sin cuenta. Respuesta `{ data: Trade[], pagination }`; se usan `side`, `token_id`, `size`, `price`, `timestamp` (s), `outcome`. No se guardan ni muestran datos de quién operó.
- Conexiones de Polymarket **no usadas a propósito**: canal de usuario, órdenes, RFQ/maker, relayer, PolyBolt (exigen cuenta o credenciales de la billetera); deportes, perps, bridge (no aplican).

## Rutas usadas

| Conector | Método y ruta | Parámetros usados | Caché |
|---|---|---|---|
| Gamma | `GET https://gamma-api.polymarket.com/events/keyset` | `limit`(≤100), `closed`, `title_search`, `tag_slug`, `end_date_min/max`, `order` (`volume24hr`/`liquidity`/`endDate`), `ascending`, `after_cursor` | 60 s |
| Gamma | `GET /markets/{id}` | — | 30 s |
| Gamma | `GET /market-clarifications` | `market_id`, `limit` | con la ficha |
| Gamma | `GET /markets/keyset` | `closed=true`, `end_date_min/max`, `limit`, `after_cursor` (datasets de backtest) | — |
| CLOB | `POST https://clob.polymarket.com/books` | cuerpo `[{"token_id": …}]` (≤500) | 10 s |
| data-api | `GET https://data-api.polymarket.com/v2/prices-history` | `token_id`, `interval` (`1d`,`1w`,`1m`,`max`), `bucket_seconds` (300/3600/14400/43200), `cursor` (≤6 páginas) | 5 min |
| data-api | `GET /v2/prices-history` (rango) | `token_id`, `start`, `end` (≤15 días), `bucket_seconds` 60 (ventanas de los últimos 7 días) o 300 | 15 s (vivo) |
| Gamma | `GET /events/slug/{slug}` | ventanas Up/Down (actual, siguiente, anteriores, dataset) | 5 s abierta · 1 h resuelta |
| Binance (historia) | `GET https://data.binance.vision/data/spot/daily/klines/{SYM}/1s/{SYM}-1s-{AAAA-MM-DD}.zip` y `.CHECKSUM` | velas de 1 s del contado, un archivo por día (Laboratorio, 0.11.0) | se procesa y se borra |
| Binance (historia) | `GET https://data.binance.vision/data/futures/um/daily/klines/{SYM}/1m/{SYM}-1m-{AAAA-MM-DD}.zip` y `.CHECKSUM` | velas de 1 min de futuros USD-M (opcional) | se procesa y se borra |
| Binance (vivo, 0.12.0) | `GET https://api.binance.com/api/v3/klines?interval=1s` (espejo `data-api.binance.vision`) | velas de 1 s cerradas desde la última recibida | — |
| Binance (vivo) | `GET /api/v3/depth?limit=5` | libro top-5 en cada momento medido | — |
| Binance futuros (vivo) | `GET https://fapi.binance.com/fapi/v1/klines?interval=1m`, `/fapi/v1/premiumIndex`, `/fapi/v1/openInterest` | velas 1 min, marca y financiamiento, interés abierto | — |
| Binance futuros (vivo) | `wss://fstream.binance.com/ws/!forceOrder@arr` | liquidaciones (sólo lectura) | 15 min en memoria |
| Coinbase Exchange | `GET https://api.exchange.coinbase.com/products/{BTC-USD}/ticker` | último precio | — |
| Forex Factory (no oficial) | `GET https://nfs.faireconomy.media/ff_calendar_thisweek.json` | calendario semanal; sólo USD impacto alto | 6 h |
| RSS | CoinDesk `/arc/outboundfeeds/rss/`, Cointelegraph `/rss`, The Block `/rss.xml` | título y hora | 2 min |
| Complemento local (opcional, 0.14.0) | `GET http://127.0.0.1:8765/salud`, `POST /pronostico` | sólo este equipo; el modelo se baja una vez de Hugging Face al iniciarlo | — |
| Binance | `GET /api/v3/klines` | `symbol`, `interval=1m`, `startTime`, `endTime`, `limit=1000` (referencia) | 10 s |

## Semántica importante

- **Identificadores**: evento (`event.id`) → mercado (`market.id`, `conditionId`) → resultado (`outcomes[i]`) ↔ token (`clobTokenIds[i]` en v1, `positionIds[i]` en v2) ↔ precio indicativo (`outcomePrices[i]`). POLY empareja **por índice** y valida longitudes; si no coinciden marca `outcome_token_mismatch` y no asigna tokens.
- **Precios**: `outcomePrices` es indicativo (no ejecutable). Bid/ask/profundidad salen del libro CLOB **de cada token**. `bestBid/bestAsk` de Gamma no se usan por resultado para no mezclar YES y NO.
- **Libro**: la documentación indica bids ascendentes y asks descendentes (mejor nivel al final). POLY reordena siempre (bids desc, asks asc) y descarta niveles inválidos.
- **Histórico**: cada punto `{timestamp, price, resolution_seconds}`; `timestamp` es el **inicio** del bucket. POLY considera el dato disponible en `timestamp + resolution_seconds` (anti-futuro). Retención: 1 min ≥7 días, 5 min ≥60 días, 30 min ≥90 días, 3 h y 12 h permanentes; `max` = buckets de 12 h.
- **Comisiones** (`trading/fees.md`): comisión = C × tasa × p × (1 − p), sólo taker, redondeo a 5 decimales, mínimo 0,00001 USDC. Tasas por categoría (dic-2026): Crypto 0,07; Sports 0,05; Finance/Politics/Mentions/Tech 0,04; Economics/Culture/Weather/Other 0,05; Geopolitics 0. POLY **no** usa esta tabla por categoría: sólo usa la tasa de `feeSchedule.rate` del propio mercado cuando `feesEnabled=true` y `exponent` es 1 o nulo; con `feesEnabled=false` la comisión es 0 verificada; en cualquier otro caso queda **desconocida** y se pide al usuario.
- **Resolución**: no hay un campo documentado de «ganador». POLY **sugiere** el ganador cuando un mercado cerrado tiene `outcomePrices` exactamente 1/0, y exige confirmación manual.
- **Límites de tasa**: la documentación no publica límites para estas rutas. POLY espacia peticiones (≥150 ms por host), reintenta como máximo 2 veces, respeta `429` + `Retry-After` y usa tiempo límite de 12 s.

## Qué hacer si la API cambia

1. Ver el error exacto en `%APPDATA%\POLY\logs\poly.log`.
2. Ajustar `src/connectors/polymarket.ts` (rutas) o `src/connectors/normalize.ts` (campos).
3. Añadir un fixture con la forma nueva en `tests/fixtures/` y una prueba en `tests/normalize.test.ts`.
4. Si cambia un contrato, subir versión en `docs/CONTRATOS.md` y `src/shared/contracts.ts`.
