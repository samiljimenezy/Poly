// electron-builder afterPack: escribe icono e información de versión en POLY.exe con `resedit`
// (JavaScript puro). Evita depender de wine/rcedit al compilar desde Linux o macOS.
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const root = context.packager.projectDir;
  const version = context.packager.appInfo.version;
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const pe = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);

  // Icono: sustituye el grupo de iconos existente (el de Electron) por el de POLY.
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'build', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0] ?? { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, iconFile.icons.map((i) => i.data));

  // Versión: misma que package.json (la que muestran el instalador y Ajustes).
  const [ma, mi, pa] = version.split('.').map((x) => parseInt(x, 10) || 0);
  const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = vis[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  const langs = vi.getAllLanguagesForStringValues();
  const lang = langs[0] ?? { lang: 1033, codepage: 1200 };
  vi.setFileVersion(ma, mi, pa, 0, lang.lang);
  vi.setProductVersion(ma, mi, pa, 0, lang.lang);
  vi.setStringValues(lang, {
    ProductName: 'POLY',
    FileDescription: 'POLY — analizador de mercados de Polymarket',
    CompanyName: 'POLY',
    LegalCopyright: 'POLY — uso personal',
    OriginalFilename: 'POLY.exe',
    InternalName: 'POLY',
    FileVersion: version,
    ProductVersion: version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  fs.writeFileSync(exe, Buffer.from(pe.generate()));
  console.log(`  • afterPack: icono y versión ${version} escritos en ${path.basename(exe)}`);
};
