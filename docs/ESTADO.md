# Estado de POLY

**Última actualización:** 2026-12-19 · **Versión actual:** 0.19.0 (esquema SQLite v10, contrato 1.19.0, modelo `poly-updown-model-1.1.0`, motor `poly-backtest-1.4.0`)

## Novedades 0.19.0 — POLY 24/7 en un servidor (D46)

| Módulo | Estado | Evidencia |
|---|---|---|
| Paquete Linux arm64 para Oracle Cloud Ampere A1 | ✅ compilado (ELF aarch64) · ⏳ ejecutarlo en el servidor del usuario | `releases/0.19.0/POLY-0.19.0-linux-arm64.tar.gz.part1/2` |
| Modo servidor (`--servidor`): sin bandeja, pantalla completa, cierre con SIGTERM | ✅ probado con el paquete Linux x64 bajo Xvfb, usuario sin privilegios y sandbox | `src/main/main.ts` |
| Script de instalación (pantalla virtual, visor sólo local, túnel de Cloudflare, servicios) | ✅ shellcheck limpio; descarga + huellas + instalación probadas con un servidor HTTP local; unidades verificadas con `systemd-analyze` · ⏳ systemd real y túnel | `tools/servidor/poly-servidor.sh` |
| Guardar la base al «Salir» desde la bandeja o con SIGTERM | ✅ corregido (antes no se guardaba) | prueba manual SIGTERM: archivo guardado al cerrar |
| Pruebas 0.19.0 | ✅ | `npm test` 206/206, typecheck, E2E 46/46 (una corrida falló por la espera del pronóstico simulado; también pasa con la 0.18.0 en la misma corrida) |

Instaladores: Windows `54bcf10cf1de10188c2a649f73c1baed92c26abe02ed05210dcff895aa410e47`, servidor arm64 `5ff72d3e997f2c7d24ba11b1e1459ece061872cac69b6a0c8781197e579547ed`. Guía: `docs/SERVIDOR.md`.

## Novedades 0.18.0 — correcciones con los datos reales del usuario (D45)

| Módulo | Estado | Evidencia |
|---|---|---|
| Laboratorio con precios REALES de Polymarket (sin suponer 50 ¢), resultado oficial y veredicto «contra el mercado» | ✅ con datos simulados · ⏳ contra Polymarket real en el PC del usuario | `tests/lab.test.ts` |
| Pronóstico en vivo usa la combinación «POLY + mercado» aprendida | ✅ | `src/services/forecast.ts` |
| Precio a superar oficial guardado; diferencia Chainlink−Binance con él | ✅ | `src/services/recorder.ts` |
| RTDS sin bucle de reconexión (silencios seguidos cada vez más espaciados) | ✅ | `tests/live.test.ts` |
| Capa compartida de consultas (caché corta, peticiones unidas, máx. 4 a la vez) | ✅ | `npm test` 206/206, E2E 46/46 con la capa activa |

## Novedades 0.17.0 — Fase 7 «Veredicto» · candidata a 1.0.0 (D44)

| Módulo | Estado | Evidencia |
|---|---|---|
| Pantalla «Veredicto»: 7 condiciones de la 1.0.0 con progreso, datos en vivo, Laboratorio, mejor piloto, recomendación aplicable, informe exportable | ✅ | `tests/verdict.test.ts`, E2E |
| Pruebas 0.17.0 | ✅ | `npm test` 204/204, typecheck, E2E 46/46 (app real, modo demostración), prueba larga acelerada 8 min |
| Conteo de errores graves por día | ✅ | `tests/verdict.test.ts` |
| Condiciones de la 1.0.0 | ⏳ sólo se cumplen con semanas de POLY abierto en el PC del usuario; la pantalla lo mide sola | — |

### Guía hasta la 1.0.0: dónde quedó cada fase

| Fase | Versión | Código | Condición para avanzar |
|---|---|---|---|
| 1 Laboratorio | 0.11.0 | ✅ | ⏳ correr el Laboratorio con historia real en el PC del usuario |
| 2 Recolector | 0.12.0 | ✅ | ⏳ 7 días y > 1500 ventanas oficiales |
| 3 Pronóstico 5 min | 0.13.0 | ✅ | ⏳ 7 días en vivo y 1000 casos comparados |
| 4 Preentrenados | 0.14.0 | ✅ (modelo real sin probar aquí) | ⏳ instalar el complemento y ≥ 300 filas con su opinión |
| 5 Torneo | 0.15.0 | ✅ | ⏳ 14 días de torneo |
| 6 Calidad | 0.16.0 | ✅ | ⏳ 14 días seguidos sin errores graves |
| 7 Veredicto | 0.17.0 | ✅ | ⏳ las 7 condiciones en verde ⇒ publicar como 1.0.0 |

## Novedades 0.16.0 — Fase 6 «Calidad» (D43)

| Módulo | Estado | Evidencia |
|---|---|---|
| Mantenimiento al arrancar (pendientes > 48 h, eventos > 90 días) | ✅ | `src/services/core.ts` |
| Exportación completa (tablas nuevas) e importación; CSV de señales y de torneo | ✅ | `tests/storage.test.ts` |
| Actualización desde una base real de 0.10.0 (v7 → v10), además de 0.1.0 y 0.7.0 | ✅ | `tests/storage.test.ts` |
| Pantalla Up/Down ordenada; guía de usuario | ✅ | `docs/GUIA_USUARIO.md`, E2E |
| Prueba larga | ✅ acelerada aquí: 8 min con piloto «pronóstico», recolector y torneo; memoria del proceso principal 9,9 → 9,4 MB, pantalla 9,5 → 9,5 MB, base 336 → 360 KB, 0 errores · ⏳ 14 días en el PC del usuario | `tests/e2e/soak.mjs` |

## Novedades 0.15.0 — Fase 5 «Torneo de pilotos» (D42)

