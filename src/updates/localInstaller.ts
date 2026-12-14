/**
 * Actualización manual desde un archivo local (sin internet).
 * El usuario elige o POLY encuentra un `POLY-Setup-<versión>.exe`; aquí se comprueba que sea un
 * instalador de POLY (recursos de versión del PE), se compara la versión con la instalada,
 * se calcula el SHA-256 y, si hay un `SHA256SUMS.txt` al lado, se compara.
 * No ejecuta nada: el lanzamiento lo hace el proceso principal tras la confirmación del usuario.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { InstallerCandidate, InstallerInfo } from '../shared/contracts';
import { compareSemver } from './updates';

export const SETUP_NAME_RE = /^POLY-Setup-(\d+\.\d+\.\d+)\.exe$/i;
const MAX_RSRC = 32 * 1024 * 1024;

export interface PeVersionInfo { ProductName?: string; ProductVersion?: string; FileVersion?: string; CompanyName?: string; FileDescription?: string }

function readAt(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return b.subarray(0, n);
}

/** Lee las cadenas de versión de la sección .rsrc de un ejecutable PE. Devuelve null si no es un PE válido. */
export function readPeVersionInfo(file: string): PeVersionInfo | null {
  const fd = fs.openSync(file, 'r');
  try {
    const head = readAt(fd, 0, 64);
    if (head.length < 64 || head.toString('latin1', 0, 2) !== 'MZ') return null;
    const peOff = head.readUInt32LE(0x3c);
    const hdr = readAt(fd, peOff, 24);
    if (hdr.length < 24 || hdr.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const nSect = hdr.readUInt16LE(6);
    const optSize = hdr.readUInt16LE(20);
    if (nSect === 0 || nSect > 96) return null;
    const table = readAt(fd, peOff + 24 + optSize, nSect * 40);
    let rsrc: Buffer | null = null;
    for (let i = 0; i < nSect; i++) {
      const s = table.subarray(i * 40, i * 40 + 40);
      if (s.length < 40) break;
      const name = s.toString('latin1', 0, 8).replace(/\0+$/, '');
      if (name === '.rsrc') {
        const size = Math.min(s.readUInt32LE(16), MAX_RSRC);
        rsrc = readAt(fd, s.readUInt32LE(20), size);
        break;
      }
    }
    if (!rsrc) return {};
    const out: PeVersionInfo = {};
    for (const key of ['ProductName', 'ProductVersion', 'FileVersion', 'CompanyName', 'FileDescription'] as const) {
      const v = findVersionString(rsrc, key);
      if (v !== undefined) out[key] = v;
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** Busca una estructura String (wLength, wValueLength, wType=1, szKey, relleno, Value) con la clave dada. */
function findVersionString(buf: Buffer, key: string): string | undefined {
  const k = Buffer.from(`${key}\0`, 'utf16le');
  let from = 0;
  for (;;) {
    const i = buf.indexOf(k, from);
    if (i < 0) return undefined;
    from = i + 2;
    const start = i - 6;
    if (start < 0) continue;
    const wLength = buf.readUInt16LE(start);
    const wValueLength = buf.readUInt16LE(start + 2);
    const wType = buf.readUInt16LE(start + 4);
    if (wType !== 1 || wLength < 6 + k.length || wValueLength > 512) continue;
    let pos = i + k.length;
    if ((pos - start) % 4) pos += 2;
    const raw = buf.subarray(pos, Math.min(pos + wValueLength * 2, start + wLength));
    return raw.toString('utf16le').replace(/\0+$/, '').trim();
  }
}

export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file, { highWaterMark: 1 << 20 }).on('data', (d) => h.update(d)).on('end', resolve).on('error', reject);
  });
  return h.digest('hex');
}

