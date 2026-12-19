# POLY

Analizador **personal** de mercados de Polymarket para Windows. Sólo lectura: consulta datos públicos, guarda tus hipótesis y calcula escenarios. **No** ejecuta órdenes, **no** conecta billeteras, **no** guarda claves y **no** promete rentabilidad.

![icono](build/icon.png)

## Instalar (usuario)

1. Ejecuta `releases/<versión>/POLY-Setup-<versión>.exe` (doble clic).
2. Si Windows SmartScreen avisa «editor desconocido» (el instalador no está firmado): *Más información → Ejecutar de todas formas*.
3. Elige carpeta (por defecto `%LOCALAPPDATA%\Programs\POLY`) y termina. Se crean accesos directos en el escritorio y en el menú Inicio llamados **POLY**.
4. Abre POLY desde el acceso directo. La aplicación instalada es `%LOCALAPPDATA%\Programs\POLY\POLY.exe`.

**Actualizar**: cierra POLY y ejecuta el `POLY-Setup-<versión nueva>.exe`. Se instala encima, conserva tus datos y migra la base de datos creando antes una copia de seguridad. La versión instalada se ve en **Ajustes**.

**Tus datos** están en `%APPDATA%\POLY\` (`poly.sqlite`, `backups\`, `logs\`), fuera de la instalación. Desinstalar no los borra.

## POLY 24/7 en un servidor

POLY también corre en un servidor Linux arm64 gratis (Oracle Cloud «Always Free») con pantalla virtual, y se ve desde el navegador a través de un túnel de Cloudflare. Guía: [`docs/SERVIDOR.md`](docs/SERVIDOR.md). En el servidor:

```bash
curl -fsSL https://raw.githubusercontent.com/samiljimenezy/Poly/main/tools/servidor/poly-servidor.sh -o poly-servidor.sh
bash poly-servidor.sh instalar
```

Paquete de servidor: `bash scripts/dist-servidor.sh arm64` → `dist/POLY-<versión>-linux-arm64.tar.gz`.

## Uso rápido

0. **Up/Down** (pantalla de inicio): **piloto de prueba con dinero ficticio**. Eliges una moneda (BTC, ETH o SOL), qué % del saldo usa en cada compra y a cuántos segundos del cierre decide; POLY intenta comprar solo, en cada ventana de 5 minutos, el lado que ve más probable (aunque el análisis de ventaja diga NO OPERAR) y lo registra todo: qué previó, qué compró, por qué, cuánto costó y cómo terminó. La **cuenta ficticia** separa capital aportado, saldo disponible, dinero en operaciones abiertas, valor estimado y ganancia realizada/no realizada. «Exportar historial» guarda CSV o JSON. La «Vista técnica» (plegada) conserva la predicción detallada, el libro, los gráficos, la compra manual y el marcador. No opera con dinero real.
1. **Mercados**: busca y filtra; abre un mercado.
2. **Detalle**: revisa reglas originales, libro (bid/ask/profundidad) y gráfico. Marca ★ para la watchlist.
3. **Analizar**: introduce tu probabilidad e importe; mira coste, pérdida máxima, ganancia y VE con fórmulas. Guarda en el diario.
4. **Diario**: simula la entrada, ciérrala o resuélvela; mira calibración y P&L simulado (siempre con N).
5. **Backtest**: crea un dataset (API o demostración), define la estrategia antes de ejecutar y revisa el reporte con sus limitaciones.
6. **Sin internet**: activa *Ajustes → Modo demostración* para explorar con datos **simulados** (siempre etiquetados).

## Desarrollo

Requisitos: Node 22+.

```bash
npm ci --legacy-peer-deps   # instala dependencias fijadas en package-lock.json
npm test                    # pruebas unitarias e integración (vitest)
npm run typecheck
npm start                   # compila y abre la app
npm run start:demo          # idem con datos simulados
```

Prueba de extremo a extremo de la app Electron real (capturas en la carpeta indicada):

```bash
npm run build && node tests/e2e/smoke.mjs ./capturas            # Windows / con pantalla
xvfb-run -a node tests/e2e/smoke.mjs ./capturas                  # Linux sin pantalla
POLY_E2E_OFFLINE=1 node tests/e2e/smoke.mjs ./capturas           # incluye el estado «sin conexión»
```

### Generar el instalador

- **En Windows**: `npm run dist:win` → `dist/POLY-Setup-<versión>.exe` y `dist/win-unpacked/POLY.exe`.
- **En Linux** (sin wine): `scripts/dist-linux.sh` (ver `docs/DECISIONES.md` D12).
- `npm run hash` imprime los SHA-256 para `docs/ESTADO.md`.

Antes de publicar una versión: subir `version` en `package.json`, añadir migración si cambia el esquema (nunca editar una existente), `npm test`, construir, anotar hashes en `docs/ESTADO.md`.

## Documentación

| Archivo | Contenido |
|---|---|
| `docs/V1.md` | Alcance, pantallas y arquitectura. |
| `docs/CONTRATOS.md` | Contratos de datos versionados. |
| `docs/API_SOURCES.md` | Rutas oficiales verificadas y semántica. |
| `docs/DECISIONES.md` | Decisiones técnicas y cambios de esquema. |
| `docs/ESTADO.md` | Estado actual, pruebas, entregas y hashes. |
| `docs/TAREAS_FUTURAS.md` | Tareas independientes para colaboradores. |
| `AGENTS.md` | Reglas para cualquier asistente de IA que trabaje en el código. |

## Límites conocidos

- Los datos dependen de la API pública de Polymarket; si cambia, ver `docs/API_SOURCES.md`.
- El backtest es **aproximado**: no existe libro de órdenes histórico.
- Instalador sin firma de código (aviso de SmartScreen).
- Ningún resultado de muestra demuestra ventaja estadística.

## Actualizar POLY

Desde la 0.6.0: **Ajustes → Actualizar desde un archivo**. Pulsa «Buscar instalador en mis archivos…» y elige el `POLY-Setup-<versión>.exe` nuevo, o «Buscar en Descargas, Escritorio y Documentos». POLY comprueba que sea un instalador de POLY, que la versión sea más nueva y su SHA-256 (con `SHA256SUMS.txt` si está al lado); al confirmar guarda una copia de tus datos, abre el instalador y se cierra. También puedes ejecutar el Setup a mano. Tus datos se conservan.
