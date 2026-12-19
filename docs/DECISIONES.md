# Decisiones técnicas

Registro de decisiones de la V1 con su motivo. Formato: decisión → por qué → consecuencias.

## D1 · Electron + TypeScript, renderer con Preact
- **Por qué**: Electron es decisión tomada. Preact (≈10 KB) en lugar de React para un renderer ligero en un PC modesto; JSX igual que React.
- **Consecuencias**: un solo lenguaje (TS) en main, preload, renderer, servicios y pruebas.

## D2 · Sin Python
- **Por qué**: la carpeta estaba vacía; no había lógica Python que aprovechar. Un proceso auxiliar Python añadiría empaquetado y mantenimiento sin beneficio.

## D3 · SQLite con `sql.js` (WebAssembly) en vez de `better-sqlite3`
- **Por qué**: sin módulos nativos ⇒ el instalador de Windows se compila desde cualquier sistema sin toolchain de C++ ni recompilar para la ABI de Electron. Volumen de datos personales pequeño.
- **Consecuencias**: la base vive en memoria y se guarda en disco con escritura atómica (`.tmp` + rename) tras cada cambio (debounce 250 ms) y al cerrar. Instancia única de la app (`requestSingleInstanceLock`) para evitar dos escritores.
- **Revisar si**: la base supera ~200 MB o se necesitan escrituras concurrentes.

## D4 · Esquema y migraciones
- Tabla `schema_migrations(version, name, applied_at_utc, app_version)`. Migraciones en `src/storage/migrations.ts`, **nunca** se edita una publicada.
- Antes de aplicar migraciones pendientes sobre una base existente: copia en `%APPDATA%\POLY\backups\poly-antes-de-migrar-vX-a-vY-<fecha>.sqlite`.
- Cada migración en transacción; si falla → ROLLBACK, el archivo en disco no se toca y la app muestra el error y no arranca (no hay esquema a medias).
- Si la base es de un esquema **más nuevo** que el soportado (downgrade), la app se niega a abrirla sin modificarla.

### Cambios de esquema
| Versión | App | Cambio |
|---|---|---|
| 1 | 0.1.0 | Esquema inicial: settings, http_cache, watchlist, notes, market_snapshots, rules_snapshots, rules_interpretations, analyses, paper_trades, resolutions, datasets, backtest_runs, app_meta. |
| 4 | 0.4.0 | Cuenta ficticia: `paper_accounts` (saldo, inicial, depósitos netos, época de reinicio, por fuente), `paper_ledger` (movimientos inmutables) y `paper_positions` (posiciones Up/Down manuales o de POLY). |
| 3 | 0.3.0 | `updown_predictions`: predicciones automáticas inmutables (una por ventana y fuente, `UNIQUE(slug, source)`), con entradas, recomendación, entrada simulada, resolución y P&L. |
| 2 | 0.1.1 | `watchlist.pinned` (0/1, por defecto 0) + índice. Permite fijar mercados arriba en Resumen. Probado con la base real creada por 0.1.0 (`tests/fixtures/db-app-0.1.0.sqlite`). |

## D5 · Seguridad de Electron
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP estricta (`connect-src 'none'`: el renderer no accede a la red), menú desactivado, DevTools sólo en desarrollo.
- Un único canal IPC `poly:invoke` con lista blanca de métodos; **toda** entrada se valida con `zod` en el proceso principal (`src/main/ipc-schemas.ts`).
- Navegación y ventanas nuevas bloqueadas; permisos del navegador denegados; enlaces externos sólo `https://polymarket.com`.

## D6 · Los cálculos usan las cotizaciones guardadas en el proceso principal
- El renderer envía sólo el ID de mercado/token y los parámetros del usuario. El proceso principal calcula con la última ficha obtenida por él mismo (`MarketService.lastViews`) y es la misma que se guarda como snapshot. Así la UI no puede «inventar» cotizaciones.

## D7 · Precio ejecutable vs indicativo
- Base por defecto: **recorrido del libro de asks** (precio medio ejecutable con la profundidad visible). Alternativas declaradas: mejor ask (+deslizamiento), indicativo (marcado NO ejecutable), manual. Nunca se usa el último precio negociado como precio de ejecución.

## D8 · Comisiones
- Sólo se consideran **verificadas** si la ficha del mercado trae `feesEnabled=false` (0) o `feesEnabled=true` con `feeSchedule.rate` y exponente 1/nulo (fórmula documentada). En otro caso: estado `desconocida`, aviso explícito y campo editable. Nunca cero silencioso.

## D9 · Backtest
- Disponibilidad de cada punto = inicio del bucket + duración (la doc indica que el timestamp es el inicio). La señal sólo ve una `PointInTimeSeries`; pedir un instante posterior lanza `LookaheadError` y el mercado se excluye.
- Sin libro histórico ⇒ toda corrida se marca APROXIMADA; entrada = último precio disponible + deslizamiento declarado.
- Texto de reglas histórico no disponible en la API: se captura al construir el dataset y se declara como limitación (la señal no usa reglas en V1).
- Referencias: Favorito, Aleatorio con semilla (PRNG mulberry32), No operar. Sensibilidad 3×3 comisión × deslizamiento.
- Reproducibilidad: `result_hash` SHA-256 sobre JSON canónico; botón «Reproducir corrida».

## D10 · Lector de reglas sin IA en V1
- No hay servicios de pago ni modelos grandes. La «sugerencia automática» es una heurística de palabras clave que **sólo** propone frases literales del texto y siempre se etiqueta como «interpretación no verificada». Confirmar exige revisión humana y que cada pasaje exista literalmente en el original.
- Interfaz preparada (`origin: 'auto'`) para conectar un resumidor más adelante con las mismas garantías.

## D11 · Actualizaciones
- V1: actualización **manual** con `POLY-Setup-<versión>.exe` (NSIS, misma `appId` `com.poly.analyzer`, instalación por usuario en `%LOCALAPPDATA%\Programs\POLY`). Los datos están en `%APPDATA%\POLY`, fuera de la instalación, y `deleteAppDataOnUninstall: false`.
- `UpdateChannel` en `src/updates/updates.ts`; la implementación actual `NoRemoteChannel` responde «sin canal remoto configurado» **sin consultar internet**.
- Futuro: cuando haya un lugar de releases, implementar `UpdateChannel` con `electron-updater` (proveedor `generic` o `github`), que verifica `latest.yml` + sha512 antes de instalar.

