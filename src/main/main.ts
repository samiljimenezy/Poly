/**
 * Proceso principal de Electron. Responsabilidades: ventana segura, base de datos en userData,
 * validación IPC, diálogos del sistema y ciclo de vida. La lógica vive en src/services.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerSaveBlocker, screen, session, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FixtureProvider } from '../connectors/fixtures';
import { HttpClient } from '../connectors/http';
import { PolymarketProvider } from '../connectors/polymarket';
import { createCore, type Core } from '../services/core';
import { ENGINE_VERSION } from '../backtest/engine';
import { FORMULA_VERSION } from '../analytics/engine';
import { CONTRACT_VERSION, type AppInfo } from '../shared/contracts';
import { Db, MigrationError } from '../storage/db';
import { LATEST_SCHEMA_VERSION } from '../storage/migrations';
import { checkDbFile, findRecoveryCandidates, restoreFrom, setAsideDamaged } from '../storage/recovery';
import { createLogger } from './log';
import { schemas, type Method } from './ipc-schemas';
import { inspectInstaller, scanInstallers } from '../updates/localInstaller';
import { RtdsPriceFeed } from '../connectors/rtds';
import { ClobMarketFeed } from '../connectors/clobws';
import { LiquidationFeed, PublicSignalSource } from '../connectors/signals';
import { ExternalModelClient } from '../connectors/externalModel';
import type { CollectorConfig } from '../shared/contracts';

declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;

const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : app.getVersion();
const BUILD_DATE = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : 'desarrollo';

// Datos del usuario SIEMPRE fuera de la instalación: %APPDATA%\POLY
app.setName('POLY');
app.commandLine.appendSwitch('lang', 'es');
// Sin tráfico de red ajeno a la API pública: desactiva el actualizador de componentes de Chromium.
app.commandLine.appendSwitch('disable-component-update');
if (process.env.POLY_USER_DATA) app.setPath('userData', process.env.POLY_USER_DATA);
const dataDir = app.getPath('userData');
const dbPath = path.join(dataDir, 'poly.sqlite');
const backupDir = path.join(dataDir, 'backups');
const log = createLogger(path.join(dataDir, 'logs'));

let core: Core | null = null;
let db: Db | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let awakeId: number | null = null;
/** Arrancado por Windows al iniciar sesión: empieza oculto en la bandeja. */
const startHidden = process.argv.includes('--recolector');
/** Modo servidor (Linux sin escritorio, pantalla virtual): sin bandeja, ventana a pantalla completa y cierre ordenado con SIGTERM. */
const serverMode = process.argv.includes('--servidor') || process.env.POLY_SERVIDOR === '1';
if (serverMode) {
  // systemd detiene el servicio con SIGTERM: se cierra como «Salir» para guardar la base.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { quitting = true; app.quit(); });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(start).catch((e) => fatal('Error al iniciar POLY', e));
}

function fatal(title: string, e: unknown) {
  const msg = e instanceof MigrationError
    ? `${e.message}${e.backupPath ? `\n\nCopia de seguridad: ${e.backupPath}` : ''}\n\nTus datos están en: ${dbPath}`
    : `${(e as Error)?.message ?? e}`;
  log('error', `${title}: ${msg}`);
  dialog.showErrorBox(title, msg);
  app.exit(1);
}

function isDemo(): boolean {
  return core?.data.getSettings().demo_mode === '1';
}

function makeProvider(demo: boolean) {
  if (demo) return new FixtureProvider();
  // POLY_SIMULATE_OFFLINE=1: sólo para pruebas del estado "sin conexión" (simula fallo de red inmediato).
  const fetchImpl = process.env.POLY_SIMULATE_OFFLINE === '1'
    ? async () => { throw new TypeError('fetch failed (red desactivada para pruebas)'); }
    : globalThis.fetch;
  const http = new HttpClient(fetchImpl as never, { log: (m) => log('warn', m) });
  return new PolymarketProvider(http);
}

