/**
 * Recuperación de una base dañada (p. ej. archivo lleno de ceros tras un apagado mientras se guardaba).
 * - Detecta: archivo vacío, sin cabecera SQLite o que SQLite no puede leer / no pasa `quick_check`.
 * - Busca copias válidas en backups/ (migraciones, automáticas, manuales) de más nueva a más vieja.
 * - Nunca borra: el archivo dañado se renombra a `poly-danada-<fecha>.sqlite` en la misma carpeta.
 * Sin Electron: la decisión (diálogo) la toma el proceso principal.
 */
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { hasSqliteHeader, writeFileDurable } from './db';

export interface DbCheck {
  ok: boolean;
  /** Motivo en lenguaje sencillo si no es válida. */
  problem?: string;
  schema_version?: number;
  size_bytes: number;
}

export interface RecoveryCandidate extends DbCheck {
  path: string;
  file_name: string;
  modified_utc: string;
}

/** Comprueba un archivo de base de POLY sin modificarlo. */
export async function checkDbFile(file: string, wasmBinary?: Uint8Array): Promise<DbCheck> {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    return { ok: false, problem: 'no existe', size_bytes: 0 };
  }
  if (size === 0) return { ok: false, problem: 'el archivo está vacío (0 bytes)', size_bytes: 0 };
  if (!hasSqliteHeader(file)) {
    const head = Buffer.alloc(Math.min(size, 4096));
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    const zeros = head.every((b) => b === 0);
    return { ok: false, problem: zeros ? 'el archivo está lleno de ceros (se perdió al guardar, probablemente por un apagado o reinicio)' : 'el archivo no es una base de datos SQLite', size_bytes: size };
  }
  try {
    const SQL = await initSqlJs(wasmBinary ? { wasmBinary: wasmBinary as unknown as ArrayBuffer } : undefined);
    const db = new SQL.Database(fs.readFileSync(file));
    try {
      const qc = String(db.exec('PRAGMA quick_check')[0]?.values[0]?.[0] ?? '');
      if (qc !== 'ok') return { ok: false, problem: `SQLite detecta daños (${qc.slice(0, 120)})`, size_bytes: size };
      const t = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'");
      const v = t.length ? Number(db.exec('SELECT MAX(version) FROM schema_migrations')[0]?.values[0]?.[0] ?? 0) : 0;
      if (!v) return { ok: false, problem: 'no es una base de datos de POLY', size_bytes: size };
      return { ok: true, schema_version: v, size_bytes: size };
    } finally {
      db.close();
    }
  } catch (e) {
    return { ok: false, problem: `SQLite no puede leerlo (${(e as Error).message})`, size_bytes: size };
  }
}

/** Copias válidas (más nueva primero) que no superan el esquema soportado por esta versión. */
export async function findRecoveryCandidates(backupDir: string, maxSchema: number, wasmBinary?: Uint8Array): Promise<RecoveryCandidate[]> {
  let names: string[] = [];
  try {
    names = fs.readdirSync(backupDir).filter((f) => f.toLowerCase().endsWith('.sqlite'));
  } catch {
    return [];
  }
  const files = names
    .map((f) => ({ f, p: path.join(backupDir, f), m: fs.statSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  const out: RecoveryCandidate[] = [];
  for (const { f, p, m } of files) {
    const c = await checkDbFile(p, wasmBinary);
    if (c.ok && (c.schema_version ?? 0) <= maxSchema) out.push({ ...c, path: p, file_name: f, modified_utc: new Date(m).toISOString() });
  }
  return out;
}

/** Aparta el archivo dañado (renombrándolo) y devuelve su nueva ruta. */
export function setAsideDamaged(dbPath: string): string | null {
  if (!fs.existsSync(dbPath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(path.dirname(dbPath), `poly-danada-${stamp}.sqlite`);
  fs.renameSync(dbPath, dest);
  return dest;
}

/** Restaura una copia como base actual (el dañado se aparta antes). Devuelve la ruta del dañado apartado. */
export function restoreFrom(candidatePath: string, dbPath: string): string | null {
  const aside = setAsideDamaged(dbPath);
  writeFileDurable(dbPath, fs.readFileSync(candidatePath));
  return aside;
}
