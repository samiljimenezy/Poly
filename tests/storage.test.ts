import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { Db, MigrationError } from '../src/storage/db';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../src/storage/migrations';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poly-db-'));

describe('almacenamiento SQLite y migraciones', () => {
  it('crea esquema desde cero', async () => {
    const db = await Db.open({ filePath: null });
    expect(db.schemaVersion()).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    db.run('INSERT INTO watchlist(market_id, question, added_at_utc) VALUES (?,?,?)', ['1', 'q', 'now']);
    expect(db.all('SELECT * FROM watchlist')).toHaveLength(1);
  });

  it('restricciones: estado de operación inválido se rechaza', async () => {
    const db = await Db.open({ filePath: null });
    expect(() => db.run("INSERT INTO resolutions(market_id, kind, source, recorded_at_utc) VALUES ('1','token','manual','x')")).toThrow();
  });

  it('actualización: conserva datos, crea copia de seguridad y aplica migración nueva', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    const v1 = await Db.open({ filePath: file, migrations: MIGRATIONS.slice(0, 1) });
    v1.run('INSERT INTO watchlist(market_id, question, added_at_utc) VALUES (?,?,?)', ['42', 'Pregunta de prueba', '2026-12-13T00:00:00Z']);
    v1.run('INSERT INTO notes(id, market_id, body, created_at_utc, updated_at_utc) VALUES (?,?,?,?,?)', ['n1', '42', 'nota privada', 'a', 'a']);
    v1.close();

    const next = [...MIGRATIONS.slice(0, 1), { version: 99, name: 'prueba_columna', sql: 'ALTER TABLE watchlist ADD COLUMN extra INTEGER NOT NULL DEFAULT 7;' }];
    const v2 = await Db.open({ filePath: file, migrations: next });
    expect(v2.schemaVersion()).toBe(99);
    expect(v2.lastBackupPath).toBeTruthy();
    expect(fs.existsSync(v2.lastBackupPath!)).toBe(true);
    const row = v2.get<{ market_id: string; extra: number }>('SELECT market_id, extra FROM watchlist');
    expect(row).toEqual({ market_id: '42', extra: 7 });
    expect(v2.all('SELECT * FROM notes')).toHaveLength(1);
    v2.close();
  });

  it('migración fallida: no modifica el archivo y conserva copia', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    const v1 = await Db.open({ filePath: file, migrations: MIGRATIONS.slice(0, 1) });
    v1.run('INSERT INTO watchlist(market_id, question, added_at_utc) VALUES (?,?,?)', ['1', 'q', 'x']);
    v1.close();
    const before = fs.readFileSync(file);
    const bad = [...MIGRATIONS.slice(0, 1), { version: 50, name: 'rota', sql: 'ALTER TABLE no_existe ADD COLUMN x INT;' }];
    await expect(Db.open({ filePath: file, migrations: bad })).rejects.toBeInstanceOf(MigrationError);
    expect(Buffer.compare(before, fs.readFileSync(file))).toBe(0);
    expect(fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.startsWith('poly-antes-de-migrar')).length).toBe(1);
  });

  it('se niega a abrir un esquema más nuevo que el soportado', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    const future = [...MIGRATIONS, { version: 1000, name: 'futuro', sql: 'CREATE TABLE z(a);' }];
    (await Db.open({ filePath: file, migrations: future })).close();
    await expect(Db.open({ filePath: file, migrations: MIGRATIONS })).rejects.toThrow(/más nuevo/);
  });
});

describe('actualización real 0.1.0 → 0.1.1', () => {
  it('abre la base creada por la app 0.1.0, migra al esquema actual y conserva todos los registros', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'db-app-0.1.0.sqlite'), file);
    const tables = ['watchlist', 'notes', 'analyses', 'paper_trades', 'rules_snapshots', 'market_snapshots', 'datasets', 'backtest_runs', 'settings', 'resolutions'];
    const v1 = await Db.open({ filePath: file, migrations: MIGRATIONS.filter((m) => m.version === 1) });
    expect(v1.schemaVersion()).toBe(1);
    const before = Object.fromEntries(tables.map((t) => [t, Number(v1.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n)]));
    expect(before.watchlist).toBeGreaterThan(0);
    expect(before.analyses).toBeGreaterThan(0);
    v1.raw.close();

    const v2 = await Db.open({ filePath: file, migrations: MIGRATIONS, appVersion: '0.1.1' });
    expect(v2.schemaVersion()).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    expect(v2.migratedFrom).toBe(1);
    expect(fs.existsSync(v2.lastBackupPath!)).toBe(true);
    const after = Object.fromEntries(tables.map((t) => [t, Number(v2.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n)]));
    expect(after).toEqual(before);
    expect(v2.get<{ pinned: number }>('SELECT pinned FROM watchlist')!.pinned).toBe(0);
    v2.close();
    // Reabrir no vuelve a migrar ni crea otra copia
    const again = await Db.open({ filePath: file, migrations: MIGRATIONS });
    expect(again.lastBackupPath).toBeUndefined();
    expect(again.schemaVersion()).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
  });
});