## D12 · Compilación del instalador desde Linux sin wine
- `win.signAndEditExecutable: false` + hook `scripts/afterPack.cjs` que escribe icono y versión en `POLY.exe` con `resedit` (JS puro).
- El desinstalador NSIS se extrae con `UninstallerReader` de electron-builder mediante el shim `scripts/linux-build/wine` (el mismo mecanismo que electron-builder usa en macOS). En Windows no hace falta nada de esto: `npm run dist:win`.
- Sin firma de código: Windows SmartScreen puede avisar «editor desconocido» la primera vez.

## D13 · Modo demostración
- Proveedor `FixtureProvider` con eventos ficticios deterministas. Se activa en Ajustes o con `--demo`. Siempre muestra una franja «DATOS SIMULADOS» y etiquetas en cada dato; la caché separa datos simulados y reales.

## D14 · Up/Down es el núcleo de la herramienta (0.2.0)
- Pantalla de inicio **Up/Down**: ventana actual por activo (BTC/ETH/SOL/XRP) y duración (5/15 min) con cuenta atrás, price to beat, referencia del subyacente, movimiento en pb, libro Up/Down, gráfico del token, siguiente ventana e historial resuelto. Actualización cada 5 s con caché corta.
- Descubrimiento por slug determinista (sin listados ni scraping). Up/Down emparejados por etiqueta.
- 1h/4h/diarios no tienen slug determinista conocido: fuera de V1 (se pueden abrir desde Mercados).

## D15 · Backtest Up/Down
- Reglas de decisión en segundos (`seconds_before_close`, `seconds_after_start`).
- Señal `underlying_move`: compara el subyacente con el price to beat. El price to beat se considera disponible en inicio + 10 s (conservador; la doc no fija el retardo). Velas de 1 min disponibles al cierre de la vela.
- Subyacente = Binance como **proxy** (diferencia de base con Chainlink declarada en cada reporte). Histórico de tokens a 1 min sólo en los últimos 7 días (retención documentada); más antiguo a 5 min.

## D16 · Simulador Up/Down eficiente
- El modo demostración genera el subyacente como paseo aleatorio gaussiano por minuto y precia el token Up con la probabilidad justa según la volatilidad real del simulador. Así ninguna estrategia «gana» por un artefacto del simulador (una primera versión con subyacente suave sí lo permitía: corregido antes de entregar).

## D17 · Resoluciones rápidas en el Diario
- «Buscar resoluciones» consulta los mercados de las operaciones simuladas abiertas y **propone** gana/pierde según `outcomePrices` 1/0; se aplican sólo tras confirmar. Se registran como `api-confirmada`.

## D18 · POLY predice (0.3.0)
- Modelo `poly-updown-model-1.0.0` (`src/analytics/updownModel.ts`): paseo aleatorio sin deriva. P(Up) = Φ(ln(S/K) / (σ·√τ_ef)), σ = EWMA (λ 0,94) de rendimientos de 1 min de la última hora, τ_ef ajustado porque el cierre es un TWAP de 60 s. Topes 0,5 %–99,5 %.
- Dirección (SUBE/BAJA) y recomendación son cosas distintas: la recomendación sólo es COMPRAR si VE = P − ask − comisión ≥ ventaja mínima (3 ¢ por defecto); si no, NO OPERAR. Evita presentar una predicción como «apuesta segura».
- El mismo código se usa en la pantalla en vivo, en el forward test y en el backtest (señal `model`).
- Por qué este modelo: es transparente, barato (sin modelos grandes), sólo usa datos que existen históricamente y sirve de referencia honesta. Si no supera al mercado en Brier, se sabrá en el marcador.

## D19 · Forward test automático
- Programador en el proceso principal cada 5 s mientras la app está abierta. Por par activado (por defecto BTC 15 m y 5 m) registra UNA predicción por ventana a `seconds_before_close` (60 s en 5 m, 120 s en 15 m) y nunca en los últimos 5 s; si se recomienda operar, simula la compra recorriendo el libro real con el importe configurado.
- Tras cierre + 30 s consulta la resolución y califica. Sin resolución en 3 h ⇒ `sin_resolucion`.
- El marcador separa por fuente (simulado ≠ real) y muestra N, período, acierto de dirección (modelo y mercado), Brier modelo vs mercado, calibración y P&L simulado con drawdown. Aviso de muestra pequeña hasta N=100.

## D20 · Dinero ficticio (0.4.0)
- Una cuenta por fuente (real ≠ simulado), saldo inicial 1000 USDC ficticios, editable: añadir, retirar y reiniciar (reinicio sólo sin posiciones abiertas; las estadísticas cuentan desde el último reinicio mediante `epoch`; el historial se conserva).
- Compras al libro real del momento (recorriendo asks, comisión de la ventana o 0,07 de la doc de cripto), ventas recorriendo bids (venta parcial no soportada), liquidación automática: 1 USDC por participación ganadora; sin resolución en 3 h ⇒ devolución del coste (supuesto declarado).
- «Seguir a POLY» compra el lado recomendado; con la opción de operar automáticamente, el forward test abre posiciones con importe fijo o % del saldo. Nunca se permite saldo negativo.
- El marcador de predicciones mantiene su importe fijo para que la comparación modelo/mercado no dependa del saldo.
- Backtest con capital: importe fijo o % del capital; antes de cada operación sólo se cobra lo ya resuelto (sin ganancias futuras); se reportan capital final, ROI, peor caída y operaciones saltadas por falta de saldo.

## D21 · Estética neón
- Petición del usuario: iluminación neón y animaciones. Implementado sólo con CSS (opacity/transform/filter), sin librerías: orbes de fondo, brillos, borde cónico giratorio en la predicción, pulsos, destellos al cambiar cifras.
- Interruptor «Efectos neón y animaciones» en Ajustes (`visual_fx`) y respeto de `prefers-reduced-motion`, por el PC modesto.

