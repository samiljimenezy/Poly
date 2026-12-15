/**
 * Base de datos local (SQLite compilado a WebAssembly con sql.js: sin módulos nativos que compilar).
 * - Archivo en el directorio de datos del usuario (fuera de la instalación).
 * - Guardado atómico y DURADERO: escribe *.tmp, fuerza su escritura a disco (fsync) y sólo entonces renombra.
 *   Sin fsync, un apagado justo después de guardar podía dejar el archivo con su tamaño pero lleno de ceros (0.1.0–0.8.0).
 * - Guardados agrupados (como mucho uno cada SAVE_THROTTLE_MS) y copia automática horaria en backups/ (se conservan 24).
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

export const SQLITE_HEADER = 'SQLite format 3\0';
const SAVE_THROTTLE_MS = 2000;
const AUTO_BACKUP_EVERY_MS = 60 * 60 * 1000;
const AUTO_BACKUP_KEEP = 24;

/** ¿El archivo empieza con la cabecera de SQLite? (un archivo de ceros o truncado no la tiene). */
export function hasSqliteHeader(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const b = Buffer.alloc(16);
      return fs.readSync(fd, b, 0, 16, 0) === 16 && b.toString('latin1') === SQLITE_HEADER;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Escribe un archivo y fuerza los datos a disco antes de devolver. */
export function writeFileDurable(file: string, data: Uint8Array) {
  const fd = fs.openSync(file, 'w');
  try {
    let off = 0;
    while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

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

  private lastAutoBackup = 0;
  public autoBackupDir?: string;

  private constructor(public raw: Database, private filePath: string | null) {}

  static async open(o: OpenOptions): Promise<Db> {
    const SQL = await initSqlJs(o.wasmBinary ? { wasmBinary: o.wasmBinary as unknown as ArrayBuffer } : undefined);
    const exists = o.filePath !== null && fs.existsSync(o.filePath);
    const raw = exists ? new SQL.Database(fs.readFileSync(o.filePath!)) : new SQL.Database();
    const db = new Db(raw, o.filePath);
    db.autoBackupDir = o.backupDir ?? (o.filePath ? path.join(path.dirname(o.filePath), 'backups') : undefined);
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
    this.saveNow(true); // la migración ya hizo su copia previa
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

  /** Agrupa los cambios: guarda como mucho una vez cada SAVE_THROTTLE_MS (los críticos llaman a saveNow). */
  scheduleSave() {
    if (!this.filePath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.saveNow(), SAVE_THROTTLE_MS);
  }

  saveNow(skipAutoBackup = false) {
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
    writeFileDurable(tmp, data);
    fs.renameSync(tmp, this.filePath);
    if (!skipAutoBackup) this.maybeAutoBackup();
  }

  /** Copia horaria del archivo ya guardado (backups/poly-auto-AAAA-MM-DDTHH.sqlite); se conservan las 24 últimas. */
  private maybeAutoBackup() {
    if (!this.filePath || !this.autoBackupDir) return;
    const now = Date.now();
    if (now - this.lastAutoBackup < AUTO_BACKUP_EVERY_MS) return;
    this.lastAutoBackup = now;
    try {
      fs.mkdirSync(this.autoBackupDir, { recursive: true });
      const name = `poly-auto-${new Date(now).toISOString().slice(0, 13)}.sqlite`;
      const dest = path.join(this.autoBackupDir, name);
      writeFileDurable(dest, fs.readFileSync(this.filePath));
      const autos = fs.readdirSync(this.autoBackupDir).filter((f) => /^poly-auto-.*\.sqlite$/.test(f)).sort();
      for (const f of autos.slice(0, Math.max(0, autos.length - AUTO_BACKUP_KEEP))) fs.unlinkSync(path.join(this.autoBackupDir, f));
    } catch {
      /* una copia fallida no debe impedir seguir trabajando */
    }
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