| Módulo | Estado | Evidencia |
|---|---|---|
| Pilotos A–E en sombra con 10 USDC ficticios cada uno, una compra por ventana, precio real del libro, resultado oficial | ✅ con datos simulados | `tests/tournament.test.ts` |
| Tamaño Kelly/4 (C, D, E) con mínimo 1 USDC y máximo 10 % | ✅ | `tests/tournament.test.ts` |
| Detector Up + Down < 1 USD (sólo mide) y cazador de libro atrasado | ✅ código · ⏳ su utilidad sólo se ve con datos reales | `src/services/tournament.ts` |
| Tabla de posiciones, curva de saldo por piloto y semáforo | ✅ | E2E |
| Condición de la fase (14 días de torneo con datos suficientes) | ⏳ con POLY abierto en el PC del usuario | tabla del torneo |

## Novedades 0.14.0 — Fase 4 «Modelos preentrenados» (D41)

| Módulo | Estado | Evidencia |
|---|---|---|
| Complemento local opcional (Chronos-3 mini por defecto, Chronos-2 opcional), sólo 127.0.0.1, con instalador y arranque para Windows | ✅ protocolo probado con el script real en modo de prueba · ⏳ el modelo real no se pudo bajar aquí (Hugging Face bloqueado) | `tests/pretrained.test.ts` |
| P(SUBE) desde los cuantiles del modelo; opinión guardada en cada fila en vivo | ✅ | `tests/pretrained.test.ts` |
| Prueba inmediata con la historia (precio cada 10 s guardado por el Laboratorio desde 0.14.0) | ✅ con complemento simulado | `tests/pretrained.test.ts` |
| Entra en el pronóstico sólo si mejora a POLY en vivo (z ≥ 1,5, ≥ 300 filas); si no, apagado | ✅ | `tests/pretrained.test.ts` |
| Tarjeta «Modelos avanzados» en el Laboratorio | ✅ | E2E |

## Novedades 0.13.0 — Fase 3 «Pronóstico 5 min» (D40)

| Módulo | Estado | Evidencia |
|---|---|---|
| Pronóstico en cualquier segundo: modelo que aprende + calibración + mezcla con Polymarket; razones en puntos; precio esperado al cierre ± margen | ✅ con datos simulados | `tests/forecast.test.ts` |
| Reentrenamiento diario (historia + filas en vivo, siempre hacia delante); peso de la mezcla ajustado con datos | ✅ | `tests/forecast.test.ts` |
| Piloto «pronóstico»: vigila desde el segundo 20 y compra en el primer momento con ventaja; doble ventaja con noticias; nada en eventos económicos | ✅ | `tests/pilot.test.ts` |
| Marcador «POLY contra Polymarket» (mismo segundo, por momento, veredicto con ≥ 1000 casos) | ✅ | `tests/forecast.test.ts`, E2E |
| Condición de la fase (7 días en vivo, 1000 casos comparados) | ⏳ con POLY abierto en el PC del usuario | barra del marcador |

## Novedades 0.12.0 — Fase 2 «Recolector de señales» (D39)

| Módulo | Estado | Evidencia |
|---|---|---|
| Búfer de 2 h por moneda (1 s contado, 1 min futuros) y grabación de las señales en los 6 momentos de cada ventana, con la probabilidad de Polymarket de ese instante | ✅ con señales simuladas · ⏳ sin probar contra Binance/Coinbase reales (este entorno no llega) | `tests/recorder.test.ts` |
| Resultado oficial al cerrar (o Binance marcado si no se publica en 3 h); pendientes sobreviven a reinicios (v9) | ✅ | `tests/recorder.test.ts` |
| Extras en vivo: libro top-5, financiamiento, interés abierto, liquidaciones, Coinbase, Chainlink | ✅ código · ⏳ sin probar con las APIs reales | `src/connectors/signals.ts` |
| Calendario económico y «modo noticia» (RSS + movimiento brusco) | ✅ | `tests/recorder.test.ts` |
| Modo recolector: bandeja, sin suspensión, inicio con Windows; salud por fuente en el Laboratorio | ✅ código · ⏳ bandeja e inicio con Windows sólo verificables en Windows | E2E (tarjeta) |
| Condición de la fase (7 días, > 1500 ventanas oficiales) | ⏳ se cumple con POLY abierto en el PC del usuario | contador en la tarjeta |

## Novedades 0.11.0 — Fase 1 «Laboratorio» (D37, D38)

| Módulo | Estado | Evidencia |
|---|---|---|
| Descarga de historia pública de Binance (1 s contado, 1 min futuros), verificada con sha256, µs/ms, reanudable | ✅ código y pruebas con servidor falso · ⏳ sin probar contra data.binance.vision (este entorno no llega) | `tests/lab.test.ts` |
| Fábrica de señales única (impulso, flujo comprador, volatilidad, hora, otras monedas, futuros) sin mirar el futuro | ✅ | `tests/lab.test.ts` («cambiar datos posteriores no cambia ninguna señal») |
| Prueba hacia delante por tramos: modelo base vs modelo que aprende (regresión logística) vs azar vs impulso; calibración, compras simuladas a precios supuestos, veredicto | ✅ | `tests/lab.test.ts` (Laboratorio completo con historia simulada) |
| Pantalla «Laboratorio» | ✅ | E2E |
| Piloto «sólo con ventaja» (3 puntos, tope 0,90) por defecto; «comprar siempre» como opción; aviso al actualizar | ✅ | `tests/pilot.test.ts` |
| Migración v8 (`lab_runs`, `models`) | ✅ | `tests/storage.test.ts` |

## Novedades 0.10.0 — conexiones públicas de Polymarket completas (D36)

