import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Cache, CACHE_MAX_PERSIST_BYTES } from '../src/services/context';
import { FixtureProvider } from '../src/connectors/fixtures';
import { createCore } from '../src/services/core';
import { Db, hasSqliteHeader } from '../src/storage/db';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../src/storage/migrations';
import { checkDbFile, findRecoveryCandidates, restoreFrom } from '../src/storage/recovery';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poly-rec-'));
const touch = (p: string, secondsAgo: number) => { const t = new Date(Date.now() - secondsAgo * 1000); fs.utimesSync(p, t, t); };

async function realDb(file: string, balance: string) {
  const db = await Db.open({ filePath: file, backupDir: path.join(path.dirname(file), 'otro') });
  db.run('INSERT INTO settings(key, value) VALUES (?,?)', ['marca', balance]);
  db.close();
}

describe('base dañada: detección y recuperación (0.8.1)', () => {
  it('un archivo del tamaño correcto pero lleno de ceros se detecta como dañado (el caso real del 2026-12-14)', async () => {
    const d = tmp();
    const f = path.join(d, 'poly.sqlite');
    fs.writeFileSync(f, Buffer.alloc(64 * 1024));
    expect(hasSqliteHeader(f)).toBe(false);
    const c = await checkDbFile(f);
    expect(c.ok).toBe(false);
    expect(c.problem).toMatch(/lleno de ceros/);
    await expect(Db.open({ filePath: f })).rejects.toThrow(/not a database/);
    fs.writeFileSync(f, '');
    expect((await checkDbFile(f)).problem).toMatch(/vacío/);
    fs.writeFileSync(f, 'hola, no soy SQLite, pero tengo más de dieciséis bytes');
    expect((await checkDbFile(f)).problem).toMatch(/no es una base de datos SQLite/);
  });

  it('elige la copia válida más reciente, salta las dañadas y las de esquema más nuevo, y restaura sin borrar el dañado', async () => {
    const d = tmp();
    const b = path.join(d, 'backups');
    fs.mkdirSync(b);
    await realDb(path.join(b, 'poly-antes-de-migrar-v4-a-v5-vieja.sqlite'), 'vieja');
    touch(path.join(b, 'poly-antes-de-migrar-v4-a-v5-vieja.sqlite'), 7200);
    await realDb(path.join(b, 'poly-auto-buena.sqlite'), 'buena');
    touch(path.join(b, 'poly-auto-buena.sqlite'), 600);
    fs.writeFileSync(path.join(b, 'poly-auto-ceros.sqlite'), Buffer.alloc(8192)); // más nueva pero dañada
    const fut = await Db.open({ filePath: path.join(b, 'poly-futura.sqlite'), backupDir: path.join(d, 'x'), migrations: [...MIGRATIONS, { version: 999, name: 'f', sql: 'CREATE TABLE f(a);' }] });
    fut.close(); // esquema más nuevo: no sirve para esta versión
    const cands = await findRecoveryCandidates(b, LATEST_SCHEMA_VERSION);
    expect(cands.map((c) => c.file_name)).toEqual(['poly-auto-buena.sqlite', 'poly-antes-de-migrar-v4-a-v5-vieja.sqlite']);
    expect(cands[0]!.schema_version).toBe(LATEST_SCHEMA_VERSION);

    const dbPath = path.join(d, 'poly.sqlite');
    const zeros = Buffer.alloc(32 * 1024);
    fs.writeFileSync(dbPath, zeros);
    const aside = restoreFrom(cands[0]!.path, dbPath)!;
    expect(path.basename(aside)).toMatch(/^poly-danada-.*\.sqlite$/);
    expect(Buffer.compare(fs.readFileSync(aside), zeros)).toBe(0); // el dañado se conserva tal cual
    const db = await Db.open({ filePath: dbPath });
    expect(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'marca'")!.value).toBe('buena');
    db.close();
  });

  it('guardar deja siempre un archivo SQLite válido (sin .tmp), agrupa guardados y hace una copia automática horaria', async () => {
    const d = tmp();
    const f = path.join(d, 'poly.sqlite');
    const db = await Db.open({ filePath: f });
    for (let i = 0; i < 50; i++) db.run('INSERT INTO settings(key, value) VALUES (?,?)', [`k${i}`, 'v']);
    db.saveNow();
    expect(hasSqliteHeader(f)).toBe(true);
    expect(fs.existsSync(`${f}.tmp`)).toBe(false);
    expect((await checkDbFile(f)).ok).toBe(true);
    const autos = fs.readdirSync(path.join(d, 'backups')).filter((x) => x.startsWith('poly-auto-'));
    expect(autos).toHaveLength(1);
    expect((await checkDbFile(path.join(d, 'backups', autos[0]!))).ok).toBe(true);
    db.saveNow(); // en la misma hora no se repite la copia
    expect(fs.readdirSync(path.join(d, 'backups')).filter((x) => x.startsWith('poly-auto-'))).toHaveLength(1);
    db.close();
  });

  it('la caché no guarda respuestas grandes en la base y la limpieza al arrancar la compacta', async () => {
    const d = tmp();
    const f = path.join(d, 'poly.sqlite');
    const clk = { t: 1797163200 };
    let db = await Db.open({ filePath: f });
    const big = 'x'.repeat(CACHE_MAX_PERSIST_BYTES + 10);
    // Como en 0.8.0: respuestas enormes ya guardadas (inserción directa)
    for (let i = 0; i < 12; i++) db.run('INSERT INTO http_cache(key, body, source, fetched_at_utc, expires_at_utc) VALUES (?,?,?,?,?)', [`fixture-simulado|k${i}`, JSON.stringify(big), 'fixture-simulado', '2026-12-14T00:00:00Z', '2026-12-14T00:01:00Z']);
    db.close();
    const before = fs.statSync(f).size;
    expect(before).toBeGreaterThan(3 * 1024 * 1024);
    db = await Db.open({ filePath: f });
    const core = createCore({ db, provider: new FixtureProvider(() => clk.t), appVersion: 't', now: () => new Date(clk.t * 1000) });
    expect(Number(db.get<{ n: number }>('SELECT COUNT(*) n FROM http_cache')!.n)).toBe(0);
    expect(fs.statSync(f).size).toBeLessThan(before / 5);
    // Nuevas respuestas grandes: sólo en memoria, pero siguen sirviendo
    const c = new Cache(core.ctx);
    c.set('grande', big, 60);
    c.set('pequeña', { a: 1 }, 60);
    expect(c.get('grande')!.body).toBe(big);
    expect(db.get("SELECT 1 FROM http_cache WHERE key LIKE '%|grande'")).toBeUndefined();
    expect(db.get("SELECT 1 FROM http_cache WHERE key LIKE '%|pequeña'")).toBeDefined();
    db.close();
  });
});