/** Lee `SHA256SUMS.txt` (formato `hash  nombre`) en la carpeta del instalador. */
export function expectedHashFromSums(file: string): { sums_file: string; hash: string } | null {
  const sums = path.join(path.dirname(file), 'SHA256SUMS.txt');
  if (!fs.existsSync(sums)) return null;
  const base = path.basename(file).toLowerCase();
  for (const line of fs.readFileSync(sums, 'utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m && m[1] && m[2] && path.basename(m[2].trim()).toLowerCase() === base) return { sums_file: sums, hash: m[1].toLowerCase() };
  }
  return null;
}

function versionOf(vi: PeVersionInfo | null, fileName: string): string | null {
  const v = vi?.ProductVersion ?? vi?.FileVersion;
  const m = v?.match(/^(\d+\.\d+\.\d+)/);
  if (m?.[1]) return m[1];
  return fileName.match(SETUP_NAME_RE)?.[1] ?? null;
}

function cmp(version: string | null, current: string): InstallerInfo['comparison'] {
  if (!version) return 'desconocida';
  const c = compareSemver(version, current);
  return c > 0 ? 'nueva' : c === 0 ? 'igual' : 'anterior';
}

/** Vista rápida (sin hash) para listas de resultados. */
export function quickLook(file: string, current: string): InstallerCandidate {
  const st = fs.statSync(file);
  let vi: PeVersionInfo | null = null;
  try { vi = readPeVersionInfo(file); } catch { vi = null; }
  const version = versionOf(vi, path.basename(file));
  return {
    path: file,
    file_name: path.basename(file),
    folder: path.dirname(file),
    size_bytes: st.size,
    modified_utc: st.mtime.toISOString(),
    version,
    is_poly: vi?.ProductName === 'POLY',
    comparison: cmp(version, current),
  };
}

/** Inspección completa: recursos PE, versión, SHA-256 y comprobación con SHA256SUMS.txt. */
export async function inspectInstaller(file: string, current: string): Promise<InstallerInfo> {
  const problems: string[] = [];
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('No es un archivo.');
  const fileName = path.basename(file);
  let vi: PeVersionInfo | null = null;
  try { vi = readPeVersionInfo(file); } catch { vi = null; }
  if (!vi) problems.push('No es un ejecutable de Windows válido.');
  else if (vi.ProductName !== 'POLY') problems.push(`No es un instalador de POLY (producto: ${vi.ProductName ?? 'desconocido'}).`);
  if (!SETUP_NAME_RE.test(fileName)) problems.push('El nombre no tiene la forma POLY-Setup-<versión>.exe.');
  if (st.size < 20 * 1024 * 1024) problems.push('Tamaño demasiado pequeño para un instalador completo de POLY.');
  const version = versionOf(vi, fileName);
  const nameVersion = fileName.match(SETUP_NAME_RE)?.[1];
  if (version && nameVersion && version !== nameVersion) problems.push(`La versión del nombre (${nameVersion}) no coincide con la del archivo (${version}).`);
  const comparison = cmp(version, current);
  if (comparison === 'anterior') problems.push(`Es una versión anterior (${version}) a la instalada (${current}). No se permite volver atrás: la base de datos ya está en un esquema más nuevo.`);
  if (comparison === 'desconocida') problems.push('No se pudo leer la versión del instalador.');
  const sha256 = await sha256File(file);
  const exp = expectedHashFromSums(file);
  const sums_match = exp ? exp.hash === sha256 : null;
  if (sums_match === false) problems.push('El SHA-256 NO coincide con el de SHA256SUMS.txt: el archivo está dañado o fue modificado.');
  return {
    path: file,
    file_name: fileName,
    folder: path.dirname(file),
    size_bytes: st.size,
    modified_utc: st.mtime.toISOString(),
    product_name: vi?.ProductName ?? null,
    product_version: vi?.ProductVersion ?? null,
    file_version: vi?.FileVersion ?? null,
    version,
    current_version: current,
    is_poly: vi?.ProductName === 'POLY',
    comparison,
    sha256,
    sums_file: exp?.sums_file ?? null,
    sums_expected: exp?.hash ?? null,
    sums_match,
    signed: false,
    problems,
    can_install: problems.length === 0 && (comparison === 'nueva' || comparison === 'igual'),
  };
}

/** Busca `POLY-Setup-*.exe` en las carpetas dadas (profundidad limitada, sin carpetas ocultas ni node_modules). */
export function scanInstallers(roots: string[], current: string, maxDepth = 3, maxDirs = 4000): InstallerCandidate[] {
  const found = new Map<string, InstallerCandidate>();
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (visited++ > maxDirs) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile() && SETUP_NAME_RE.test(e.name)) {
        try { found.set(p.toLowerCase(), quickLook(p, current)); } catch { /* ilegible */ }
      } else if (e.isDirectory() && depth < maxDepth && !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'node_modules' && e.name !== 'win-unpacked') {
        walk(p, depth + 1);
      }
    }
  };
  for (const r of roots) if (r && fs.existsSync(r)) walk(r, 0);
  return [...found.values()].sort((a, b) => compareSemver(b.version ?? '0.0.0', a.version ?? '0.0.0') || b.modified_utc.localeCompare(a.modified_utc));
}
