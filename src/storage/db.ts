/**
 * Base de datos local (SQLite compilado a WebAssembly con sql.js: sin módulos nativos que compilar).
 * - Archivo en el directorio de datos del usuario (fuera de la instalación).
 * - Guardado atómico: escribe *.tmp y renombra.
 * - Antes de aplicar migraciones pendientes sobre una base existente crea una copia de seguridad.
 * - Si una migración falla: ROLLBACK, no se guarda nada y se lanza MigrationError (la app no arranca con esquema a medias).
 */
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { MIGRATIONS, type Migration } from './migrations';

export class MigrationError extends Error {
  constructor(message: string, public backupPath?: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export type Row = Record<string, SqlValue>;

export interface OpenOptions {
  filePath: string | null; // null = sólo memoria (pruebas)
  backupDir?: string;
  wasmBinary?: Uint8Array;
  migrations?: Migration[];
  appVersion?: string;
}

export class Db {
  private saveTimer: NodeJS.Timeout | null = null;
  public lastBackupPath?: string;
  public migratedFrom = 0;
  public migratedTo = 0;

  private constructor(public raw: Database, private filePath: string | null) {}

  static async open(o: OpenOptions): Promise<Db> {
    const SQL = await initSqlJs(o.wasmBinary ? { wasmBinary: o.wasmBinary as unknown as ArrayBuffer } : undefined);
    const exists = o.filePath !== null && fs.existsSync(o.filePath);
    const raw = exists ? new SQL.Database(fs.readFileSync(o.filePath!)) : new SQL.Database();
    const db = new Db(raw, o.filePath);
    raw.run('PRAGMA foreign_keys = ON;');
    db.migrate(o.migrations ?? MIGRATIONS, exists, o.backupDir, o.appVersion);
    return db;
  }

  schemaVersion(): number {
    const t = this.raw.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'");
    if (!t.length) return 0;
    const r = this.raw.exec('SELECT MAX(version) AS v FROM schema_migrations');
    return Number(r[0]?.values[0]?.[0] ?? 0);
  }

  private migrate(migrations: Migration[], existed: boolean, backupDir: string | undefined, appVersion?: string) {
    this.raw.run('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at_utc TEXT NOT NULL, app_version TEXT)');
    const current = this.schemaVersion();
    const latest = migrations[migrations.length - 1]?.version ?? 0;
    this.migratedFrom = current;
    this.migratedTo = current;
    if (current > latest) {
      throw new MigrationError(`La base de datos tiene esquema v${current}, más nuevo que el que soporta esta versión de POLY (v${latest}). Instala la versión más reciente; no se ha modificado nada.`);
    }
    const pending = migrations.filter((m) => m.version > current);
    if (pending.length === 0) return;
    if (existed && this.filePath && current > 0) {
      const dir = backupDir ?? path.join(path.dirname(this.filePath), 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const bp = path.join(dir, `poly-antes-de-migrar-v${current}-a-v${latest}-${stamp}.sqlite`);
      fs.copyFileSync(this.filePath, bp);
      this.lastBackupPath = bp;
    }
    for (const m of pending) {
      try {
        this.raw.run('BEGIN');
        this.raw.exec(m.sql);
        this.raw.run('INSERT INTO schema_migrations(version, name, applied_at_utc, app_version) VALUES (?,?,?,?)', [m.version, m.name, new Date().toISOString(), appVersion ?? null]);
        this.raw.run('COMMIT');
        this.migratedTo = m.version;
      } catch (e) {
        try { this.raw.run('ROLLBACK'); } catch { /* sin transacción activa */ }
        throw new MigrationError(`Falló la migración v${m.version} (${m.name}): ${(e as Error).message}. El archivo original no se ha modificado.`, this.lastBackupPath);
      }
    }
    this.saveNow();
  }

  all<T = Row>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.raw.prepare(sql);
    try {
      stmt.bind(params);
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      return out;
    } finally {
      stmt.free();
    }
  }

  get<T = Row>(sql: string, params: SqlValue[] = []): T | undefined {
    return this.all<T>(sql, params)[0];
  }

  run(sql: string, params: SqlValue[] = []): void {
    this.raw.run(sql, params);
    this.scheduleSave();
  }

  tx<T>(fn: () => T): T {
    this.raw.run('BEGIN');
    try {
      const r = fn();
      this.raw.run('COMMIT');
      this.scheduleSave();
      return r;
    } catch (e) {
      this.raw.run('ROLLBACK');
      throw e;
    }
  }

  scheduleSave() {
    if (!this.filePath) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 250);
  }

  saveNow() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.filePath) return;
    const data = this.raw.export();
    // export() reinicia pragmas en sql.js; restaurar claves foráneas.
    this.raw.run('PRAGMA foreign_keys = ON;');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.filePath);
  }

  /** Copia de seguridad manual (Ajustes). */
  backupTo(dir: string, label = 'manual'): string {
    this.saveNow();
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const p = path.join(dir, `poly-${label}-${stamp}.sqlite`);
    if (this.filePath && fs.existsSync(this.filePath)) fs.copyFileSync(this.filePath, p);
    else fs.writeFileSync(p, this.raw.export());
    return p;
  }

  close() {
    this.saveNow();
    this.raw.close();
  }
}