| Módulo | Estado | Evidencia |
|---|---|---|
| Canal de mercado en tiempo real (libro y operaciones al instante), con respaldo REST | ✅ código y pruebas con socket simulado · ⏳ sin probar contra Polymarket real | `tests/clobws.test.ts` |
| «Últimas operaciones en Polymarket» de la ventana (Data API `/v2/trades` + canal) | ✅ | `tests/clobws.test.ts`, E2E |
| Pruebas | ✅ | `npm test` 171/171, typecheck, E2E 38/38 |

Conexiones con Polymarket ahora: Gamma, CLOB REST (`/books`), canal de mercado CLOB (WebSocket), Data API (`/v2/prices-history`, `/v2/trades`), RTDS (precio Chainlink). Fuera: Binance (referencia). Sin cuenta ni billetera.

## Novedades 0.9.1 — el piloto ejecuta siempre su decisión (D35)

| Módulo | Estado | Evidencia |
|---|---|---|
| Si el % da < 1 USDC y hay saldo, usa 1 USDC (caso real 10 % de 9,60) | ✅ | `tests/pilot.test.ts` |
| Nadie vende ⇒ compra a precio supuesto pesimista (≥ 0,99), marcada «precio supuesto»; opción «Esperar a un vendedor real» | ✅ | `tests/pilot.test.ts` |
| Migración v7 (`fill_mode`) | ✅ | `tests/storage.test.ts` (0.7.0 → v7) + base real del usuario v6 → v7 |
| Pruebas | ✅ | `npm test` 164/164, typecheck, E2E 37/37, actualización 0.1.0 → v7 y 0.7.0 → v7 |

## Novedades 0.9.0 — mercado en vivo como en Polymarket (D34)

| Módulo | Estado | Evidencia |
|---|---|---|
| Bloque «En vivo en Polymarket» en Up/Down para la moneda del piloto: precio actual, precio a superar, diferencia, cuenta atrás | ✅ | `tests/live.test.ts`, E2E |
| Gráfica en tiempo real (cada segundo) con la línea del precio a superar | ✅ | E2E + captura |
| Up/Down en ¢ y %, barra de probabilidad, libro de órdenes Up/Down (venden / compran, participaciones, total) | ✅ | `tests/live.test.ts` |
| Canal RTDS de Polymarket (Chainlink) con reconexión, PING, cierre si nadie mira; Binance como respaldo, siempre indicado | ✅ código y pruebas con socket simulado · ⏳ **sin probar contra Polymarket real** (este entorno no llega) | `tests/live.test.ts` |
| Pruebas | ✅ | `npm test` 161/161, typecheck, E2E 37/37 |

Pendiente: comprobar en el PC del usuario que el precio sale como «Chainlink · el precio de Polymarket» y coincide con la página de Polymarket; si sale «Binance», RTDS no respondió (ver `poly.log`).

## Novedades 0.8.2 — el piloto de prueba ahora compra (D33)

| Módulo | Estado | Evidencia |
|---|---|---|
| Mínimo de 1 USDC aplicado al importe decidido (10 % de 10 USDC ya compra) | ✅ | `tests/pilot.test.ts` |
| Sin vendedor o sin datos: reintenta cada ~5 s hasta 10 s antes del cierre y compra en cuanto puede | ✅ | `tests/pilot.test.ts` (compra al intento 3; sin vendedor en toda la ventana ⇒ 11 intentos y motivo) |
| 180 s por defecto; 60 s antiguo ⇒ 180 s con aviso | ✅ | `tests/pilot.test.ts` |
| Panel: saldo disponible, ganancias/pérdidas, en operaciones abiertas, contadores | ✅ | E2E + captura |
| Pruebas | ✅ | `npm test` 153/153, typecheck, E2E 35/35 |

Pendiente: confirmar con la API real en el PC del usuario cuántas ventanas compra ahora a 180 s.

## Novedades 0.8.1 — base de datos a prueba de apagones (D32)

| Módulo | Estado | Evidencia |
|---|---|---|
| Guardado duradero (fsync antes de renombrar), guardados agrupados, copia automática horaria (24) | ✅ | `tests/recovery.test.ts` |
| Caché HTTP fuera de la base para respuestas > 256 KB; limpieza + VACUUM al arrancar | ✅ | `tests/recovery.test.ts`; base real del usuario 71 MB → 1,3 MB |
| Base dañada al arrancar ⇒ diálogo: restaurar la copia válida más reciente / base nueva / salir; el dañado se aparta, nunca se borra | ✅ | `tests/recovery.test.ts`; app real con el archivo de ceros real del usuario |
| Pruebas | ✅ | `npm test` 149/149, typecheck, E2E 35/35, actualización 0.1.0 → v6 y 0.7.0 → v6 |

Pendiente: probar en Windows el diálogo de recuperación al abrir la 0.8.1 (es lo primero que verá el usuario).

## Novedades 0.8.0 — piloto de prueba Up/Down 5 min y cuenta que se entiende

Base: código de `lenin/0.7.0` (ver D28). Contrato 1.9.0, esquema v6 (`pilot_decisions`). Decisiones en D28–D31.

### Hecho

