// Compila main, preload y renderer con esbuild en ./app (lo que se empaqueta en app.asar).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const out = path.join(root, 'app');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'renderer', 'fonts'), { recursive: true });

const define = {
  __APP_VERSION__: JSON.stringify(pkg.version),
  __BUILD_DATE__: JSON.stringify(process.env.POLY_BUILD_DATE ?? new Date().toISOString()),
  'process.env.NODE_ENV': '"production"',
};

await build({
  entryPoints: [path.join(root, 'src/main/main.ts')],
  outfile: path.join(out, 'main.js'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], define, sourcemap: false, minify: false, legalComments: 'none',
});
await build({
  entryPoints: [path.join(root, 'src/preload/preload.ts')],
  outfile: path.join(out, 'preload.js'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'],
});
await build({
  entryPoints: [path.join(root, 'src/renderer/main.tsx')],
  outfile: path.join(out, 'renderer', 'app.js'),
  bundle: true, platform: 'browser', target: 'chrome130', format: 'iife', jsx: 'automatic', jsxImportSource: 'preact', define, minify: true,
});

// Recursos estáticos
fs.copyFileSync(path.join(root, 'node_modules/sql.js/dist/sql-wasm.wasm'), path.join(out, 'sql-wasm.wasm'));
fs.copyFileSync(path.join(root, 'src/renderer/index.html'), path.join(out, 'renderer', 'index.html'));
fs.cpSync(path.join(root, 'src/renderer/assets'), path.join(out, 'renderer', 'assets'), { recursive: true });

// Fuente Inter (OFL) local: sin peticiones a internet desde la UI.
const fontDir = path.join(root, 'node_modules/@fontsource/inter/files');
let faces = '';
for (const w of [400, 500, 600, 700]) {
  const f = `inter-latin-${w}-normal.woff2`;
  fs.copyFileSync(path.join(fontDir, f), path.join(out, 'renderer', 'fonts', f));
  faces += `@font-face{font-family:'Inter';font-style:normal;font-weight:${w};font-display:swap;src:url('fonts/${f}') format('woff2');}\n`;
}
const latinExt = `inter-latin-ext-400-normal.woff2`;
if (fs.existsSync(path.join(fontDir, latinExt))) fs.copyFileSync(path.join(fontDir, latinExt), path.join(out, 'renderer', 'fonts', latinExt));
fs.writeFileSync(path.join(out, 'renderer', 'styles.css'), faces + fs.readFileSync(path.join(root, 'src/renderer/styles.css'), 'utf8'));

console.log(`POLY ${pkg.version} compilado en ./app`);