/**
 * La base está dañada: explicar y ofrecer restaurar la copia válida más reciente o empezar de cero.
 * Nunca se borra el archivo dañado (se aparta como poly-danada-<fecha>.sqlite). Devuelve false si el usuario sale.
 */
async function recoverDamagedDb(problem: string, wasm: Uint8Array): Promise<boolean> {
  log('error', `Base de datos dañada (${dbPath}): ${problem}`);
  const cands = await findRecoveryCandidates(backupDir, LATEST_SCHEMA_VERSION, wasm);
  const best = cands[0];
  const when = (iso: string) => new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
  const buttons = best ? [`Restaurar la copia del ${when(best.modified_utc)}`, 'Empezar con una base nueva', 'Salir'] : ['Empezar con una base nueva', 'Salir'];
  const r = await dialog.showMessageBox({
    type: 'warning',
    title: 'POLY',
    message: 'La base de datos de POLY está dañada',
    detail: `El archivo ${dbPath} no se puede usar: ${problem}.\n\n`
      + (best
        ? `Copia válida más reciente: ${best.file_name} (${when(best.modified_utc)}, esquema v${best.schema_version}). Se recupera todo lo guardado hasta ese momento; lo posterior se pierde.\n\n`
        : 'No se encontró ninguna copia válida en la carpeta de copias.\n\n')
      + 'El archivo dañado NO se borra: se guarda como poly-danada-<fecha>.sqlite en la misma carpeta.',
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  const choice = buttons[r.response];
  if (choice === 'Salir') return false;
  if (best && r.response === 0) {
    const aside = restoreFrom(best.path, dbPath);
    log('info', `Base restaurada desde ${best.path}; dañada apartada en ${aside}`);
  } else {
    const aside = setAsideDamaged(dbPath);
    log('info', `Base nueva; dañada apartada en ${aside}`);
  }
  return true;
}

async function start() {
  Menu.setApplicationMenu(null);
  if (serverMode) log('info', `modo servidor (${process.platform}-${process.arch}): sin bandeja, ventana a pantalla completa`);
  const wasm = fs.readFileSync(path.join(__dirname, 'sql-wasm.wasm'));
  if (fs.existsSync(dbPath)) {
    const check = await checkDbFile(dbPath, wasm);
    if (!check.ok && !(await recoverDamagedDb(check.problem ?? 'desconocido', wasm))) return app.exit(0);
  }
  try {
    db = await Db.open({ filePath: dbPath, backupDir, wasmBinary: wasm, appVersion: APP_VERSION });
  } catch (e) {
    if (!(e instanceof MigrationError) && /not a database|malformed|corrupt/i.test((e as Error).message)) {
      if (!(await recoverDamagedDb((e as Error).message, wasm))) return app.exit(0);
      try {
        db = await Db.open({ filePath: dbPath, backupDir, wasmBinary: wasm, appVersion: APP_VERSION });
      } catch (e2) {
        return fatal('No se pudo abrir la base de datos de POLY', e2);
      }
    } else {
      return fatal('No se pudo abrir la base de datos de POLY', e);
    }
  }
  if (db.lastBackupPath) log('info', `Migración v${db.migratedFrom}→v${db.migratedTo}; copia en ${db.lastBackupPath}`);
  db.run('INSERT OR REPLACE INTO app_meta(key, value) VALUES (?,?)', ['last_app_version', APP_VERSION]);

  // Precio en vivo de Polymarket (sólo se conecta cuando la pantalla lo pide y la fuente es real).
  const feed = new RtdsPriceFeed({ log: (m) => log('warn', m) });
  // Libro y operaciones en tiempo real (canal público de mercado del CLOB).
  const marketFeed = new ClobMarketFeed({ log: (m) => log('warn', m) });
  const liquidations = new LiquidationFeed();
  app.on('before-quit', () => { quitting = true; feed.close(); marketFeed.close(); liquidations.close(); });
  const signalHttp = process.env.POLY_SIMULATE_OFFLINE === '1'
    ? new HttpClient((async () => { throw new TypeError('fetch failed (red desactivada para pruebas)'); }) as never, { maxRetries: 0 })
    : new HttpClient(globalThis.fetch as never, { log: (m) => log('warn', m), maxRetries: 1, timeoutMs: 8000 });
  core = createCore({
    db,
    provider: new FixtureProvider(),
    appVersion: APP_VERSION,
    log,
    feed,
    marketFeed,
    labDir: path.join(dataDir, 'lab'),
    signals: new PublicSignalSource(signalHttp),
    externalModel: new ExternalModelClient(async (url, init) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), init?.timeoutMs ?? 5000);
      try {
        const r = await fetch(url, { method: init?.method ?? 'GET', body: init?.body, headers: init?.body ? { 'content-type': 'application/json' } : undefined, signal: ctrl.signal });
        return { status: r.status, json: await r.json().catch(() => null) };
      } finally { clearTimeout(timer); }
    }),
    externalFolder: modelsFolder(),
    liquidations,
    historyFetch: process.env.POLY_SIMULATE_OFFLINE === '1'
      ? async () => { throw new TypeError('fetch failed (red desactivada para pruebas)'); }
      : async (url: string) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 90_000);
        try {
          const r = await fetch(url, { signal: ctrl.signal });
          return { status: r.status, body: r.status === 200 ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0) };
        } finally {
          clearTimeout(timer);
        }
      },
    onProgress: (task, done, total) => win?.webContents.send('poly:progress', { task, done, total }),
  });
  // --demo / POLY_DEMO=1 sólo fijan el ajuste inicial; luego se puede cambiar desde Ajustes.
  if (process.argv.includes('--demo') || process.env.POLY_DEMO === '1') core.data.setSetting('demo_mode', '1');
  core.setProvider(makeProvider(isDemo()));
  log('info', `POLY ${APP_VERSION} iniciado. Fuente: ${core.ctx.provider.source}. Datos: ${dataDir}`);

  // Seguridad: denegar permisos, navegación y ventanas nuevas.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev) => ev.preventDefault());
  });

  ipcMain.handle('poly:invoke', async (_e, method: string, args: unknown) => {
    try {
      if (!(method in schemas)) throw Object.assign(new Error(`Método no permitido: ${method}`), { kind: 'validation' });
      const parsed = schemas[method as Method].safeParse(args);
      if (!parsed.success) throw Object.assign(new Error(`Entrada inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`), { kind: 'validation' });
      const data = await handle(method as Method, parsed.data);
      return { ok: true, data };
    } catch (e) {
      const err = e as Error & { kind?: string };
      if (err.name !== 'ValidationError' && err.kind !== 'validation') log('error', `${method}: ${err.message}`);
      return { ok: false, error: { kind: err.kind ?? (err.name === 'ValidationError' ? 'validation' : 'error'), message: err.message } };
    }
  });

  createWindow();
  applyCollector(core.recorder.config());
  if (!isDemo() && core.recorder.config().enabled && process.env.POLY_SIMULATE_OFFLINE !== '1') liquidations.start();
  // Programador de predicciones automáticas (forward test). Sólo mientras la app está abierta.
  const fwTimer = setInterval(() => {
    core?.tick().then((r) => {
      if (r.recorded || r.resolved || r.traded || r.measured) win?.webContents.send('poly:progress', { task: 'forward', done: r.recorded, total: r.resolved });
      if (r.pilot.decided || r.pilot.synced) win?.webContents.send('poly:progress', { task: 'pilot', done: r.pilot.decided, total: r.pilot.synced });
      if (r.recorder.recorded || r.recorder.resolved) win?.webContents.send('poly:progress', { task: 'collector', done: r.recorder.recorded, total: r.recorder.resolved });
    }).catch((e) => log('warn', `tick: ${(e as Error).message}`));
  }, 5000);
  app.on('before-quit', () => clearInterval(fwTimer));
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
}