## D22 · Piloto automático (0.5.0)
- Petición del usuario: que POLY haga las operaciones solo y se vean las ganancias según lo aportado. Se implementa **sólo con dinero ficticio**: el piloto decide y abre posiciones en la cuenta ficticia en cada ventana de los pares elegidos, sin que el usuario pulse nada, mientras POLY esté abierto.
- **Dinero real queda fuera**: el megaprompt excluye órdenes reales, firmas, billetera y claves privadas. Operar con dinero real exigiría la clave privada de la billetera dentro de la app; no se hace.
- Dos modos: «Sólo con ventaja» (recomendado; compra únicamente si VE tras comisión ≥ ventaja mínima, opera poco) y «Seguir la predicción» (compra casi cada ventana el lado con P ≥ 50 % + confianza mínima, si su precio ≤ precio máximo). El segundo opera mucho y la comisión pesa: sólo el marcador con N grande dirá si gana.
- Cada decisión queda registrada con su motivo («operó Up…» / «no operó: …») y se muestra en «Registro del piloto automático»; cuenta atrás hasta la próxima decisión.
- La cuenta muestra «Aportaste X → ahora tienes Y» y la ganancia en USDC y % sobre lo aportado (aporte = saldo inicial + depósitos − retiros desde el último reinicio; «ahora» = saldo + valor de posiciones abiertas).

## D23 · Actualización manual desde archivo (0.6.0)
- Petición del usuario: poder actualizar a mano buscando el instalador en sus archivos. Sigue sin canal remoto (no se inventa servidor ni URL): el archivo lo elige el usuario (diálogo de Windows) o POLY lo encuentra en Descargas, Escritorio o Documentos (3 niveles de carpeta, sólo nombres `POLY-Setup-<versión>.exe`).
- Antes de permitir instalar: recursos de versión del PE (`ProductName` = POLY; versión del archivo = versión del nombre), versión más nueva o igual (volver atrás bloqueado: el esquema de la base ya es más nuevo), tamaño mínimo, SHA-256 y comparación con `SHA256SUMS.txt` si está al lado. Sin firma de código: se avisa de SmartScreen.
- Sólo se pueden inspeccionar o lanzar rutas que el usuario eligió o que POLY encontró en la sesión (no rutas arbitrarias enviadas desde la interfaz). Al instalar se recalcula el hash (si el archivo cambió, se rechaza), se pide confirmación nativa, se guarda una copia de la base y se lanza el Setup; POLY se cierra para que el instalador pueda reemplazar archivos. Los datos (`%APPDATA%\POLY`) los conserva el instalador como siempre.
- La función existe a partir de 0.6.0: para llegar a 0.6.0 hay que ejecutar ese Setup a mano una vez.

## D24 · Repositorio en GitHub (2026-12-14)
- El megaprompt decía no crear repositorio remoto «en esta etapa». El usuario pidió expresamente subir el código a su repositorio `https://github.com/samiljimenezy/Poly`; se sube a petición suya.
- Se suben el código fuente, pruebas, documentación, scripts, icono y `releases/0.6.0/` con el instalador **partido en 2 trozos** (`POLY-Setup-0.6.0.exe.part1/.part2`, < 100 MB cada uno, el límite por archivo de GitHub) más `UNIR.cmd` (une y comprueba el SHA-256), `SHA256SUMS.txt` y `NOTAS-RELEASE.md`. Instrucciones en `releases/README.md`. No se suben `node_modules/`, `app/`, `dist/` ni las versiones 0.1.0–0.5.0 (decisión del usuario: sólo la última).
- Desde esta sesión no se pudieron usar Git LFS (la subida al almacenamiento de GitHub fue rechazada: «Authorization error») ni GitHub Releases (bloqueado para este tipo de sesión). No se intentó rodear esos bloqueos. `releases/subir-releases.ps1` (sólo en la carpeta local) crea las Releases desde el PC del usuario con su propia sesión de `gh`, si las quiere.
- No hay secretos en el repositorio (POLY no guarda claves).


## D25 · Corrección del modelo y del backtest Up/Down (2026-12-14, modelo 1.1.0, motor 1.4.0)
- **Diferencia de base**: el modelo 1.0.0 comparaba el precio de Binance con el price to beat de Chainlink. En 576 ventanas reales de BTC 5m (12–14 dic 2026) Binance cotizó ~6 pb por encima (p5 3,9 · p95 7,9), tanto como el movimiento típico de una ventana (6,6 pb): predecía Up el 72 % de las veces cuando ocurría el 49 %. Ahora la referencia es el promedio de Binance en los mismos 60 s que fijan el price to beat. Sin ese promedio no se predice.
- **Último minuto**: el cierre es un TWAP de 60 s; la parte transcurrida ya es fija y entra en el cierre esperado. Sin precios por segundo en ese tramo no se predice.
- **Precio atrasado en el backtest**: `/v2/prices-history` da el precio al inicio del bucket, pero se usaba como precio de entrada 60 s después. Eso inventaba ganancias. Ahora se toma en su instante y se excluye la ventana si el precio tiene más de 5 s en la decisión (`UPDOWN_MAX_PRICE_AGE_SECONDS`). Consecuencia: sólo se pueden probar decisiones en múltiplos de 60 s (300 s en ventanas de más de 7 días).
- **Fuga del resultado**: el histórico de un mercado resuelto termina con un punto de liquidación (0/1) que puede llevar hora anterior al cierre (123 de 576 ventanas). Se descarta junto al último tick.
- El marcador sólo cuenta predicciones de la versión actual del modelo; las anteriores se conservan en la base.
- **Qué NO demuestra**: en la misma muestra, el modelo corregido empata con el mercado en Brier. No hay evidencia de ventaja tras comisiones.

## D26 · Compra automática del último minuto y frenos (2026-12-14, contrato 1.7.0)
- Petición de los usuarios: comprar solo cuando la confianza supere un mínimo cerca del cierre. Sólo con **dinero ficticio**.
- Modo `late`: reevalúa cada 5 s entre 60 y 15 s antes del cierre y compra como máximo una vez por ventana. Exige a la vez probabilidad ≥ 90 %, ventaja ≥ mínimo calculada con el coste real por participación (libro recorrido + comisión) y libro suficiente para todo el importe. Si los datos llegan fuera del tramo, no compra.
- Frenos en todos los modos: pérdida máxima diaria (50 USDC; cuenta las posiciones abiertas como perdidas, por lo que no se rebasa) y 4 pérdidas seguidas. El día es UTC; el usuario puede reanudar antes. No cuentan las compras manuales.
- Los pares se revisan en paralelo: con cuatro pares, la revisión en vivo bajó de 3,5 s (máx. 11,3) a 1,9 s de mediana (máx. 4,5).
- **Límite observado en vivo (2026-12-14)**: en 6 ventanas × 4 pares no hubo ninguna compra. Cuando el resultado está casi decidido, el libro del lado probable suele quedarse sin vendedores (p. ej. 99 bids a 0,99 y 0 asks), comprobado en la respuesta directa de `/books`. Una probabilidad ≥ 90 % a menudo no se puede comprar.
- Los valores por defecto son un punto de partida sin validar. El backtest no puede probar decisiones entre minutos: este modo se mide en vivo.

