// Prueba larga ACELERADA (no sustituye a los 14 días reales): abre POLY en modo demostración con el piloto en
// «Pronóstico 5 min», el recolector y el torneo, y mide memoria y tamaño de la base cada minuto.
// Uso: npm run build && xvfb-run -a node tests/e2e/soak.mjs [minutos]
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const minutes = Number(process.argv[2] ?? 8);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-soak-'));
const app = await electron.launch({ args: [path.resolve('.'), '--demo', '--no-sandbox'], env: { ...process.env, POLY_USER_DATA: userData } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.waitForSelector('.rail');
await win.evaluate(async () => {
  await window.poly.invoke('paper.reset', { amount: '10' });
  await window.poly.invoke('pilot.setConfig', { enabled: true, strategy: 'pronostico' });
});
const rows = [];
for (let m = 0; m <= minutes; m++) {
  const rss = await app.evaluate(() => process.memoryUsage().rss);
  const heap = await app.evaluate(() => process.memoryUsage().heapUsed);
  const rheap = await win.evaluate(() => (performance).memory?.usedJSHeapSize ?? 0);
  const db = fs.existsSync(path.join(userData, 'poly.sqlite')) ? fs.statSync(path.join(userData, 'poly.sqlite')).size : 0;
  const t = (await win.evaluate(() => window.poly.invoke('tournament.status'))).data;
  const c = (await win.evaluate(() => window.poly.invoke('collector.status'))).data;
  rows.push({ min: m, main_rss_mb: +(rss / 1048576).toFixed(1), main_heap_mb: +(heap / 1048576).toFixed(1), renderer_heap_mb: +(rheap / 1048576).toFixed(1), db_kb: Math.round(db / 1024), torneo: t.pilots.reduce((a, p) => a + p.trades, 0), pendientes: c.pending, filas: c.rows_total });
  console.log(JSON.stringify(rows[rows.length - 1]));
  if (m < minutes) await new Promise((r) => setTimeout(r, 60_000));
}
await app.close();
const first = rows[1] ?? rows[0];
const last = rows[rows.length - 1];
console.log(`RESULTADO ${minutes} min · memoria principal ${first.main_heap_mb} → ${last.main_heap_mb} MB · pantalla ${first.renderer_heap_mb} → ${last.renderer_heap_mb} MB · base ${first.db_kb} → ${last.db_kb} KB · errores de consola ${errors.length}`);
if (errors.length) console.log(errors.slice(0, 5).join('\n'));