| Módulo | Estado | Evidencia |
|---|---|---|
| Bloque del piloto: encender/apagar, moneda (BTC/ETH/SOL), sólo 5 min, % del saldo 1–100 (botones + deslizador + número), segundos antes del cierre 15–280 validados, cuenta atrás a la decisión y al cierre, estado comprensible | ✅ | `tests/pilot.test.ts`, E2E |
| Intenta comprar en cada ventana el lado más probable aunque el análisis diga NO OPERAR; dirección (SUBE/BAJA) y recomendación (OPERAR/NO OPERAR) separadas | ✅ | `tests/pilot.test.ts`; E2E en vivo: «SUBE 93,3 % · NO OPERAR · Compró SUBE 2,50 USDC» |
| Importe = % del saldo del momento, comisión incluida, ajustado al libro; compra parcial avisada; nunca supera el saldo | ✅ | casos 37 % de 10 USDC, 100 %, libro escaso |
| Intentos sin compra con motivo: importe < 1 USDC, sin ofertas de venta, liquidez insuficiente, fallo de API (con reintento), ventana no publicada, datos tarde | ✅ | `tests/pilot.test.ts` |
| Una decisión por ventana, también tras reiniciar; los cambios rigen desde la ventana indicada | ✅ | prueba con archivo SQLite reabierto |
| Registro completo persistente (`pilot_decisions`) con historial, «Ver detalles de la decisión» y «Exportar historial» CSV/JSON | ✅ | `tests/pilot.test.ts`, E2E (CSV escrito) |
| Liquidación sólo con resultado oficial; sin resolución ⇒ sigue abierta y se re-verifica (se elimina la devolución del coste a las 3 h); filas antiguas así cerradas se marcan y se corrigen | ✅ | `tests/pilot.test.ts` |
| Cuenta: aportado, disponible, comprometido, valor estimado (bids reales), realizado, no realizado, total y % con aviso de estimación (decimal.js) | ✅ | `tests/pilot.test.ts`, E2E |
| Up/Down simplificado; lo técnico en «Vista técnica» plegada | ✅ | E2E + capturas |
| Actualización 0.7.0 (v5) → 0.8.0 (v6) con copia previa; el piloto antiguo queda apagado | ✅ | `tests/storage.test.ts` (base real creada con el código 0.7.0), `tests/e2e/upgrade.mjs` |

### Pendiente

- [ ] **Windows**: instalar `POLY-Setup-0.8.0.exe` encima de 0.6.0/0.7.0 y comprobar que la cuenta y el historial se conservan.
- [ ] **API real**: dejar el piloto encendido varias ventanas con BTC y comprobar compra, «esperando resultado» y liquidación con el resultado oficial; revisar en `poly.log` los tiempos de respuesta en el instante de decisión.
- [ ] Confirmar el mínimo real de Polymarket por compra (se usa 1 USDC, D29).
- [ ] Siguiente etapa acordada: simplificar Mercados, Resumen, Detalle y Analizador.

### Archivos modificados en 0.8.0

Nuevos: `src/services/pilot.ts`, `src/renderer/screens/Pilot.tsx`, `tests/pilot.test.ts`, `tests/fixtures/db-app-0.7.0.sqlite`.
Cambiados: `src/storage/migrations.ts` (v6), `src/shared/contracts.ts` (1.9.0), `src/services/paper.ts` (sin devolución a 3 h, re-verificación, `view()`, `openNoTx`), `src/services/forward.ts` (`evaluateWindow`, piloto antiguo apagado por defecto), `src/services/core.ts` (`pilot.*`, `paper.view`, `tick()`), `src/services/data.ts` (exporta `pilot_decisions`), `src/main/main.ts` (programador y `pilot.export`), `src/main/ipc-schemas.ts`, `src/renderer/screens/UpDown.tsx` (→ «Vista técnica»), `src/renderer/main.tsx`, `src/renderer/screens/Overview.tsx`, `src/renderer/styles.css` (la vista ya no se desplaza de lado), `tests/storage.test.ts`, `tests/lateMode.test.ts` y `tests/paper.test.ts` (encienden explícitamente el piloto antiguo), `tests/e2e/smoke.mjs`, `package.json` (0.8.0), docs.

### Pruebas (2026-12-15)

- `npm run typecheck` → sin errores. `npm test` → **145/145** (16 archivos; 20 nuevas del piloto, 1 de actualización 0.7.0 → 0.8.0).
- `tests/e2e/smoke.mjs` (app Electron real, Linux + Xvfb, datos simulados) → **35/35 OK**: capital 10 USDC, ETH, 25 %, segundos fuera de rango rechazados, el piloto decide solo y lo registra, operación actual, dinero comprometido, detalles de la decisión, exportar CSV, vista técnica completa y el resto de pantallas.
- `tests/e2e/upgrade.mjs` con base 0.1.0 (copia `antes-de-migrar-v1-a-v6`) y con base 0.7.0 (copia `antes-de-migrar-v5-a-v6`): Ajustes muestra POLY 0.8.0 · v6 · contrato 1.9.0.
- No probado aquí: Windows real y API real de Polymarket (este entorno no llega a la API; la lógica se probó con proveedores guionizados y el simulador).

### Cómo ejecutar

Instalar `releases/0.8.0/POLY-Setup-0.8.0.exe` (conserva los datos de versiones anteriores). Desarrollo: `npm ci --legacy-peer-deps && npm start` (`npm run start:demo` para datos simulados). Pruebas: `npm run typecheck && npm test`; E2E: `npm run build && node tests/e2e/smoke.mjs ./capturas`.

## Novedades 0.7.0 (rama `lenin/0.7.0`) — modelo corregido, piloto de último minuto y medición

Contrato 1.8.0, modelo `poly-updown-model-1.1.0`, motor `poly-backtest-1.4.0`, esquema SQLite v5. Motivos y medidas en `docs/DECISIONES.md` D25 a D27.

