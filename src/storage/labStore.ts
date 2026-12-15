/**
 * Almacén del Laboratorio: un archivo comprimido por moneda y día con las filas de aprendizaje (señales en cada
 * momento de cada ventana + resultado). Vive FUERA de la base SQLite (que se reescribe entera al guardar):
 * <datos>/lab/<real|simulado>/<moneda>/<AAAA-MM-DD>.json.gz. Las velas crudas nunca se guardan.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface LabDayRows {
  v: 1;
  asset: string;
  day: string;
  simulated: boolean;
  features: string[];
  has_peers: boolean;
  has_futures: boolean;
  /** Columnas: inicio de ventana (s), segundos al cierre, p del modelo base, resultado (1 = SUBE), movimiento (pb), señales. */
  start: number[];
  left: number[];
  p: number[];
  y: number[];
  move: number[];
  x: (number | null)[][];
}

export class LabStore {
  constructor(private root: string) {}

  private dir(simulated: boolean, asset?: string) {
    const d = path.join(this.root, simulated ? 'simulado' : 'real');
    return asset ? path.join(d, asset) : d;
  }

  write(rows: LabDayRows) {
    const d = this.dir(rows.simulated, rows.asset);
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, `${rows.day}.json.gz`);
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify(rows))));
    fs.renameSync(tmp, f);
  }

  read(simulated: boolean, asset: string, day: string): LabDayRows | null {
    const f = path.join(this.dir(simulated, asset), `${day}.json.gz`);
    if (!fs.existsSync(f)) return null;
    try {
      const r = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')) as LabDayRows;
      return r.v === 1 ? r : null;
    } catch {
      return null; // archivo dañado: se tratará como no procesado
    }
  }

  days(simulated: boolean, asset: string): string[] {
    const d = this.dir(simulated, asset);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f)).map((f) => f.slice(0, 10)).sort();
  }

  bytes(): number {
    let total = 0;
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else total += fs.statSync(p).size;
      }
    };
    walk(this.root);
    return total;
  }

  clear(simulated: boolean) {
    fs.rmSync(this.dir(simulated), { recursive: true, force: true });
  }
}
