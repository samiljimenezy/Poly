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

// Up/Down (pantalla de inicio)
await win.waitForSelector('h1:has-text("Up/Down")');
ok('banner de datos simulados visible', await win.isVisible('.sim-banner'));
await win.waitForSelector('text=Price to beat (apertura)');
await win.waitForSelector('text=Predicción de POLY');
await win.waitForSelector('text=Marcador de POLY');
const predTxt = await win.locator('.card:has-text("Predicción de POLY")').first().innerText();
ok('Up/Down: POLY predice SUBE/BAJA con probabilidad y recomendación', /(SUBE|BAJA)/.test(predTxt) && /(COMPRAR UP|COMPRAR DOWN|NO OPERAR)/.test(predTxt), predTxt.split('\n').slice(0, 3).join(' | '));
await win.waitForSelector('button:has-text("Analizar Up manualmente")');
// Piloto automático
await win.waitForSelector('button:has-text("PILOTO ON")');
ok('Piloto automático encendido por defecto con cuenta atrás', await win.isVisible('text=próxima decisión'));
await win.click('button:has-text("PILOTO ON")');
await win.waitForSelector('button:has-text("PILOTO OFF")');
await win.click('button:has-text("PILOTO OFF")');
await win.waitForSelector('button:has-text("PILOTO ON")');
ok('Piloto automático: apagar y encender', true);
await win.click('button:has-text("Ajustes del piloto")');
ok('Piloto: modo último minuto por defecto con frenos visibles', (await win.isVisible('text=Modo: último minuto')) && (await win.isVisible('text=Frenos · hoy')));
await win.click('.seg button:has-text("Seguir la predicción")');
await win.waitForSelector('text=Modo: seguir la predicción');
ok('Piloto: cambiar a modo seguir la predicción', true);
await win.click('button:has-text("Cerrar ajustes")');
ok('Registro del piloto visible', await win.isVisible('text=Registro del piloto automático'));
// Dinero ficticio
await win.waitForSelector('text=Cuenta ficticia');
ok('Cuenta muestra aporte → ahora → ganancia %', await win.isVisible('text=Ganancia sobre tu aporte') && await win.isVisible('text=Aportaste'));
const balSel = '.outcome-card:has-text("Saldo disponible") b';
const bal0 = await win.locator(balSel).first().innerText();
ok('Cuenta ficticia con saldo inicial', bal0.includes('1000') || bal0.includes('1.000'), bal0.replace(/\s+/g, ' '));
await win.click('button.buy-up');
await win.waitForSelector('.toast:has-text("Compraste Up")');
await win.waitForSelector('tr:has(button:has-text("Vender"))');
await win.waitForTimeout(5600);
const bal1 = await win.locator(balSel).first().innerText();
ok('Comprar Up descuenta el coste del saldo ficticio', bal1 !== bal0, `${bal0.replace(/\s+/g, ' ')} → ${bal1.replace(/\s+/g, ' ')}`);
await win.waitForTimeout(900);
await shot('00a-updown-posicion');
await win.click('tr:has(button:has-text("Vender")) button:has-text("Vender")');
await win.waitForSelector('.toast:has-text("Vendida")');
ok('Vender la posición ficticia al bid', true);
await win.click('button:has-text("Añadir")');
await win.fill('.modal input', '250');
await win.click('.modal button:has-text("Confirmar")');
await win.waitForSelector('.toast:has-text("Fondos ficticios añadidos")');
ok('Añadir fondos ficticios', true);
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
