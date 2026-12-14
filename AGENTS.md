# Reglas para asistentes de IA que trabajen en POLY

1. **Lee primero** `docs/ESTADO.md`, `docs/V1.md`, `docs/CONTRATOS.md` y `docs/DECISIONES.md`.
2. **Nunca** añadas: ejecución de órdenes, firmas, conexión de billeteras, claves privadas, apuestas automáticas, promesas de rentabilidad o «apuestas seguras».
3. **Contratos**: si cambias una forma de datos, sube la versión en `docs/CONTRATOS.md` y `src/shared/contracts.ts` antes de tocar productores/consumidores.
4. **Dinero**: sólo `decimal.js` y strings decimales. Nada de floats en importes finales.
5. **Esquema**: nunca edites una migración publicada; añade una nueva en `src/storage/migrations.ts`, una prueba de actualización y una fila en `docs/DECISIONES.md`.
6. **Datos**: nunca muestres datos simulados como reales; usa `FixtureProvider` y las banderas `simulated_fixture`. Nunca rellenes un campo ausente con 0.
7. **Seguridad Electron**: no habilites `nodeIntegration`, no desactives `contextIsolation`/`sandbox`, valida toda entrada IPC con zod en `src/main/ipc-schemas.ts`.
8. **Capas**: renderer → preload/IPC → services → domain/connectors/storage. El dominio nunca importa la UI; la lógica financiera nunca va en componentes visuales.
9. **Backtest**: ninguna señal puede leer datos disponibles después del instante de decisión (`PointInTimeSeries`). Toda simulación sin libro histórico se marca APROXIMADA.
10. **Antes de terminar**: `npm run typecheck && npm test`, y actualiza `docs/ESTADO.md` (hecho, pendiente, archivos, pruebas, cómo ejecutar).
