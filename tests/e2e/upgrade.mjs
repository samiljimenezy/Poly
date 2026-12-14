// Comprueba que la app (versión actual) abre una carpeta de datos creada por una versión anterior,
// migra el esquema con copia de seguridad y conserva los registros. Uso:
//   POLY_USER_DATA=<carpeta con poly.sqlite antiguo> node tests/e2e/upgrade.mjs
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
const ud = process.env.POLY_USER_DATA;
if (!ud || !fs.existsSync(path.join(ud, 'poly.sqlite'))) { console.error('POLY_USER_DATA debe contener poly.sqlite'); process.exit(2); }
const app = await electron.launch({ args: [path.resolve('.'), '--no-sandbox'], env: { ...process.env } });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.rail');
await win.click('.rail-btn:has-text("Resumen")');
await win.waitForSelector('text=Watchlist');
const wl = await win.locator('.card:has-text("Watchlist") button.btn.ghost').count();
await win.click('.rail-btn:has-text("Ajustes")');
await win.waitForSelector('text=Esquema de base de datos');
const text = await win.locator('.card:has-text("Versión instalada")').innerText();
if (process.argv[2]) await win.screenshot({ path: process.argv[2] });
await app.close();
const backups = fs.existsSync(path.join(ud, 'backups')) ? fs.readdirSync(path.join(ud, 'backups')) : [];
console.log(JSON.stringify({ watchlist_items_visible: wl, version_card: text.replace(/\n+/g, ' | '), backups }, null, 1));