describe('actualización real 0.7.0 (esquema v5) → 0.8.0 (v6)', () => {
  it('migra con copia previa, conserva cuenta, posiciones, predicciones y medición, y el piloto nuevo arranca apagado', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'db-app-0.7.0.sqlite'), file);
    const tables = ['paper_accounts', 'paper_ledger', 'paper_positions', 'updown_predictions', 'measure_runs', 'settings'];
    const v5 = await Db.open({ filePath: file, migrations: MIGRATIONS.filter((m) => m.version <= 5) });
    expect(v5.schemaVersion()).toBe(5);
    const before = Object.fromEntries(tables.map((t) => [t, Number(v5.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n)]));
    const balance = v5.get<{ balance: string }>('SELECT balance FROM paper_accounts')!.balance;
    expect(before.paper_positions).toBe(2);
    v5.raw.close();

    const db = await Db.open({ filePath: file, migrations: MIGRATIONS, appVersion: '0.8.0' });
    expect(db.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(db.migratedFrom).toBe(5);
    expect(path.basename(db.lastBackupPath!)).toMatch(new RegExp(`antes-de-migrar-v5-a-v${LATEST_SCHEMA_VERSION}`));
    const after = Object.fromEntries(tables.map((t) => [t, Number(db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n)]));
    expect(after).toEqual(before);
    expect(db.get<{ balance: string }>('SELECT balance FROM paper_accounts')!.balance).toBe(balance);
    expect(Number(db.get<{ n: number }>('SELECT COUNT(*) n FROM pilot_decisions')!.n)).toBe(0);

    // El núcleo 0.8.0 sobre esa base: el piloto antiguo (que estaba encendido) queda apagado, el nuevo empieza apagado,
    // y la cuenta muestra la fila antigua «coste devuelto por supuesto» como tal.
    const { FixtureProvider } = await import('../src/connectors/fixtures');
    const { createCore } = await import('../src/services/core');
    const T0 = 1797163200;
    const core = createCore({ db, provider: new FixtureProvider(() => T0 + 250), appVersion: '0.8.0', now: () => new Date((T0 + 250) * 1000) });
    expect(core.forward.config().auto_trade).toBe(false);
    expect(core.pilot.config().enabled).toBe(false);
    const v = await core.paper.view();
    expect(v.legacy_assumed).toBe(1);
    expect(v.open_positions).toBe(1);
    expect(v.available).toBe(new Decimal(balance).toFixed(2));
    db.close();
  });
});

describe('actualización real 0.10.0 (esquema v7) → última', () => {
  it('migra con copia previa, conserva cuenta, piloto e historial, y el piloto pasa a «sólo con ventaja» con aviso', async () => {
    const dir = tmp();
    const file = path.join(dir, 'poly.sqlite');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'db-app-0.10.0.sqlite'), file);
    const db = await Db.open({ filePath: file, migrations: MIGRATIONS, appVersion: 'test' });
    expect(db.migratedFrom).toBe(7);
    expect(db.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(path.basename(db.lastBackupPath!)).toMatch(new RegExp(`antes-de-migrar-v7-a-v${LATEST_SCHEMA_VERSION}`));
    for (const t of ['lab_runs', 'models', 'signal_pending', 'tournament_trades', 'arb_events']) expect(Number(db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n)).toBe(0);
    const dec = db.all<{ status: string }>('SELECT status FROM pilot_decisions');
    expect(dec).toHaveLength(1);
    const { FixtureProvider } = await import('../src/connectors/fixtures');
    const { createCore } = await import('../src/services/core');
    const core = createCore({ db, provider: new FixtureProvider(), appVersion: 'test', labDir: dir });
    const c = core.pilot.config();
    expect(c.enabled).toBe(true);
    expect(c.percent).toBe(11);
    expect(c.strategy).toBe('ventaja');
    expect(core.pilot.notice()).toMatch(/0\.11\.0/);
    expect(core.pilot.history({ limit: 10 })).toHaveLength(1);
    const v = await core.paper.view();
    expect(Number(v.contributed)).toBe(10);
    // Exportar todo incluye las tablas nuevas y se puede volver a importar.
    const bundle = core.data.exportAll();
    expect(Object.keys(bundle.tables)).toEqual(expect.arrayContaining(['tournament_trades', 'lab_runs', 'models']));
    core.data.importAll(bundle);
    expect(core.pilot.history({ limit: 10 })).toHaveLength(1);
  });
});
