import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Db, MigrationError } from '../src/storage/db';
import { MIGRATIONS } from '../src/storage/migrations';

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
    expect(fs.readdirSync(path.join(dir, 'backups')).length).toBe(1);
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