| Módulo | Estado | Evidencia |
|---|---|---|
| El modelo descuenta la diferencia Binance/Chainlink | ✅ | `tests/updownModel.test.ts`, `tests/updownTwap.test.ts` |
| El último minuto incluye la parte ya fija del promedio de cierre | ✅ | caso a mano 45 s a 99,9 + 15 s a 100,1 ⇒ 99,95 |
| Backtest sin precios atrasados ni punto de liquidación | ✅ | `tests/updown.test.ts`, `tests/updownTwap.test.ts` |
| Marcador separado por versión del modelo | ✅ | `tests/updownTwap.test.ts` |
| API real: ventanas en vivo BTC, ETH, SOL, XRP y dataset de 280 ventanas BTC 5m | ✅ | a 60 s: acierto 91,7 % (mercado 86,9 %), Brier 0,065 (mercado 0,084), N=252 |
| Piloto «Último minuto» (dinero ficticio): probabilidad + ventaja + liquidez, una compra por ventana | ✅ | `tests/lateMode.test.ts` |
| Frenos: pérdida diaria y racha de pérdidas, con reanudación | ✅ | `tests/lateMode.test.ts`, E2E |
| Modo de medición con reglas congeladas (pantalla «Medición») | ✅ | `tests/measure.test.ts`, E2E |
| App real + API real, 26 min con dinero ficticio: 13 compras a mano y 3 del piloto | ✅ | 1000,00 → 975,16 USDC, cuadre exacto; muestra demasiado pequeña para juzgar la ventaja |
| Windows: `npm test` (124/124), typecheck y `tests/e2e/smoke.mjs` | ✅ | 2026-12-14 |

Pendiente: los datasets Up/Down anteriores deben reconstruirse; medir más días y los demás pares antes de hablar de ventaja (en esa muestra el ROI simulado fue +30 %, −10 % y +1 % a 180, 120 y 60 s, con 74–79 operaciones: no concluyente).

## Novedades 0.6.0 — actualización manual desde archivo

| Módulo | Estado | Evidencia |
|---|---|---|
| Ajustes → «Actualizar desde un archivo»: «Buscar instalador en mis archivos…» (diálogo de Windows) y «Buscar en Descargas, Escritorio y Documentos» | ✅ | E2E: encuentra los Setup 0.1.0…0.5.0 en subcarpetas |
| Comprobaciones: recursos de versión del .exe (producto POLY, versión), versión nueva/igual/anterior, tamaño, SHA-256 y `SHA256SUMS.txt` | ✅ | `tests/installer.test.ts` (6 casos) + Setup reales 0.1.0 y 0.5.0 leídos correctamente |
| Volver a una versión anterior bloqueado; misma versión ⇒ «Reinstalar» | ✅ | E2E con el Setup real 0.5.0 (bloqueado) y 0.6.0 (reinstalar) |
| Instalar: re-hash, confirmación, copia `antes-de-actualizar-…`, lanza el Setup y cierra POLY | ✅ código · ⏳ falta probar en Windows | en Linux responde «sólo en Windows» (E2E) |

## Novedades 0.5.0 — piloto automático (dinero ficticio)

| Módulo | Estado | Evidencia |
|---|---|---|
| Barra «Piloto automático» arriba en Up/Down: botón ON/OFF, modo, importe, pares y cuenta atrás a la próxima decisión | ✅ | E2E (apagar/encender, cambio de modo) |
| Modo «Sólo con ventaja» (recomendado) y modo «Seguir la predicción» con probabilidad mínima y precio máximo de compra | ✅ | `tests/paper.test.ts`: 2 h BTC 5m ⇒ ≥ 23 decisiones, > 80 % operadas, precio máximo respetado, contabilidad cuadrada |
| Registro del piloto: cada decisión con motivo (operó / no operó), resultado y P&L | ✅ | E2E + prueba en vivo: 5 pares, 5 operaciones abiertas solas en 16 s |
| Cuenta: «Aportaste X → ahora tienes Y» y ganancia en USDC y % sobre lo aportado | ✅ | E2E |
| Dinero real | ❌ fuera de alcance | megaprompt: sin órdenes reales, billetera ni claves privadas |

## Novedades 0.4.0 — dinero ficticio y diseño neón

| Módulo | Estado | Evidencia |
|---|---|---|
| Cuenta de dinero ficticio por fuente: saldo 1000 inicial, añadir/retirar/reiniciar, movimientos inmutables | ✅ | `tests/paper.test.ts` |
| Comprar Up/Down al libro real (asks + comisión), vender a bids, liquidación automática (1 USDC por participación ganadora) | ✅ | coste exacto, P&L ganada/perdida, venta a mano (comisión 1,715) |
| «Seguir a POLY» y operación automática de POLY con importe fijo o % del saldo; saldo nunca negativo; contabilidad cuadrada | ✅ | 2 h simuladas: saldo = inicial + Σ P&L − coste abierto |
| Tarjeta «Cuenta ficticia» (saldo, ganancia total y %, patrimonio, acierto, POLY vs manual, curva) en Up/Down y Resumen; posiciones abiertas con valor y P&L en vivo | ✅ | E2E (1000,00 → 989,83 tras comprar Up) |
| Backtest con capital (fijo o % del capital, sin usar ganancias aún no cobradas): capital final, ROI, peor caída, curva | ✅ | casos a mano: 20 → 30 (fijo con salto por falta de saldo); 100 → 121 (10 %) |
| Diseño neón + animaciones CSS con interruptor en Ajustes y respeto de «reducir movimiento» | ✅ | E2E + capturas |


## Novedades 0.3.0 — POLY predice y se califica solo

| Módulo | Estado | Evidencia |
|---|---|---|
| Modelo de predicción Up/Down (P(Up) por movimiento vs price to beat, volatilidad EWMA 1 h, tiempo restante con ajuste TWAP 60 s) | ✅ | `tests/updownModel.test.ts` (caso a mano z = 1 ⇒ 84,13 %) |
| Recomendación COMPRAR UP / COMPRAR DOWN / NO OPERAR según VE tras comisión ≥ ventaja mínima | ✅ | caso a mano VE = 0,62 − 0,55 − 0,017325 |
| Tarjeta «Predicción de POLY» en la pantalla Up/Down con explicación y cálculo | ✅ | E2E |
| Forward test automático (una predicción inmutable por ventana antes del cierre; calificación automática; marcador con Brier modelo vs mercado, acierto, P&L simulado) | ✅ | `tests/forward.test.ts` (sin duplicados, nunca tras el cierre, precio usado ≤ instante de decisión, ganador y P&L correctos) |
| Backtest de la señal `model` con evaluación de calidad sobre todas las ventanas | ✅ | prueba anti-futuro: un salto del subyacente posterior a la decisión no altera P(Up) |
| Migración v3 (`updown_predictions`) | ✅ | base real de 0.1.0 → v3 con copia previa |