## D27 · Modo de medición (2026-12-14, contrato 1.8.0, esquema v5)
- Objetivo: saber si hay ventaja **antes** de cualquier otra cosa. No compra, ni con dinero ficticio; funciona aunque el piloto esté apagado y comparte con él la descarga.
- **Reglas congeladas** por medición (umbrales, importe, pares, versión del modelo). Un modelo nuevo la cierra sola. Así no se mezclan reglas distintas.
- La decisión usa el precio visto; la ganancia se calcula con el precio 1,5 s después, recorriendo el libro para todo el importe y con comisión. Si la segunda lectura falla, esa compra se excluye y queda marcada.
- **Margen de error agrupado por instante de cierre**: BTC, ETH, SOL y XRP se mueven juntos; contarlos como independientes fingiría más muestra.
- **Veredicto sólo a 60 s**, fijado de antemano, con ≥ 2000 ventanas distintas, ≥ 100 compras y ≥ 10 pérdidas. Los demás instantes son exploratorios.
- La agitación (movimiento de 5 min frente al de 1 h) se mide por tercios y no filtra nada.
- Prueba con la app y la API reales (2026-12-14, 26 min, dinero ficticio, 16 operaciones): saldo cuadrado al céntimo, sin errores de pantalla, y se recuperó sola de un corte de red. Destapó un fallo: sin vendedores, «Mercado dice» usaba un precio indicativo atrasado (19,5 % con el libro en 99 %), lo que también hacía parecer peor al mercado en el marcador. Corregido: se usa el mejor precio que quede en el libro.

## D28 · Base de la 0.8.0 (2026-12-15)
- En la carpeta del usuario el código era 0.6.0 (idéntico al de `main`) y había un Setup 0.7.0 (el de la rama `lenin/0.7.0`, SHA-256 `873b9fea…484e`). La 0.7.0 ya está publicada con el esquema v5; quien la instaló tiene su base en v5. Construir sobre 0.6.0 y reutilizar el número v5 rompería esas bases.
- Decisión: la 0.8.0 parte del código de `lenin/0.7.0` (incluye la corrección del modelo y del backtest) y añade la migración **v6**. Probado: base real de 0.7.0 (v5) → v6 con copia previa y sin pérdida de datos; también 0.1.0 → v6.

## D29 · Piloto de prueba Up/Down 5 min (2026-12-15, contrato 1.9.0, esquema v6)
- Objetivo del usuario: ver con dinero ficticio qué haría un piloto que **compra en cada ventana**, no sólo cuando hay ventaja. Sólo una moneda (BTC, ETH o SOL), sólo ventanas de 5 minutos.
- En el instante elegido (15–280 s antes del cierre; tolerancia de 20 s tras la hora programada para reintentos) elige el lado con P ≥ 50 % del modelo (empate exacto ⇒ Up por regla fija) e intenta comprar **aunque el análisis de ventaja diga NO OPERAR**. Se guardan por separado la dirección prevista (SUBE/BAJA), la recomendación por ventaja (OPERAR/NO OPERAR) y el motivo, para que no parezcan contradictorios.
- Importe = % entero del saldo disponible **en ese momento**, comisión incluida, redondeado a la baja al céntimo; se ajusta recorriendo el libro para que el coste real (llenado + comisión) nunca supere ese importe. Si el libro no alcanza, compra lo que haya (como una orden que se llena parcialmente) y lo dice; si no llega al mínimo de 1 USDC, no compra.
- Nunca inventa una compra: sin ventana, sin datos, sin ask, saldo o importe insuficiente, o fallo de la API ⇒ fila «intento sin compra» con el motivo. Un fallo de la API se reintenta dentro de la tolerancia antes de registrarse.
- Una decisión por ventana y fuente (`UNIQUE(source, slug)`), guardada en disco al instante: un reinicio no repite la compra. Si POLY no estaba abierto a la hora (pasada la tolerancia), esa ventana no se decide.
- Los cambios de moneda, % o momento rigen desde la primera ventana que aún no llegó a su decisión; la pantalla dice cuál.
- El piloto antiguo multipar de ≤0.7.0 (modos `edge`/`direction`/`late`, frenos) queda **apagado** al actualizar para no duplicar compras; su código y sus pruebas se conservan. El marcador y el modo de medición siguen igual. El piloto de prueba no usa los frenos: el objetivo es un intento por ventana.
- El mínimo de 1 USDC es un supuesto prudente sobre el mínimo de Polymarket para compras a mercado; si cambia, es una constante (`PILOT_MIN_ORDER`).

## D30 · Sin resolución no se inventa resultado; cuenta desglosada (2026-12-15)
- Hasta 0.7.0, una posición sin resolución publicada a las 3 h se cerraba devolviendo el coste (pnl 0): un supuesto que parecía un resultado. Ahora la posición **sigue abierta** (el dinero sigue comprometido) y se vuelve a consultar con espera creciente (cada paso los primeros 15 min, cada minuto hasta 2 h, luego cada 10 min) y con el botón «Volver a verificar». En pantalla aparece «sin resolución todavía».
- Las filas antiguas cerradas así (`sin_resolucion`) se cuentan aparte (`legacy_assumed`), no entran en el resultado realizado y se corrigen solas (saldo y movimiento) si la fuente publica el resultado oficial.
- Ganada/perdida sólo con resultado oficial (`outcomePrices` 1/0 en Gamma con el mercado cerrado).
- La tarjeta «Aportaste → ahora tienes» sumaba el coste de lo abierto al saldo, así que no reflejaba cambios de precio. Ahora: capital aportado, disponible, comprometido, valor estimado (venta simulada a los bids actuales con comisión, sólo si absorben toda la posición y la ventana sigue abierta), realizado, no realizado y total con %, marcando cuándo hay estimación. Lo no valorable no se pone a 0 ni al coste.

