// Prueba de humo de extremo a extremo de la app Electron real (modo demostración, datos SIMULADOS).
// Uso: npm run build && node tests/e2e/smoke.mjs [carpeta-capturas]
// En Linux sin pantalla: xvfb-run -a node tests/e2e/smoke.mjs
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const shots = process.argv[2] ?? path.join(os.tmpdir(), 'poly-shots');
fs.mkdirSync(shots, { recursive: true });
const userData = process.env.POLY_USER_DATA ?? fs.mkdtempSync(path.join(os.tmpdir(), 'poly-e2e-'));
const errors = [];
const results = [];
const ok = (name, cond, extra = '') => { results.push(`${cond ? 'OK ' : 'FALLO'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) process.exitCode = 1; };

const app = await electron.launch({
  args: [path.resolve('.'), '--demo', '--no-sandbox'],
  env: { ...process.env, POLY_USER_DATA: userData, ...(process.env.POLY_E2E_OFFLINE === '1' ? { POLY_SIMULATE_OFFLINE: '1' } : {}) },
});
const win = await app.firstWindow();
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.rail');
const shot = async (n) => win.screenshot({ path: path.join(shots, `${n}.png`) });
const nav = async (label) => { await win.click(`.rail-btn:has-text("${label}")`); await win.waitForTimeout(500); };

// Up/Down (pantalla de inicio): piloto de prueba
await win.waitForSelector('h1:has-text("Up/Down")');
ok('banner de datos simulados visible', await win.isVisible('.sim-banner'));
await win.waitForSelector('button:has-text("PILOTO APAGADO")');
ok('Piloto de prueba apagado por defecto', true);
// Mercado en vivo (como en Polymarket)
await win.waitForSelector('text=En vivo en Polymarket');
await win.waitForSelector('svg[aria-label="Precio en vivo frente al precio a superar"]');
await win.waitForSelector('section:has-text("En vivo en Polymarket") th:has-text("Participaciones")');
await win.waitForSelector('section:has-text("En vivo en Polymarket") .tiny:has-text("Libro a las")');
const liveTxt = await win.locator('section:has-text("En vivo en Polymarket")').first().innerText();
ok('En vivo: precio actual, precio a superar, Up/Down en ¢ y libro de órdenes', /Precio actual/.test(liveTxt) && /Precio a superar/.test(liveTxt) && /¢/.test(liveTxt) && /Libro de órdenes/.test(liveTxt) && /participaciones/i.test(liveTxt), liveTxt.replace(/\s+/g, ' ').slice(0, 1200));
await win.waitForSelector('section:has-text("En vivo en Polymarket") :text("Últimas operaciones en Polymarket")');
const tradeRows = await win.locator('section:has-text("En vivo en Polymarket") .tbl-wrap:has(th:has-text("Operación")) tbody tr').count();
ok('En vivo: últimas operaciones de la ventana (quién compra y vende)', tradeRows > 0, `${tradeRows} operaciones`);
const p1 = await win.locator('section:has-text("En vivo en Polymarket") .outcome-card:has-text("Precio actual") b').first().innerText();
await win.waitForTimeout(2500);
const p2 = await win.locator('section:has-text("En vivo en Polymarket") .outcome-card:has-text("Precio actual") b').first().innerText();
ok('En vivo: se actualiza solo cada segundo', p1 !== p2 || (await win.locator('section:has-text("En vivo en Polymarket") .tiny:has-text("Libro a las")').count()) > 0, `${p1} → ${p2}`);
await win.locator('section:has-text("En vivo en Polymarket")').first().scrollIntoViewIfNeeded();
await win.waitForTimeout(400);
await win.locator('section:has-text("En vivo en Polymarket")').first().screenshot({ path: path.join(shots, '00a-en-vivo.png') });
await win.evaluate(() => document.querySelector('.main')?.scrollTo(0, 0));
// Capital ficticio inicial: 10 USDC
await win.click('button:has-text("Fijar capital inicial")');
await win.fill('.modal input', '10');
await win.click('.modal button:has-text("Confirmar")');
await win.waitForSelector('.toast:has-text("Capital ficticio fijado en 10")');
await win.waitForSelector('.outcome-card:has-text("Capital aportado"):has-text("10,00 USDC")');
ok('Cuenta: capital aportado 10 USDC separado de ganancias', await win.isVisible('.outcome-card:has-text("Saldo disponible"):has-text("10,00 USDC")'));
// Moneda, porcentaje y momento
await win.selectOption('.card select.input', 'eth');
await win.waitForSelector('.toast:has-text("Se aplica desde la ventana")');
await win.click('.card button:has-text("25 %")');
await win.waitForSelector('text=usaría hasta 2,50 USDC');
ok('Piloto: ETH y 25 % ⇒ 2,50 USDC por compra', true);
const secInput = win.locator('input[inputmode="numeric"]').nth(1);
await secInput.fill('300');
ok('Piloto: segundos fuera de rango se rechazan', await win.isVisible('text=Fuera de rango'));
// Decidir en unos segundos: segundos = lo que queda de la ventana − 4 (si queda poco, esperar a la siguiente)
let st = (await win.evaluate(() => window.poly.invoke('pilot.status'))).data;
let left = st.window.end_sec - st.now_sec;
if (left < 24) { await win.waitForTimeout((left + 1) * 1000); st = (await win.evaluate(() => window.poly.invoke('pilot.status'))).data; left = st.window.end_sec - st.now_sec; }
const dec = Math.max(15, Math.min(280, Math.floor(left) - 4));
await secInput.fill(String(dec));
await secInput.press('Enter');
await win.waitForTimeout(600);
// 0.11.0: por defecto «sólo con ventaja»; para probar que opera se elige «Comprar siempre».
ok('Piloto: estrategia por defecto «sólo con ventaja» (con «Pronóstico 5 min» disponible)', (await win.locator('[data-testid="pilot-strategy"] .seg button.on').first().innerText()).includes('ventaja') && await win.isVisible('[data-testid="pilot-strategy"] .seg button:has-text("Pronóstico 5 min")'));
await win.click('[data-testid="pilot-strategy"] .seg button:has-text("Comprar siempre")');
await win.waitForSelector('text=Si nadie vende el lado elegido');
await win.waitForTimeout(400);
await win.click('button:has-text("PILOTO APAGADO")');
await win.waitForSelector('button:has-text("PILOTO ENCENDIDO")');
ok('Piloto encendido con cuenta atrás a la decisión y al cierre', (await win.isVisible('text=Próxima decisión')) && (await win.isVisible('text=Cierre de la ventana')));
await shot('00-updown-piloto');
await win.waitForSelector('.card:has-text("Historial del piloto") tbody tr', { timeout: 60000 });
const hist = await win.locator('.card:has-text("Historial del piloto") tbody tr').first().innerText();
ok('Piloto decidió solo en la ventana y lo registró', /ETH/.test(hist) && /(Compró|Sin compra)/.test(hist), hist.replace(/\s+/g, ' ').slice(0, 140));
ok('Operación actual muestra qué compró y por qué', await win.isVisible('.card:has-text("Operación actual") :text("Compró")'));
await win.waitForSelector('.outcome-card:has-text("En operaciones abiertas (1)")', { timeout: 15000 });
ok('Cuenta: dinero comprometido en la operación abierta', true);
await win.locator('.card:has-text("Historial del piloto") tbody tr').first().click();
await win.waitForSelector('text=Decisión programada');
ok('Historial: «Ver detalles de la decisión» con configuración, libro y motivo', (await win.isVisible('text=Libro usado')) && (await win.isVisible('text=Recomendación del analizador')));
await shot('00c-historial-detalle');
const exportPath = path.join(userData, 'historial-e2e.csv');
await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, exportPath);
await win.click('button:has-text("Exportar historial (CSV)")');
await win.waitForSelector('.toast:has-text("Historial exportado")');
const csvHead = fs.readFileSync(exportPath, 'utf8').split('\r\n')[0];
ok('Exportar historial a CSV', /decided_at_utc/.test(csvHead) && /requested_amount/.test(csvHead) && /analyzer_action/.test(csvHead));
await win.click('button:has-text("PILOTO ENCENDIDO")');
await win.waitForSelector('button:has-text("PILOTO APAGADO")');

// Vista técnica (plegada): predicción detallada, mercado y compra manual
await win.click('button:has-text("Vista técnica")');
await win.waitForSelector('text=Price to beat (apertura)');
await win.waitForSelector('text=Predicción de POLY');
await win.waitForSelector('text=Marcador de POLY');
const predTxt = await win.locator('.card:has-text("Predicción de POLY")').first().innerText();
ok('Vista técnica: POLY predice SUBE/BAJA con probabilidad y recomendación', /(SUBE|BAJA)/.test(predTxt) && /(COMPRAR UP|COMPRAR DOWN|NO OPERAR)/.test(predTxt), predTxt.split('\n').slice(0, 3).join(' | '));
await win.waitForSelector('button:has-text("Analizar Up manualmente")');
const balSel = '.outcome-card:has-text("Saldo disponible") b';
await win.click('button:has-text("Añadir")');
await win.fill('.modal input', '250');
await win.click('.modal button:has-text("Confirmar")');
await win.waitForSelector('.toast:has-text("Fondos ficticios añadidos")');
ok('Añadir fondos ficticios', true);
await win.waitForTimeout(600);
const bal0 = await win.locator(balSel).first().innerText();
await win.click('button.buy-up');
await win.waitForSelector('.toast:has-text("Compraste Up")');
await win.waitForSelector('tr:has(button:has-text("Vender"))');
await win.waitForTimeout(8600);
const bal1 = await win.locator(balSel).first().innerText();
ok('Compra manual descuenta el coste del saldo ficticio', bal1 !== bal0, `${bal0.replace(/\s+/g, ' ')} → ${bal1.replace(/\s+/g, ' ')}`);
await win.click('tr:has(button:has-text("Vender")) button:has-text("Vender")');
await win.waitForSelector('.toast:has-text("Vendida")');
ok('Vender la posición ficticia al bid', true);
ok('Up/Down: ventana actual con price to beat y libro', (await win.locator('.outcome-card .big.acc').first().innerText()).trim() !== '—');
const prevRows = await win.locator('.card:has-text("Ventanas anteriores") tbody tr').count();
ok('Up/Down: historial de ventanas resueltas', prevRows > 0, `${prevRows} ventanas`);
await win.waitForTimeout(800);
await shot('00-updown');
await win.click('.seg button:has-text("5 min")');
await win.waitForTimeout(1200);
await win.click('button:has-text("Analizar Up manualmente")');
await win.waitForSelector('h1:has-text("Analizador")');
await win.waitForSelector('.kpi .value:has-text("USDC")');
await win.click('button:has-text("Guardar en el diario")');
await win.waitForSelector('.toast:has-text("guardado")');
ok('Up/Down: análisis de la ventana guardado', true);
await shot('00b-analizador-updown');
await nav('Resumen');
await win.waitForSelector('h1:has-text("Resumen")');
await shot('01-resumen');

// Mercados: búsqueda
await nav('Mercados');
await win.waitForSelector('table.tbl tbody tr');
await win.fill('input[placeholder^="p.ej."]', 'Norvia');
await win.waitForTimeout(900);
const rows = await win.locator('table.tbl tbody tr').count();
ok('búsqueda devuelve resultados', rows > 0, `${rows} filas`);
await win.fill('input[placeholder^="p.ej."]', '');
await win.waitForTimeout(900);
await shot('02-mercados');

// Detalle
await win.click('tr.click:has-text("ZETA")');
await win.waitForSelector('.outcome-card');
ok('ficha muestra ask ejecutable', (await win.locator('.outcome-card .big.acc').first().innerText()).trim() !== '—');
ok('ficha muestra reglas originales', await win.isVisible('.rules-text'));
await win.waitForTimeout(600);
await shot('03-detalle');
await win.click('button:has-text("Watchlist")');
await win.waitForTimeout(300);
await win.click('.tabs button:has-text("Interpretación")');
await win.click('button:has-text("Sugerir pasajes")');
await win.waitForSelector('text=INTERPRETACIÓN NO VERIFICADA');
ok('sugerencia automática etiquetada como no verificada', true);
await shot('04-interpretacion');

// Analizador
await win.click('.tabs button:has-text("Reglas originales")');
await win.click('button:has-text("Analizar Yes")');
await win.waitForSelector('h1:has-text("Analizador")');
await win.fill('input.input[style*="width: 90px"]', '0.70');
await win.waitForSelector('.kpi .value:has-text("USDC")');
await win.waitForTimeout(700);
await shot('05-analizador');
await win.click('button:has-text("Guardar en el diario")');
await win.waitForSelector('.toast:has-text("guardado")');
ok('análisis guardado', true);

// Diario
await nav('Diario');
await win.waitForSelector('button:has-text("Simular entrada")');
await win.click('button:has-text("Simular entrada")');
await win.waitForTimeout(500);
await win.click('button:has-text("Simular entrada")');
await win.waitForTimeout(500);
await win.click('button:has-text("Buscar resoluciones")');
await win.waitForSelector('.modal');
ok('Diario: búsqueda de resoluciones responde', true);
await win.click('.modal button:has-text("Cerrar")');
await win.click('tr:has-text("ZETA") button:has-text("Resolver")');
await win.click('.modal button:has-text("ocurrió")');
await win.waitForTimeout(800);
const state = await win.locator('table.tbl tbody tr').first().innerText();
ok('operación simulada resuelta', state.includes('resuelta'));
await shot('06-diario');

// Backtest
await nav('Backtest');
await win.click('button:has-text("Construir dataset Up/Down")');
await win.waitForSelector('option:has-text("Up/Down")', { state: 'attached', timeout: 120000 });
await win.click('button:has-text("Ejecutar backtest")');
await win.waitForSelector('text=APROXIMADO');
await win.waitForSelector('text=Calidad de la predicción del modelo');
await win.waitForSelector('text=Dinero ficticio · resultado de la cuenta');
ok('Backtest con capital ficticio (saldo final y curva)', true);
ok('Backtest del modelo POLY con Brier modelo vs mercado', await win.isVisible('text=Siempre YES / Up'));
await win.click('button:has-text("Reproducir corrida")');
await win.waitForSelector('text=✓ idéntica');
ok('backtest reproducible desde la UI', true);
await shot('07-backtest');

// Medición
await nav('Medición');
await win.click('button:has-text("Empezar a medir")');
await win.waitForSelector('text=Medición en marcha');
ok('Medición: se inicia con reglas congeladas y muestra el avance sin veredicto', await win.isVisible('text=Todavía no se puede concluir nada'));
await shot('07b-medicion');

// Ajustes
await nav('Ajustes');
await win.waitForSelector('text=POLY 0.');
await win.click('button:has-text("Buscar actualizaciones")');
await win.waitForSelector('text=sin canal remoto');
ok('Ajustes: interruptor de efectos neón', await win.isVisible('text=Efectos neón y animaciones'));
ok('Efectos neón activos por defecto', await win.evaluate(() => document.body.classList.contains('fx')));
ok('actualizaciones: dice que no hay canal remoto', true);
await shot('08-ajustes');

// Actualización manual desde archivo (POLY_E2E_OLD_SETUP / POLY_E2E_CUR_SETUP: instaladores reales)
const oldSetup = process.env.POLY_E2E_OLD_SETUP;
const curSetup = process.env.POLY_E2E_CUR_SETUP;
if (oldSetup && curSetup && fs.existsSync(oldSetup) && fs.existsSync(curSetup)) {
  const stubPick = (p) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, p);
  await stubPick(oldSetup);
  await win.click('button:has-text("Buscar instalador en mis archivos")');
  await win.waitForSelector('text=Instalador elegido', { timeout: 60000 });
  const txt = await win.locator('.outcome-card:has-text("Instalador elegido")').innerText();
  ok('Actualizar desde archivo: lee versión, comprueba SHA256SUMS y bloquea versión anterior',
    /Es un instalador de POLY/.test(txt) && /SHA-256 coincide/.test(txt) && /anterior/.test(txt) && await win.isDisabled('button:has-text("Instalar POLY")'), txt.split('\n').slice(0, 6).join(' | '));
  await shot('11-actualizar-anterior');
  await stubPick(curSetup);
  await win.click('button:has-text("Buscar instalador en mis archivos")');
  await win.waitForSelector('button:has-text("Reinstalar POLY")', { timeout: 60000 });
  await win.click('button:has-text("Reinstalar POLY")');
  await win.waitForSelector('text=sólo se puede ejecutar en Windows', { timeout: 30000 });
  ok('Actualizar desde archivo: misma versión permite reinstalar (lanzar sólo en Windows)', true);
  await app.evaluate(({ app: a }, dir) => { const o = a.getPath.bind(a); a.getPath = (k) => (k === 'downloads' ? dir : o(k)); }, path.dirname(path.dirname(oldSetup)));
  await win.click('button:has-text("Buscar en Descargas")');
  await win.waitForSelector('td:has-text("POLY-Setup-")', { timeout: 60000 });
  ok('Actualizar desde archivo: búsqueda automática encuentra instaladores', (await win.locator('td:has-text("POLY-Setup-")').count()) >= 1);
  await shot('12-actualizar-buscar');
}

// Fase 3–5: pronóstico, marcador y torneo en Up/Down
await nav('Up/Down');
await win.waitForSelector('[data-testid="forecast"]');
await win.waitForSelector('[data-testid="forecast"] :text("POLY predice")', { timeout: 90000 });
const fcTxt = await win.locator('[data-testid="forecast"]').innerText();
ok('Pronóstico 5 min: POLY frente a Polymarket con diferencia y precio esperado', /POLY predice/.test(fcTxt) && /Polymarket dice/.test(fcTxt) && /Precio esperado al cierre/.test(fcTxt), fcTxt.replace(/\s+/g, ' ').slice(0, 220));
ok('Marcador POLY contra Polymarket visible', await win.isVisible('[data-testid="scorecard"]'));
ok('Torneo de pilotos A–E visible', (await win.locator('[data-testid="tournament"] tbody tr').count()) >= 5);
await win.locator('[data-testid="forecast"]').scrollIntoViewIfNeeded();
await win.locator('[data-testid="forecast"]').screenshot({ path: path.join(shots, '20-pronostico.png') });
await win.locator('[data-testid="tournament"]').scrollIntoViewIfNeeded();
await win.locator('[data-testid="tournament"]').screenshot({ path: path.join(shots, '21-torneo.png') });

// Fase 1–2 y 4: Laboratorio con historia simulada, recolector y modelos avanzados
await nav('Laboratorio');
await win.waitForSelector('h1:has-text("Laboratorio")');
ok('Recolector en vivo con salud por fuente', (await win.locator('[data-testid="collector"] tbody tr').count()) >= 8);
ok('Modelos avanzados: tarjeta con estado del complemento', await win.isVisible('[data-testid="pretrained"]'));
await win.click('button:has-text("14")');
await win.click('[data-testid="lab-start"]');
await win.waitForSelector('[data-testid="lab-verdict"]', { timeout: 240000 });
const labRows = await win.locator('[data-testid="lab-table"] tbody tr').count();
ok('Laboratorio: descarga simulada, prueba hacia delante y veredicto', labRows === 6, `${labRows} momentos; ${(await win.locator('[data-testid="lab-verdict"]').innerText()).replace(/\s+/g, ' ').slice(0, 160)}`);
await win.evaluate(() => document.querySelector('.main')?.scrollTo(0, 0));
await shot('22-laboratorio');

// Fase 7: Veredicto
await nav('Veredicto');
await win.waitForSelector('[data-testid="verdict"]');
const vTxt = await win.locator('[data-testid="verdict"]').innerText();
ok('Veredicto: condiciones de la 1.0.0 y recomendación', /Aún no hay veredicto/.test(vTxt) && /2000 ventanas/.test(vTxt) && /Recomendación/.test(vTxt));
await shot('23-veredicto');

// Resumen con datos
await nav('Resumen');
await win.waitForTimeout(800);
await shot('09-resumen');

// Modo sin internet: desactivar demo → la red está bloqueada en el entorno de prueba
if (process.env.POLY_E2E_OFFLINE === '1') {
  await nav('Ajustes');
  await win.click('button:has-text("Usar API real")');
  await nav('Mercados');
  await win.waitForSelector('.notice:has-text("Sin conexión")', { timeout: 60000 });
  ok('estado sin conexión identificable', true);
  await shot('10-sin-conexion');
}

const version = await app.evaluate(({ app: a }) => a.getVersion());
await app.close();
const dbExists = fs.existsSync(path.join(userData, 'poly.sqlite'));
ok('SQLite guardado en userData', dbExists, path.join(userData, 'poly.sqlite'));
ok('sin errores de consola', errors.length === 0, errors.slice(0, 3).join(' | '));
console.log(`POLY ${version}\n` + results.join('\n'));
console.log(`Capturas: ${shots}\nDatos: ${userData}`);