**Lectura honesta del modo demo:** el simulador es un mercado eficiente; ahí el modelo queda empatado con el mercado (diferencia de Brier < 0,05 en 4 h simuladas) y casi siempre recomienda NO OPERAR. Si tiene ventaja real sólo lo dirá el marcador con datos reales y N grande (≥ 100 ventanas por par como mínimo).


## Novedades 0.2.0 — Up/Down como núcleo

| Módulo | Estado | Evidencia |
|---|---|---|
| Pantalla **Up/Down** (inicio): BTC/ETH/SOL/XRP × 5/15 min, cuenta atrás, price to beat, referencia del subyacente, movimiento en pb, libro Up/Down, gráficos, siguiente ventana, historial resuelto, actualización cada 5 s | ✅ | `tests/updown.test.ts`, E2E |
| Conector Up/Down: slug determinista, `eventMetadata.priceToBeat/finalPrice` defensivo, Up/Down por etiqueta, histórico por rango, velas Binance como referencia | ✅ | `tests/updown.test.ts` |
| Backtest Up/Down: dataset por ventanas, reglas en segundos, señal «movimiento del subyacente» (seguir/contraria), price to beat disponible a inicio+10 s, política oficial/aproximado, referencia «Siempre Up» | ✅ | prueba anti-futuro: una vela posterior a la decisión con +50 pb **no** dispara la señal |
| Diario: «Buscar resoluciones» (propone gana/pierde desde la fuente; aplica tras confirmar) | ✅ | E2E |
| Simulador Up/Down eficiente (paseo aleatorio + precio justo): ninguna estrategia gana por artefacto | ✅ | barrido de estrategias simuladas: ROI entre −36 % y +8 % según configuración, en general negativo tras comisión |


## Terminado (V1)

| Módulo | Estado | Evidencia |
|---|---|---|
| Conectores (Gamma, CLOB, data-api) con timeout, reintentos acotados, 429/Retry-After, intervalo por host, caché persistente con expiración visible, caché vencida marcada sin conexión | ✅ | `tests/http.test.ts`, `tests/core.test.ts` (sin internet) |
| Normalización evento → mercado → resultado/token (v1 `clobTokenIds`, v2 `positionIds`), sin mezclar YES/NO, banderas de calidad, campos ausentes nunca 0 | ✅ | `tests/normalize.test.ts` |
| Explorador: texto, categoría, estado, rango de cierre, orden, cursor, filtros persistentes | ✅ | E2E «búsqueda devuelve resultados» |
| Ficha: reglas originales, aclaraciones, cotización por token (bid/ask/medio/spread/profundidad), volumen/liquidez, comisión, histórico por token, IDs, watchlist, notas privadas, registro de resolución | ✅ | E2E + capturas |
| Lector de reglas: instantáneas fechadas con SHA-256, detección y diff de cambios, alerta en análisis previos, interpretación estructurada, sugerencia automática etiquetada «no verificada», confirmación con revisión humana y pasajes literales | ✅ | `tests/rules.test.ts`, `tests/core.test.ts` |
| Motor decimal: libro/mejor ask/indicativo/manual, comisiones verificadas/supuestas/desconocidas, profundidad insuficiente, precios extremos, EV, ROI, equilibrio, escenarios de tamaño/salida/probabilidad, fórmulas visibles | ✅ | `tests/analytics.test.ts` (0.40/100 → 250/+150/−100 y más) |
| Diario y paper trading: propuesta → simulada → cerrada/resuelta, métricas con N y período, calibración (Brier tuyo vs mercado), distribución, CSV/JSON, copia de seguridad e importación con versión de esquema | ✅ | `tests/core.test.ts`, E2E |
| Backtesting: estrategia declarativa con hash, vista punto-en-el-tiempo (anti-futuro), exclusiones con motivo, desarrollo/evaluación, referencias (favorito, aleatorio con semilla, no operar), sensibilidad comisión×deslizamiento, drawdown, Brier, reproducción con hash idéntico, marcado APROXIMADO | ✅ | `tests/backtest.test.ts` (dato posterior con ganancia falsa excluido), E2E «backtest reproducible» |
| SQLite (sql.js) en `%APPDATA%\POLY`, migraciones con copia previa, rollback y rechazo de esquema más nuevo | ✅ | `tests/storage.test.ts` (incluye base real de 0.1.0 → v2) |
| Ajustes: versión, fecha de compilación, versiones internas, actualizaciones («sin canal remoto», no consulta internet), modo demostración, caché, almacenamiento, exportar/importar | ✅ | E2E |
| Seguridad Electron: contextIsolation, sandbox, sin nodeIntegration, CSP, IPC en lista blanca validado con zod, navegación bloqueada, sin actualizador de componentes de Chromium (0.1.1) | ✅ | revisión de código |
| Instaladores NSIS 0.1.0 y 0.1.1 con icono y versión en `POLY.exe` y en el Setup | ✅ | ver «Entregas» |

## Pruebas realizadas (2026-12-13)