## D31 · Up/Down sencillo (2026-12-15)
- La pantalla principal responde sólo: qué moneda prueba, cuándo decide, cuánto usará, qué compró y por qué, cuánto ganó o perdió. Lo técnico (predicción detallada, libro, gráficos, compra manual, marcador) queda en «Vista técnica», plegada, sin cambios de lógica.
- Eliminado sólo lo que era presentación del piloto antiguo: las tarjetas `Autopilot`, `ActivityFeed` y la `AccountCard` antigua del renderer. Los servicios que las alimentaban (`forward`, `paper`) siguen y están probados.
- Historial con «Ver detalles de la decisión» (todos los campos guardados) y «Exportar historial» a CSV o JSON; el archivo se elige con el diálogo de Windows (por defecto en Documentos) y los datos viven en `%APPDATA%\POLY`, no junto al programa.

## D32 · Base de datos dañada por un apagado; guardado duradero y recuperación (2026-12-15, 0.8.1)
- Incidente real (PC del usuario, 2026-12-14): `poly.sqlite` quedó con su tamaño (71,6 MB) pero **todo a ceros**; la 0.8.0 no pudo abrirlo («file is not a database»). El registro muestra la 0.7.0 funcionando hasta las 21:13 UTC, el archivo escrito a las 21:17 y nada más hasta el arranque de la 0.8.0: el equipo se apagó o reinició justo después de un guardado.
- Causa (desde 0.1.0): el guardado escribía `*.tmp` y renombraba **sin forzar los datos a disco (fsync)**. Windows puede registrar el tamaño y el renombrado antes de escribir los datos; tras un corte queda un archivo de ceros.
- Agravante: el 99 % de la base era caché HTTP (153 respuestas, 70 MB) y se reescribía entera en cada guardado, cada pocos segundos.
- Corrección: (1) `fsync` del temporal antes de renombrar; (2) guardados agrupados (como mucho uno cada 2 s; las decisiones del piloto se guardan al instante); (3) copia automática horaria en `backups/poly-auto-*.sqlite` (se conservan 24); (4) las respuestas de caché > 256 KB sólo se guardan en memoria y al arrancar se eliminan de la base las grandes y las vencidas hace > 7 días, con VACUUM (base real: 71 MB → 1,3 MB); (5) al arrancar se comprueba la base (cabecera, `quick_check`, esquema) y, si está dañada, un diálogo ofrece restaurar la copia válida más reciente o empezar de cero. El archivo dañado nunca se borra: se aparta como `poly-danada-<fecha>.sqlite`.
- Probado con los archivos reales del usuario (el de ceros y la copia `antes-de-migrar-v4-a-v5` de las 16:08): detecta «lleno de ceros», restaura, migra a v6 y la cuenta de 10 USDC aparece intacta. Lo registrado entre las 16:08 y las 17:17 (hora de Bolivia) no se puede recuperar: el archivo dañado no contiene ningún dato.

## D33 · El piloto de prueba no compraba: reintento hasta el cierre, mínimo corregido, 180 s por defecto (2026-12-15, 0.8.2)
- Datos reales del usuario (0.8.1, BTC 5 min, 10 % de 10 USDC, decisión a 60 s): **25 ventanas, 25 «intentos sin compra»**. 18 por «nadie vendía» el lado elegido (a 60 s del cierre el resultado solía estar casi decidido y no había ofertas de venta del lado ganador) y 6 por un **error propio**: el mínimo de 1 USDC se comparaba con el coste tras ajustar la comisión (0,99) cuando el importe decidido era 1,00, así que nunca podía comprar.
- En las predicciones guardadas en su equipo: a ~60 s había vendedor del lado elegido en 42 de 111 ventanas de 5 min (38 %); en las de 15 min a ~120 s, en 27 de 36 (75 %).
- Cambios: (1) el mínimo se aplica al importe decidido (saldo × %); con libro escaso compra lo que haya y lo dice; (2) si en el momento programado nadie vende, **no se rinde**: vuelve a consultar cada paso (~5 s) hasta 10 s antes del cierre y compra en cuanto aparece una oferta; si no aparece nunca, lo registra al final con el número de intentos; los fallos de la API se tratan igual; (3) momento por defecto: 180 s antes del cierre; quien tenía el valor por defecto antiguo (60 s) pasa a 180 s una sola vez, con aviso en pantalla; un valor elegido distinto se respeta.
- Sigue sin inventar compras: si nadie vende, en Polymarket real tampoco se podría comprar.
- Panel del piloto: saldo disponible, ganancias/pérdidas (total y %, cobrado), dinero en operaciones abiertas y contadores de compras, ganadas, perdidas y sin compra.

## D34 · Mercado en vivo dentro del piloto (2026-12-15, 0.9.0, contrato 1.10.0)
- Petición del usuario: ver en POLY lo que muestra Polymarket en la página Up/Down de 5 min, en tiempo real: precio actual de la moneda, gráfica, precio a superar, Up/Down en ¢ y el libro (quién compra y quién vende).
- Precio: Chainlink por el RTDS público de Polymarket (el que usa para resolver). Si Chainlink no envía en 30 s, Binance por el mismo canal; sin canal, Binance por REST. La fuente se muestra siempre; cuando no es Chainlink, con aviso. En demostración, todo simulado (no se conecta al canal real).
- El canal sólo se abre mientras se mira la pantalla (se cierra tras 90 s sin peticiones), reconecta con espera creciente y tras 45 s sin datos. No escribe en la base: se consulta cada segundo y vive en memoria (después de D32, nada que se pida cada segundo debe tocar el disco).
- El nuevo canal PolyBolt exige credenciales de la API creadas con la billetera: no se usa (D2). Si Polymarket retira RTDS, el precio pasará a ser de Binance, marcado.
- Libro y «lo que dice Polymarket»: `POST /books` cada segundo (caché 0,8 s); probabilidad de Up = punto medio del libro de Up (si falta, precio indicativo de Gamma).

