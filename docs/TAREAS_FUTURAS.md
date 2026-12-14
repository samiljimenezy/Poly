# Tareas independientes para colaboradores

Pensadas para tomarse por separado (por ejemplo, por un segundo desarrollador con su propia IA) cuando exista un repositorio compartido. Cada una tiene límites claros y no requiere tocar los contratos salvo que se indique. Hasta entonces, la carpeta local es la fuente de verdad.

| # | Tarea | Módulos | Criterio de aceptación |
|---|---|---|---|
| T1 | **Verificación con la API real**: ejecutar POLY contra la API pública, capturar respuestas reales (sin datos personales) como fixtures `tests/fixtures/real-*.json` y ajustar `normalize.ts` si algún campo difiere. | connectors, tests | Pruebas con fixtures reales en verde; `docs/API_SOURCES.md` con fecha de verificación. |
| T2 | **Canal de actualizaciones**: implementar `UpdateChannel` con `electron-updater` cuando haya un lugar de releases definido por el dueño. | updates, main, Ajustes | Estados `descargando`/`lista para instalar` reales; verificación sha512; reinicio sólo con confirmación. |
| T3 | **Firma de código** del instalador (si se consigue certificado). | empaquetado | SmartScreen sin aviso de editor desconocido. |
| T4 | **Pruebas E2E en Windows** con `tests/e2e/smoke.mjs` y prueba de actualización 0.1.x → 0.1.y automatizada. | tests | Script reproducible que instala, abre, registra datos, actualiza y comprueba. |
| T5 | **Mercados multi-resultado** (negRisk): vista agrupada de un evento con muchos candidatos y suma de probabilidades. | renderer, normalize | Sin intercambiar tokens; aviso si la suma se aleja de 1. |
| T6 | **Resolución automática sugerida** en el diario: al abrir el diario, consultar mercados cerrados con operaciones simuladas y proponer (no aplicar) la resolución. | services, Diario | Siempre requiere confirmación humana. |
| T7 | **Más señales de backtest** que sólo usen datos disponibles históricamente (p.ej. media móvil, volatilidad). | backtest | Pruebas anti-futuro por cada señal. |
| T8 | **Accesibilidad y teclado**: navegación completa por teclado, foco visible, lectores de pantalla. | renderer | Auditoría básica superada. |
| T9 | **Resumidor de reglas opcional** (local o API elegida por el dueño) que rellene la interpretación con `origin: 'auto'`. | rules, Detalle | Etiqueta «no verificada», pasajes literales obligatorios, confirmación humana. |
| T10 | **Sincronización opcional entre dos equipos** vía exportación/importación incremental. | data | Sin conflictos silenciosos; versión de esquema respetada. |