function appInfo(): AppInfo {
  return {
    version: APP_VERSION,
    build_date_utc: BUILD_DATE,
    engine_version: ENGINE_VERSION,
    formula_version: FORMULA_VERSION,
    contract_version: CONTRACT_VERSION,
    schema_version: db!.schemaVersion(),
    data_dir: dataDir,
    db_path: dbPath,
    demo_mode: core!.ctx.provider.source === 'fixture-simulado',
    electron: process.versions.electron ?? '',
    platform: `${process.platform}-${process.arch}`,
  };
}

const ALLOWED_HOSTS = ['polymarket.com', 'docs.polymarket.com'];

/** Instaladores que el usuario eligió o que POLY encontró en esta sesión: sólo esos se pueden inspeccionar o lanzar. */
const knownInstallers = new Set<string>();
const keyOf = (p: string) => path.resolve(p).toLowerCase();

function installerRoots(): string[] {
  const roots: string[] = [];
  for (const k of ['downloads', 'desktop', 'documents'] as const) {
    try { roots.push(app.getPath(k)); } catch { /* sin esa carpeta */ }
  }
  return roots;
}

async function handle(method: Method, a: any): Promise<unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const c = core!;
  switch (method) {
    case 'app.info':
      return appInfo();
    case 'app.openExternal': {
      const u = new URL(a.url);
      if (u.protocol !== 'https:' || !ALLOWED_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) throw new Error('Sólo se abren enlaces https de polymarket.com');
      await shell.openExternal(u.toString());
      return true;
    }
    case 'app.openDataDir':
      await shell.openPath(dataDir);
      return true;
    case 'settings.set': {
      c.data.setSetting(a.key, a.value);
      if (a.key === 'demo_mode') {
        c.setProvider(makeProvider(isDemo()));
        log('info', `Fuente cambiada a ${c.ctx.provider.source}`);
      }
      return appInfo();
    }
    case 'updates.pickInstaller': {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Elige el instalador de POLY',
        defaultPath: app.getPath('downloads'),
        properties: ['openFile'],
        filters: [{ name: 'Instalador de POLY', extensions: ['exe'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      knownInstallers.add(keyOf(r.filePaths[0]));
      return inspectInstaller(r.filePaths[0], APP_VERSION);
    }
    case 'updates.scanInstallers': {
      const list = scanInstallers(installerRoots(), APP_VERSION);
      for (const c2 of list) knownInstallers.add(keyOf(c2.path));
      return { roots: installerRoots(), installers: list };
    }
    case 'updates.inspect': {
      if (!knownInstallers.has(keyOf(a.path))) throw Object.assign(new Error('Ese archivo no fue elegido ni encontrado en esta sesión.'), { kind: 'validation' });
      return inspectInstaller(a.path, APP_VERSION);
    }
    case 'updates.install': {
      if (!knownInstallers.has(keyOf(a.path))) throw Object.assign(new Error('Ese archivo no fue elegido ni encontrado en esta sesión.'), { kind: 'validation' });
      const info = await inspectInstaller(a.path, APP_VERSION);
      if (info.sha256 !== a.sha256) throw new Error('El archivo cambió desde que se comprobó. Vuelve a elegirlo.');
      if (!info.can_install) throw new Error(`No se puede instalar: ${info.problems.join(' ') || 'versión no válida.'}`);
      if (process.platform !== 'win32') throw new Error('El instalador de POLY sólo se puede ejecutar en Windows.');
      const ok = await dialog.showMessageBox(win!, {
        type: 'question', buttons: ['Cancelar', `Instalar POLY ${info.version}`], defaultId: 1, cancelId: 0,
        message: info.comparison === 'igual' ? `¿Reinstalar POLY ${info.version}?` : `¿Actualizar POLY ${APP_VERSION} → ${info.version}?`,
        detail: `Archivo: ${info.path}\nSHA-256: ${info.sha256}\n\nAntes se guarda una copia de tus datos. POLY se cerrará y se abrirá el instalador; sigue sus pasos. Tus datos (cuenta ficticia, predicciones, diario, ajustes) se conservan. El instalador no está firmado: Windows puede avisar («Más información» → «Ejecutar de todas formas»).`,
      });
      if (ok.response !== 1) return null;
      const backup = db!.backupTo(backupDir, `antes-de-actualizar-${APP_VERSION}-a-${info.version}`);
      log('info', `Actualización manual: ${APP_VERSION} → ${info.version} desde ${info.path} (sha256 ${info.sha256}); copia ${backup}`);
      const child = spawn(info.path, [], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => app.quit(), 800);
      return { backup, launched: true, version: info.version };
    }
    case 'pretrained.openFolder': {
      const f = modelsFolder();
      if (!fs.existsSync(f)) throw new Error('No se encontró la carpeta del complemento.');
      await shell.openPath(f);
      return f;
    }
    case 'collector.setConfig': {
      c.recorder.setConfig(a);
      applyCollector(c.recorder.config());
      return c.recorder.status();
    }
    case 'data.backup':
      return db!.backupTo(backupDir, 'manual');
    case 'data.export': {
      const ext = a.kind === 'json' ? 'json' : 'csv';
      const def = `poly-${a.kind}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(app.getPath('documents'), def), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
      if (r.canceled || !r.filePath) return null;
      const content = a.kind === 'json' ? JSON.stringify(c.data.exportAll(), null, 2)
        : a.kind === 'csv-signals' ? c.recorder.exportCsv()
        : c.data.csv(a.kind === 'csv-analyses' ? 'analyses' : a.kind === 'csv-measure' ? 'measure' : a.kind === 'csv-tournament' ? 'tournament' : 'trades');
      fs.writeFileSync(r.filePath, a.kind === 'json' ? content : '﻿' + content, 'utf8');
      return r.filePath;
    }
    case 'pilot.export': {
      const mode = c.pilot.exportRows()[0]?.data_mode ?? (c.ctx.provider.source === 'fixture-simulado' ? 'simulado' : 'real');
      const def = `POLY-historial-piloto-${mode}-${new Date().toISOString().slice(0, 10)}.${a.format}`;
      const r = await dialog.showSaveDialog(win!, { title: 'Exportar historial del piloto', defaultPath: path.join(app.getPath('documents'), def), filters: [{ name: a.format.toUpperCase(), extensions: [a.format] }] });
      if (r.canceled || !r.filePath) return null;
      const content = a.format === 'json' ? JSON.stringify(c.pilot.exportJson(APP_VERSION), null, 2) : '\uFEFF' + c.pilot.exportCsv();
      fs.writeFileSync(r.filePath, content, 'utf8');
      return { path: r.filePath, rows: c.pilot.exportRows().length };
    }
    case 'verdict.export': {
      const rep = c.verdict.report();
      const def = `POLY-veredicto-${rep.data_mode}-${rep.generated_at_utc.slice(0, 10)}.${a.format}`;
      const r = await dialog.showSaveDialog(win!, { title: 'Exportar veredicto', defaultPath: path.join(app.getPath('documents'), def), filters: [{ name: a.format === 'md' ? 'Texto (Markdown)' : 'JSON', extensions: [a.format] }] });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, a.format === 'json' ? JSON.stringify(rep, null, 2) : c.verdict.markdown(), 'utf8');
      return { path: r.filePath };
    }
    case 'lab.export': {
      const run = c.lab.getRun(a.id);
      if (!run) throw new Error('Análisis no encontrado.');
      const def = `POLY-laboratorio-${run.data_mode}-${run.created_at_utc.slice(0, 10)}.${a.format}`;
      const r = await dialog.showSaveDialog(win!, { title: 'Exportar análisis del Laboratorio', defaultPath: path.join(app.getPath('documents'), def), filters: [{ name: a.format.toUpperCase(), extensions: [a.format] }] });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, a.format === 'json' ? JSON.stringify(run, null, 2) : '\uFEFF' + c.lab.exportCsv(a.id), 'utf8');
      return { path: r.filePath };
    }
    case 'data.import': {
      const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Exportación POLY', extensions: ['json'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      const stat = fs.statSync(r.filePaths[0]);
      if (stat.size > 200 * 1024 * 1024) throw new Error('Archivo demasiado grande (>200 MB).');
      const bundle = c.data.validateBundle(JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')));
      const ok = await dialog.showMessageBox(win!, {
        type: 'warning', buttons: ['Cancelar', 'Reemplazar mis datos'], defaultId: 0, cancelId: 0,
        message: 'Importar reemplazará tus datos actuales',
        detail: `Archivo exportado el ${bundle.exported_at_utc} (POLY ${bundle.app_version}, esquema v${bundle.schema_version}). Antes se creará una copia de seguridad automática.`,
      });
      if (ok.response !== 1) return null;
      const backup = db!.backupTo(backupDir, 'antes-de-importar');
      const counts = c.data.importAll(bundle);
      db!.saveNow();
      return { backup, counts };
    }
    default:
      return c.dispatch(method, a);
  }
}

/** Carpeta con el complemento «Modelos avanzados» (incluida en el instalador). */
function modelsFolder() {
  return app.isPackaged ? path.join(process.resourcesPath, 'poly-modelos') : path.resolve('tools', 'poly-modelos');
}

/** Modo recolector: bandeja junto al reloj, sin suspensión e inicio con Windows (según los ajustes). */
function applyCollector(cfg: CollectorConfig) {
  // En el servidor no hay bandeja ni suspensión que evitar: la ventana siempre está abierta en la pantalla virtual.
  if (serverMode) cfg = { ...cfg, tray: false, keep_awake: false };
  try {
    if (cfg.enabled && cfg.keep_awake) { if (awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension'); }
    else if (awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
  } catch (e) { log('warn', `sin suspensión: ${(e as Error).message}`); }
  try {
    if (cfg.tray && !tray) {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'renderer', 'assets', 'mark.png')).resize({ width: 16, height: 16 }));
      tray.setToolTip('POLY · recolector de señales');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Abrir POLY', click: () => { if (!win) createWindow(); win?.show(); win?.focus(); } },
        { type: 'separator' },
        { label: 'Salir de POLY', click: () => { quitting = true; app.quit(); } },
      ]));
      tray.on('click', () => { if (!win) createWindow(); win?.show(); win?.focus(); });
    } else if (!cfg.tray && tray) { tray.destroy(); tray = null; }
  } catch (e) { log('warn', `bandeja: ${(e as Error).message}`); tray = null; }
  try {
    if (process.platform === 'win32' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: cfg.start_with_windows, args: ['--recolector'] });
  } catch (e) { log('warn', `inicio con Windows: ${(e as Error).message}`); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0B1018',
    title: `POLY ${APP_VERSION}`,
    icon: path.join(__dirname, 'renderer', 'assets', 'mark.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  if (serverMode) {
    // Ocupa toda la pantalla virtual (no hay gestor de ventanas que la maximice).
    const fit = () => { const a = screen.getPrimaryDisplay().workArea; win?.setBounds({ x: a.x, y: a.y, width: Math.max(a.width, 1080), height: Math.max(a.height, 680) }); };
    win.once('ready-to-show', fit);
    screen.on('display-metrics-changed', fit);
  }
  win.once('ready-to-show', () => { if (!(startHidden && tray)) win?.show(); });
  // Con la bandeja activa, cerrar la ventana la oculta: POLY sigue recolectando junto al reloj.
  win.on('close', (e) => {
    if (!quitting && tray && core?.recorder.config().tray) { e.preventDefault(); win?.hide(); }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => (win = null));
}

/** Guarda y cierra la base una sola vez (al cerrar la última ventana, al «Salir» de la bandeja o con SIGTERM en el servidor). */
function closeDb() {
  const d = db;
  db = null;
  try {
    d?.close();
  } catch (e) {
    log('error', `Cierre de BD: ${(e as Error).message}`);
  }
}

app.on('window-all-closed', () => {
  closeDb();
  app.quit();
});
// Con app.quit() (bandeja «Salir», SIGTERM) Electron NO emite «window-all-closed»: se guarda aquí.
app.on('will-quit', closeDb);

process.on('uncaughtException', (e) => log('error', `uncaught: ${e.stack ?? e.message}`));