## D35 · El piloto de prueba ejecuta siempre su decisión (2026-12-15, 0.9.1, contrato 1.11.0, esquema v7)
- Historial real del usuario (0.9.0): tras una pérdida el saldo quedó en 9,60 USDC y 10 % = 0,96 < 1 USDC ⇒ todas las ventanas siguientes «sin compra»; y cuando el resultado ya estaba casi decidido (P ≈ 99 %), nadie vendía el lado elegido ⇒ «sin compra». El usuario pide que el piloto de prueba ejecute siempre la decisión para poder hacer pruebas.
- Mínimo: si saldo × % < 1 USDC pero el saldo alcanza, se usa 1 USDC (y se dice). Con saldo < 1 USDC no compra (motivo: añadir fondos).
- Nadie vende (opción `no_seller`, por defecto `assume`): compra en el momento programado a un **precio supuesto pesimista** — 0,99, o la mejor compra + 0,001 si ya está en 0,99 (máx. 0,999) —, con comisión, y la marca `fill_mode = 'supuesto'`. Es el peor precio razonable: el resultado no sale mejor de lo que sería posible. El historial, los detalles, el contador del panel y la exportación lo distinguen; en Polymarket real esa compra no habría sido posible en ese momento. Con `wait` se mantiene el comportamiento de 0.8.2 (reintentar hasta 10 s antes del cierre y, sin vendedor, no comprar).
- Migración v7: `pilot_decisions.fill_mode` (`libro`|`parcial`|`supuesto`); las compras anteriores se marcan `libro` o `parcial`. Probado con la base real del usuario (v6 → v7: 4 compras marcadas, 37 intentos intactos, configuración conservada).

## D36 · Conexiones públicas de Polymarket necesarias (2026-12-15, 0.10.0, contrato 1.12.0)
- Petición del usuario: conectar todas las conexiones necesarias. Se añaden las dos públicas que completan el bloque en vivo: el **canal de mercado en tiempo real** del CLOB (libro y operaciones al instante) y **`/v2/trades`** de la Data API (últimas operaciones de la ventana).
- El libro del canal sustituye a `POST /books` mientras el canal esté conectado y tenga los dos libros; si no, se vuelve al REST (cada segundo). La pantalla dice cuál se usa. Las operaciones del canal y de la Data API se combinan sin duplicar.
- No se usan, a propósito: canal de usuario, órdenes, RFQ, relayer y PolyBolt (cuenta o billetera, D2); deportes, perps y bridge (no aplican a Up/Down).
- Todo en memoria (D34): nada de esto escribe en la base. Las operaciones imposibles (tamaño ≤ 0 o precio fuera de (0,1)) se descartan.


## D37 · Laboratorio con historia pública de Binance (2026-12-15, 0.11.0, contrato 1.13.0, esquema v8)
- Fase 1 de la guía hasta la 1.0.0. Pregunta: ¿algún modelo predice las ventanas de 5 min mejor que el modelo base (paseo aleatorio, μ = 0)?
- Historia: archivos diarios públicos de `data.binance.vision` (velas de 1 s del contado; 1 min de futuros USD-M), verificados con su `.CHECKSUM` (sha256). Horas en µs (contado desde 2025) o ms, detectadas por magnitud. Lector zip propio (sin dependencias nuevas).
- Las velas crudas NO se guardan. Sólo filas de aprendizaje (señales en 6 momentos de cada ventana + resultado), comprimidas por moneda y día en `<datos>/lab/<real|simulado>/`, FUERA de la base SQLite (que se reescribe entera al guardar; ver D32). La base guarda sólo análisis (`lab_runs`) y modelos (`models`).
- La fábrica de señales (`src/analytics/features.ts`) es la misma para historia y vivo. Prueba automática: cambiar cualquier dato posterior al instante no cambia ninguna señal.
- Evaluación «hacia delante»: tramos consecutivos de ≥ 7 días; se entrena con los anteriores y se prueba con el siguiente. Modelo: regresión logística L2 por momento (300, 240, 180, 120, 60, 30 s), con la probabilidad del modelo base como una señal más.
- Sin libro histórico de Polymarket, las compras simuladas usan precios SUPUESTOS (50 ¢ al abrir; después, el precio justo del modelo base) y se marcan aproximadas. Resultado reconstruido con Binance (Polymarket usa Chainlink): se informa cuántas ventanas cerraron «al filo» (< 1 pb).
- Veredicto: verde sólo si mejora con z ≥ 2 en ≥ 3 momentos sin empeorar en ninguno y alguna compra simulada gana con margen; rojo si empeora o pierde; gris en otro caso.
- El modelo final (entrenado con todo) queda activo en `models` para el pronóstico en vivo (Fase 3).

## D38 · El piloto pasa a «sólo con ventaja» por defecto (2026-12-15, 0.11.0, contrato 1.13.0)
- Estrategia `ventaja`: evalúa los DOS lados al precio real recorriendo el libro con el importe decidido (comisión incluida) y compra el de mayor ventaja si ≥ `min_edge_pts` (3 por defecto) y el precio medio ≤ `max_price` (0,90). Desde el momento de decisión sigue mirando cada paso y compra en el primer momento con ventaja; si no aparece, «intento sin compra» con el motivo.
- «Comprar siempre» (comportamiento 0.9.1) queda como opción para pruebas. Quien actualiza desde ≤ 0.10.0 pasa a `ventaja` con un aviso que puede cerrar (D33 usa el mismo mecanismo).

## D39 · Recolector de señales en vivo (2026-12-15, 0.12.0, contrato 1.14.0, esquema v9)
- Fase 2. Para BTC, ETH y SOL, mientras POLY está abierto: búfer de 2 h de velas de 1 s del contado (las MISMAS que la historia, por `/api/v3/klines?interval=1s`) y de 1 min de futuros; en cada momento medido se graban las señales de la fábrica común + extras sólo disponibles en vivo (libro top-5 de Binance, financiamiento y precio de marca, interés abierto, liquidaciones, Coinbase, Chainlink, noticias, calendario) + la probabilidad de Polymarket en ese instante.
- Consulta por petición en cada momento (no sockets permanentes) salvo liquidaciones (socket público de futuros) y Chainlink (RTDS ya existente). Más simple y se reanuda solo.
- Filas pendientes en SQLite (`signal_pending`, sobreviven a reinicios); completas, en `<datos>/lab/<modo>/vivo/<moneda>/<día>.json.gz`. Resultado OFICIAL de Polymarket; si no se publica en 3 h, el reconstruido con Binance, marcado `official: false`.
- Calendario: JSON semanal público de Forex Factory (fuente no oficial), sólo EE. UU. impacto alto; ventana de −5 a +30 min. Titulares: RSS públicos (sólo título y hora). «Modo noticia»: ≥ 3 titulares de cripto en 15 min o un movimiento de ≥ 4 desviaciones en 1 min; dura 10 min.
- Modo recolector: bandeja junto al reloj (cerrar la ventana la oculta), `powerSaveBlocker('prevent-app-suspension')`, inicio con Windows (`--recolector`, oculto). Todo configurable; sin servidor 24/7 (D2): sólo mientras el equipo y POLY estén encendidos.
- «Borrar historia» del Laboratorio no borra las filas en vivo (no se pueden volver a descargar).