- `npm run typecheck` → sin errores.
- `npm test` → **91/91** pruebas en verde (12 archivos: analytics, normalize, http, storage, rules, backtest, core, updown, updownModel, forward, paper, installer).
- `tests/e2e/smoke.mjs` sobre la app Electron real (Linux + Xvfb), versión 0.6.0, con `POLY_E2E_OFFLINE=1` → **33/33 OK**: actualizar desde archivo (versión anterior bloqueada con SHA256SUMS comprobado, reinstalar la misma, búsqueda automática), piloto automático (encendido por defecto con cuenta atrás, apagar/encender, modo seguir la predicción, registro visible), cuenta «aporte → ahora → ganancia %», cuenta ficticia (saldo, comprar Up, vender, añadir fondos), backtest con capital, efectos neón, predicción de POLY (SUBE/BAJA + recomendación), backtest del modelo, Up/Down (ventana actual con price to beat y libro, historial, analizar y guardar), Diario «Buscar resoluciones», backtest Up/Down, franja de simulado, búsqueda, ficha con ask ejecutable, reglas, sugerencia no verificada, guardar análisis, operación simulada resuelta, backtest reproducible desde la UI, actualizaciones «sin canal remoto», estado «sin conexión» identificable, SQLite en userData, sin errores de consola.
- `tests/e2e/upgrade.mjs`: las apps 0.1.1 a 0.6.0 (esquema v4) abrieron la carpeta de datos creada por la app 0.1.0 → esquema v1→v2, copia `backups/poly-antes-de-migrar-v1-a-v2-….sqlite`, watchlist/análisis/operaciones conservados, Ajustes muestra «POLY 0.1.1 · esquema v2».
- Recursos PE comprobados: `POLY.exe` y `POLY-Setup-*.exe` → ProductName POLY, FileVersion/ProductVersion = versión del paquete, 7 tamaños de icono.

### Pendiente de verificar en Windows (no se puede desde el entorno de compilación)

- [ ] Instalar `POLY-Setup-0.1.0.exe`, abrir desde el acceso directo, crear registros.
- [ ] Instalar `POLY-Setup-0.1.1.exe` encima: datos conservados, Ajustes muestra 0.1.1 / esquema v2.
- [ ] `Get-FileHash "$env:LOCALAPPDATA\Programs\POLY\POLY.exe"` coincide con el hash de abajo.
- [ ] Up/Down con datos reales: que aparezca la ventana actual de BTC 15 min, el price to beat y la referencia de Binance; construir un dataset de 1–2 días y ejecutar la plantilla.
- [ ] Desde 0.6.0: Ajustes → «Buscar instalador en mis archivos…» con un Setup más nuevo ⇒ copia `antes-de-actualizar-…`, se abre el instalador, POLY se cierra y al volver a abrir muestra la versión nueva con los datos intactos.
- [ ] Primera ejecución contra la **API real** de Polymarket (el entorno de compilación no tenía acceso a ella; las rutas y campos están verificados en la documentación oficial y probados con fixtures de esa forma).

## Entregas

Código fuente en GitHub: `https://github.com/samiljimenezy/Poly` (rama `main`), con el Setup 0.6.0 partido en 2 trozos en `releases/0.6.0/` y `UNIR.cmd` para unirlo (ver `releases/README.md` y D24).

