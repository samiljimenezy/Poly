// Calcula SHA-256 de los artefactos de dist/ (Setup y POLY.exe desempaquetado) para docs/ESTADO.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('dist');
const files = fs.readdirSync(dist).filter((f) => /^POLY-Setup-.*\.exe$/.test(f)).map((f) => path.join(dist, f));
const unpacked = path.join(dist, 'win-unpacked', 'POLY.exe');
if (fs.existsSync(unpacked)) files.push(unpacked);
for (const f of files) {
  const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  console.log(`${h}  ${path.relative(process.cwd(), f)}  (${(fs.statSync(f).size / 1e6).toFixed(1)} MB)`);
}