## D40 · Pronóstico 5 min (2026-12-15, 0.13.0, contrato 1.15.0, sin cambio de esquema)
- Fase 3. P(SUBE) en cualquier segundo: señales de la fábrica común con los datos del recolector → regresión logística del Laboratorio (la del momento medido más cercano) → calibración isotónica ajustada con sus predicciones FUERA de muestra → en eventos del calendario, logit ÷ 1,5 → mezcla con Polymarket en logit con peso w de POLY.
- w se ajusta (rejilla 0–1, pérdida logarítmica) con las filas en vivo que tienen pronóstico, precio de mercado y resultado oficial (mín. 200); hasta entonces 0,5. El piloto usa la mezcla (conservadora); la pantalla muestra también la opinión propia de POLY y la diferencia con el mercado en puntos.
- Reentrenamiento diario en segundo plano: el Laboratorio aprende de la historia + filas en vivo (éstas sustituyen a la historia reconstruida en sus días, porque traen el resultado oficial). Siempre probado hacia delante.
- Precio esperado al cierre: K·exp(Φ⁻¹(p)·σ·√τ_ef) y ±1 desviación; es la lectura en precio de la misma probabilidad, no un segundo modelo.
- Piloto «pronóstico»: vigila desde el segundo 20 de la ventana hasta 10 s antes del cierre y compra en el primer momento con ventaja ≥ mínimo (doble con «modo noticia»); nunca durante un evento del calendario. Mismo precio real recorriendo el libro y mismo tope que «ventaja».
- Marcador «POLY contra Polymarket»: aciertos y Brier de la opinión calibrada de POLY frente al precio medio de Up EN EL MISMO SEGUNDO, por momento; veredicto sólo con ≥ 1000 casos oficiales (verde: z ≥ 2 y compras simuladas que ganan con margen).
- No hace falta migración: el modelo, su calibración y el peso viven en `models.params` y `settings`; los pronósticos por momento, en las filas en vivo (`p_model`).

## D41 · Modelos preentrenados como complemento local opcional (2026-12-15, 0.14.0, contrato 1.16.0)
- Fase 4. Chronos (Amazon, Apache 2.0) ya entrenado, sin entrenarlo (el megaprompt prohíbe entrenar modelos grandes). Por defecto `amazon/chronos-3-mini` (46 M parámetros, ~93 MB, pensado para CPU; publicado el 6-dic-2026 y, según sus autores, más preciso que Chronos-2); `--modelo amazon/chronos-2` como alternativa.
- No cabe en el instalador (PyTorch): complemento aparte en `tools/poly-modelos` (incluido en el instalador como recurso): `instalar.bat` crea un entorno de Python con PyTorch CPU y `chronos-forecasting>=3.0`; `iniciar.bat` levanta un servidor SÓLO en 127.0.0.1:8765. Protocolo JSON propio (`/salud`, `/pronostico` con cuantiles del último paso). Modo `--falso` sin modelo para probar la conexión.
- Este entorno no llega a Hugging Face: el modelo real NO se ha probado aquí; sí el protocolo, con el script real en modo `--falso` (prueba automática).
- P(SUBE) = 1 − F(K) interpolando entre cuantiles del precio a 10 s de paso, hasta la mitad del promedio final; contexto: 1 h de precios cada 10 s.
- Prueba con la historia: el Laboratorio guarda desde 0.14.0 el precio cada 10 s de cada día (`c10`); se compara con el modelo base en ventanas recientes (ninguno se entrenó con ellas). Historia procesada antes de 0.14.0 no sirve para esta prueba.
- Entra en el pronóstico sólo si, con ≥ 300 filas en vivo, el apilado logístico «POLY + preentrenado» mejora a POLY solo en el 30 % más reciente con z ≥ 1,5. Si no, queda apagado. Se reevalúa cada día.

## D42 · Torneo de pilotos en sombra (2026-12-15, 0.15.0, contrato 1.17.0, esquema v10)
- Fase 5. Cinco estrategias (A siempre, B favorito de Polymarket, C pronóstico, D pronóstico + preentrenado, E cazador de libro atrasado) en las mismas ventanas de la moneda del piloto, cada una con 10 USDC ficticios PROPIOS (`tournament_trades`). Precio real recorriendo el libro con comisión; resultado oficial; sin tocar la cuenta ficticia principal.
- Cambio respecto de la guía: el piloto principal NO se convierte en el piloto A. Sigue con su cuenta y su historial; el torneo corre aparte para que comparar estrategias no altere lo que el usuario ya configuró.
- Tamaño: A y B, 10 % del saldo; C, D y E, Kelly/4 con mínimo 1 USDC y máximo 10 % del saldo, y comprobación de la ventaja con el precio medio real.
- E «cazador»: sólo si el precio se movió ≥ 1 desviación en 10 s y el precio medio de Up en Polymarket lleva ≥ 10 s sin cambiar; ventaja ≥ 5 puntos con el modelo base. Es la idea de los bots rápidos a escala de POLY (pasos de 5 s), no arbitraje de milisegundos.
- Up + Down < 1 USD con comisión: se registra el evento (`arb_events`) y su duración; no se compra.
- Semáforo por piloto: gris con < 300 compras resueltas; verde si el margen al 95 % de la ganancia por dólar queda por encima de 0; rojo si pierde (o, desde 30 compras, si pierde con claridad).

## D43 · Calidad (2026-12-15, 0.16.0, sin cambio de esquema)
- Fase 6. Mantenimiento al arrancar: pendientes del recolector con más de 48 h se descartan (ya no hay precios para reconstruirlos) y los eventos «Up + Down < 1» de más de 90 días se borran. Las filas en vivo resueltas se conservan (son pequeñas y no se pueden volver a descargar).
- Exportación completa: «Exportar todo» incluye las tablas nuevas (Laboratorio, modelos, pendientes, torneo, eventos) y se vuelven a importar; nuevos CSV de señales en vivo y del torneo.
- Pantalla Up/Down ordenada: piloto → pronóstico → operación y cuenta → mercado en vivo → marcador → torneo → historial; lo técnico, plegado.
- Prueba de actualización con una base REAL creada por 0.10.0 (`tests/fixtures/db-app-0.10.0.sqlite`, esquema v7) además de 0.1.0 y 0.7.0.
- Guía de usuario: `docs/GUIA_USUARIO.md`.
- Prueba larga: aquí sólo se puede acelerar (app real en modo demostración bajo xvfb, midiendo memoria); los 14 días seguidos son en el PC del usuario.