Carpeta: `releases/<versión>/` dentro del proyecto. Instalación por usuario; ruta del ejecutable instalado: **`%LOCALAPPDATA%\Programs\POLY\POLY.exe`** (si eliges otra carpeta en el asistente, `POLY.exe` queda en esa carpeta). Datos: `%APPDATA%\POLY\`.

| Versión | Archivo | SHA-256 | Tamaño |
|---|---|---|---|
| 0.1.0 | `releases/0.1.0/POLY-Setup-0.1.0.exe` | `9c32f70cb6de4b6fea4e4943806f2869ff7f88fdfc41455b6a453962a7b4e4e7` | 121,6 MB |
| 0.1.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `f1ba57aa793c63c6d8476cb4962bffba19629cdc3cfbeff34b5d26bc8bdde12c` | 250,9 MB |
| 0.1.1 | `releases/0.1.1/POLY-Setup-0.1.1.exe` | `1598f94f91da22071cd8e28361dc851d729eb62a61f7a9dbedacac8535f20727` | 121,6 MB |
| 0.1.1 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `ca9f651349e5947899b86b0061e0db161fac3bc078d4fdeaf9f7e40ac6a24d85` | 250,9 MB |
| 0.2.0 | `releases/0.2.0/POLY-Setup-0.2.0.exe` | `a7e384e676a8e3239821a13ca0e759d10ea1c48e9cd1ce8dc2e672ecaccd70d9` | 121,6 MB |
| 0.2.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `0ed15cae5e3b6c1873c3f592dcdfbd9c877b69a76fecd84e30d98379439637d6` | 250,9 MB |
| 0.3.0 | `releases/0.3.0/POLY-Setup-0.3.0.exe` | `4ea6c714cdde74cdc0d968e95f6fcfdb1278dc177be424a161cfd365ae8644bd` | 121,6 MB |
| 0.3.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `063e2c6db5f70a24c3735bc903d3624a0f7f5e58c19278aab1ec0a3871a150f6` | 250,9 MB |
| 0.4.0 | `releases/0.4.0/POLY-Setup-0.4.0.exe` | `7eb74c9453628fcdb1ec659ebe262a6eafaaecf7cc90936f4d14916f99bbdf19` | 121,6 MB |
| 0.4.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `df5aa2bc0b47d3c74326ec4fc9d38b9a128f01b0a73cd0c54aeee0f49c5f0fb7` | 250,9 MB |
| 0.5.0 | `releases/0.5.0/POLY-Setup-0.5.0.exe` | `4a4309263daba5dcde8b70ce65270683639ccd6b8af021ecd99bd6927709c5ed` | 121,6 MB |
| 0.5.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `77c9aac3990f61093276c9ed8166c1ad7f42f5722b56e185752f210dda259d98` | 250,9 MB |
| 0.7.0 | `POLY-Setup-0.7.0.exe` (GitHub Releases, `v0.7.0`) | `873b9feaf29c4ffd5837f95ba1d358e9cf3b366ef1536d7784336b451393484e` | 122,5 MB |
| 0.7.0 | `POLY.exe` instalado | `f3c950b72710d7b36c2460db44c3954b9b1e1280df8bb5dc32530696d3928959` | 250,9 MB |
| 0.6.0 | `releases/0.6.0/POLY-Setup-0.6.0.exe` | `9ec809b08e78cb6133ee273243096eb2547368e480fd0e2ece3f49a908d08ddd` | 121,6 MB |
| 0.6.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `29db21d3d8818107456c6f4e97ec7e5c3b655b9ba6a475b3ad05a14a05ba9923` | 250,9 MB |
| 0.8.0 | `releases/0.8.0/POLY-Setup-0.8.0.exe` | `e77b71b1c2d767ec35413e30296f1dd3a5a579528fb97a06de0ad03ebeaae797` | 121,6 MB |
| 0.8.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `4fc3f48d037b31aa57fdc930f5025238fba22fe1165c749b3f20e9b7b3b6ee53` | 250,9 MB |
| 0.8.1 | `releases/0.8.1/POLY-Setup-0.8.1.exe` | `e39631a161639b4aa2adb18cdaa8f51072685636d78ddaf66ac120e4da43c9bf` | 121,6 MB |
| 0.8.1 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `aafaf346f4122277cf9f63a9133bc7a669ea535d8cef489b47f3aeae8a76dc6d` | 250,9 MB |
| 0.8.2 | `releases/0.8.2/POLY-Setup-0.8.2.exe` | `a7cf9781083ac06aa028aa42a22e1fcf13ee0b374ead72caadab95dc7f7397fc` | 121,6 MB |
| 0.8.2 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `1a5c4973c0eb66e49b693fb59c6f54ff036369df67865c57b93258f50dcbb64b` | 250,9 MB |
| 0.9.0 | `releases/0.9.0/POLY-Setup-0.9.0.exe` | `7da5f756aa98478bc75b429acb42fb773cc9c9d4468cc6907e1b469f2080738c` | 121,6 MB |
| 0.9.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `1ef29aab99423d565625830af7e06df3dca03c2bcfdff21e680cf71e77be5b5c` | 250,9 MB |
| 0.9.1 | `releases/0.9.1/POLY-Setup-0.9.1.exe` | `70fdbc56bb29a2a1459586a1bddcf46827e88e27586dffe42684460b106bc066` | 121,6 MB |
| 0.9.1 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `593ae9d7e0c6e5c277ab004f553be233c748d5b6260cb5f5e494a2db6ff0738f` | 250,9 MB |
| 0.10.0 | `releases/0.10.0/POLY-Setup-0.10.0.exe` | `5b2cd80ab4abbebdc87dd88c7c97088b35cf476b23cb9eb5e53efb7424664b9f` | 121,6 MB |
| 0.10.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `db75ee1073d3cd3440beb52f4db50fe736f80415845585f410d0245bdc9f6141` | 250,9 MB |
| 0.17.0 | `releases/0.17.0/POLY-Setup-0.17.0.exe` (incluye 0.11.0–0.16.0; las intermedias no se compilaron por separado) | `fd0dce075b7b50089e678c01d770aff8f83e7ea7155f4cac9942ec9b12e372a0` | 121,7 MB |
| 0.17.0 | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `35d5f6780fb95bdbe8bf294c8d6e64d71038cabd2f5a5b0490523dd1a2a00170` | 250,9 MB |
| **0.18.0** | `releases/0.18.0/POLY-Setup-0.18.0.exe` | `78f5b101ae9e0819a89956eba3f6fab8c76d54ae561e27c7067d11b37a762d88` | 121,7 MB |
| **0.18.0** | `POLY.exe` instalado (= `dist/win-unpacked/POLY.exe` de esa compilación) | `8e2e07d4b1e9b3dcb56f49973a05dab302c6a1a9f4d7c19c5a5783cc91dea027` | 250,9 MB |

- No se entrega paquete portable: `POLY.exe` necesita las DLL y `resources\app.asar` de su carpeta de instalación; no es un archivo único.
- Los Setup no incluyen datos personales, bases de datos ni secretos (contenido: `app.asar` con `app/` compilado y `package.json`).
- Sin firma de código: SmartScreen puede avisar la primera vez.
- 0.1.0 no incluye el modificador `disable-component-update` (añadido en 0.1.1).

## Cómo ejecutar

- Usuario: instalar el Setup y abrir **POLY** desde el escritorio o el menú Inicio.
- Desarrollo: `npm ci --legacy-peer-deps && npm start` (o `npm run start:demo`).
- Pruebas: `npm test`; E2E: `npm run build && node tests/e2e/smoke.mjs ./capturas`.
- Instalador: `npm run dist:win` (Windows) o `scripts/dist-linux.sh` (Linux).

## Pendiente / siguiente

1. Verificación en Windows y con la API real (lista de arriba). Para Up/Down: si la ventana actual no aparece, revisar en `poly.log` la respuesta de `/events/slug/…`; si falta `eventMetadata.priceToBeat`, la app lo indica y el backtest permite usar la apertura de Binance como aproximación.
2. Dejar POLY abierto con API real para que el marcador acumule ventanas; revisar tras ≥ 100 ventanas por par si el Brier del modelo es menor que el del mercado. Si no lo es, el modelo no aporta ventaja y hay que mejorarlo (p. ej. señales de flujo del libro) antes de confiar en él. Si algún campo real difiere, seguir `docs/API_SOURCES.md` → «Qué hacer si la API cambia».
3. Tareas independientes en `docs/TAREAS_FUTURAS.md` (canal de actualizaciones cuando haya lugar de releases, firma de código, mercados multi-resultado, etc.).

## Archivos principales

`package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.mts`, `scripts/` (build, afterPack, dist-linux, hash, iconos), `build/` (icono), `src/` (shared, connectors, analytics, rules, domain, backtest, storage, services, updates, main, preload, renderer), `tests/` (unitarias, integración, e2e, fixtures), `docs/`, `README.md`, `AGENTS.md`.