## D44 · Veredicto y versión «candidata a 1.0.0» (2026-12-15, 0.17.0, contrato 1.18.0)
- Fase 7. Pantalla «Veredicto»: junta Laboratorio, marcador en vivo y torneo; comprueba las 7 condiciones de la guía (2000 ventanas en vivo, 300 compras del mejor piloto, calibración medida, comparación con Polymarket con margen, Laboratorio y vivo en la misma dirección, 14 días sin errores graves, pruebas y documentación) y da una recomendación aplicable con un botón: «Pronóstico 5 min» si un piloto C/D/E está en verde y el veredicto en vivo es verde; si no, piloto en observación (apagado; todo lo demás sigue midiendo). Nunca recomienda dinero real.
- Errores graves: cada `log('error')` del núcleo suma al contador del día (`settings.errors_by_day`, 60 días). Un día cuenta como estable si tiene filas en vivo y ≤ 5 errores.
- Numeración: las condiciones de la 1.0.0 se miden en días de uso real; no se pueden cumplir en el entorno de desarrollo. Esta versión es la 0.17.0 («candidata»): cuando la pantalla Veredicto marque las 7 condiciones, el mismo programa se publica como 1.0.0 sin cambios de código (sólo el número), como dice la guía.
- Informe exportable en Markdown o JSON.

## D45 · Correcciones con datos reales del usuario (2026-12-18, 0.18.0, contrato 1.19.0, sin cambio de esquema)
Hallazgos en los datos reales de 0.17.0 (91 días de BTC en el Laboratorio y 1 h de recolector):
- La ganancia simulada «al abrir» suponía comprar a 50 ¢. Es falso: las ventanas cotizan ANTES de abrir (en vivo, el precio de Up al abrir estaba entre 0,21 y 0,75) y en 36 ventanas el precio de Polymarket acertó el 69 % contra el 53 % de POLY. Se elimina todo precio supuesto.
- El Laboratorio baja ahora los precios REALES de Polymarket de los días recientes (`pm_days`, 0–30; por defecto 7): evento por slug (token de Up, precio a superar y resultado OFICIALES) + historial público de precios del token (velas de 1 min desde 10 min antes de abrir). Precio en t = última vela que terminó antes de t. Reanudable por día (`<datos>/lab/<modo>/pm/`).
- La pregunta del veredicto pasa a ser «¿POLY añade algo al precio de Polymarket?»: combinación logística «POLY + mercado» aprendida con el 60 % más antiguo de las ventanas con precio y probada en el 40 % más reciente; compras simuladas al precio real (precio medio, sin recorrer el libro: aproximadas). Verde sólo si mejora al mercado (z ≥ 2) en ≥ 2 momentos y alguna compra gana con margen. Donde se conoce el resultado oficial se usa en vez del reconstruido con Binance, y se informa cuánto coinciden.
- En vivo, si el Laboratorio aprendió esa combinación, el pronóstico la usa en lugar de la mezcla 50/50.
- Reglas oficiales (fuentes públicas): resuelve con un flujo TWAP de Chainlink; el precio a superar es el valor del flujo al inicio. POLY guarda el precio a superar OFICIAL de cada ventana y, sin canal de Chainlink, mide la diferencia Chainlink−Binance con él.
- El canal público de precios de Polymarket (RTDS) no enviaba datos: tras reconectar, el dato viejo hacía cerrar la conexión nueva a los 5 s (849 reconexiones en una hora). Corregido: el silencio se cuenta desde la apertura y los silencios seguidos se reintentan a 45 s, 90 s… hasta 10 min.
- Demasiadas consultas (≈600 fallos y 22 rechazos 429): capa compartida del proveedor (`src/connectors/shared.ts`) que reutiliza respuestas recientes (evento 15 s, libros 2 s, operaciones 5 s, historial 30 s), une peticiones iguales en curso y limita a 4 simultáneas. La lectura de la medición tras la demora usa el proveedor sin caché.

## D46 · POLY 24/7 en un servidor gratis (2026-12-19, 0.19.0, sin cambio de esquema ni de contrato)
- Cambio de alcance pedido por el usuario: el plan original excluía servidores encendidos 24/7. Se añade como OPCIÓN; POLY sigue funcionando igual en el PC y sigue con dinero ficticio.
- No se reescribe POLY para la nube: se ejecuta la MISMA app Electron en Linux con pantalla virtual (Xvfb). Cloudflare Workers no puede mantener un programa de escritorio prendido.
- Servidor recomendado: Oracle Cloud Always Free, Ampere A1 (arm64), 2 OCPU / 12 GB como máximo (límite vigente desde 2026; pasarse desactiva las máquinas gratis). Paquete `POLY-<v>-linux-arm64.tar.gz` (electron-builder `--linux tar.gz --arm64`), partido en partes de 61 MB en `releases/<v>/` como el instalador de Windows.
- Modo servidor (`--servidor` o `POLY_SERVIDOR=1`): sin bandeja ni bloqueo de suspensión, ventana del tamaño de la pantalla virtual (no hay gestor de ventanas), SIGTERM/SIGINT cierran como «Salir».
- Seguridad: POLY corre como usuario de sistema `poly`, no como root, y CONSERVA el sandbox de Chromium (`chrome-sandbox` root 4755; nunca `--no-sandbox`). El visor (x11vnc + noVNC) escucha sólo en 127.0.0.1 y lleva clave; el acceso externo es por túnel de Cloudflare (sin puertos abiertos) con Cloudflare Access limitado al correo del usuario. El token del túnel se pide sin mostrarlo y nunca va al repositorio.
- El script comprueba la SHA-256 de cada parte y del paquete unido antes de instalar.
- Corrección encontrada al probar el cierre con SIGTERM: con `app.quit()` (bandeja «Salir», SIGTERM) Electron no emite `window-all-closed`, así que la base no se guardaba al salir. Ahora se cierra y guarda una sola vez en `window-all-closed` o en `will-quit`.
- Comprobado aquí con el paquete Linux x64 (misma configuración: usuario sin privilegios, sandbox, Xvfb, x11vnc, noVNC, modo servidor, cierre con SIGTERM guardando la base). El paquete arm64 sólo se pudo verificar por formato (ELF aarch64); systemd, Oracle y el túnel se prueban en el servidor del usuario.
