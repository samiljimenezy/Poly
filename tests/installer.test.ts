import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectInstaller, readPeVersionInfo, scanInstallers } from '../src/updates/localInstaller';

/** Estructura String de VS_VERSIONINFO. */
function verString(key: string, value: string): Buffer {
  const k = Buffer.from(`${key}\0`, 'utf16le');
  const v = Buffer.from(`${value}\0`, 'utf16le');
  let headLen = 6 + k.length;
  const pad = headLen % 4 ? 2 : 0;
  headLen += pad;
  const total = headLen + v.length;
  const b = Buffer.alloc(total + (total % 4 ? 2 : 0));
  b.writeUInt16LE(total, 0);
  b.writeUInt16LE(value.length + 1, 2);
  b.writeUInt16LE(1, 4);
  k.copy(b, 6);
  v.copy(b, headLen);
  return b;
}

/** PE mínimo con una sección .rsrc que contiene las cadenas de versión. */
function fakePe(strings: Record<string, string>, padToBytes = 0): Buffer {
  const rsrc = Buffer.concat([Buffer.alloc(16), ...Object.entries(strings).map(([k, v]) => verString(k, v))]);
  const peOff = 0x40;
  const secTable = peOff + 24;
  const rsrcPtr = 0x200;
  const head = Buffer.alloc(rsrcPtr);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(peOff, 0x3c);
  head.write('PE\0\0', peOff, 'latin1');
  head.writeUInt16LE(0x8664, peOff + 4);
  head.writeUInt16LE(1, peOff + 6);
  head.writeUInt16LE(0, peOff + 20);
  head.write('.rsrc', secTable, 'latin1');
  head.writeUInt32LE(rsrc.length, secTable + 8);
  head.writeUInt32LE(0x1000, secTable + 12);
  head.writeUInt32LE(rsrc.length, secTable + 16);
  head.writeUInt32LE(rsrcPtr, secTable + 20);
  const body = Buffer.concat([head, rsrc]);
  return padToBytes > body.length ? Buffer.concat([body, Buffer.alloc(padToBytes - body.length)]) : body;
}

const BIG = 21 * 1024 * 1024;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poly-inst-'));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

describe('actualización manual desde archivo', () => {
  it('lee ProductName y versión de los recursos del ejecutable', () => {
    const d = tmp();
    const f = path.join(d, 'POLY-Setup-0.7.0.exe');
    fs.writeFileSync(f, fakePe({ CompanyName: 'POLY', ProductName: 'POLY', ProductVersion: '0.7.0', FileVersion: '0.7.0.0' }));
    expect(readPeVersionInfo(f)).toMatchObject({ ProductName: 'POLY', ProductVersion: '0.7.0', FileVersion: '0.7.0.0', CompanyName: 'POLY' });
    const nope = path.join(d, 'x.exe');
    fs.writeFileSync(nope, 'no soy un ejecutable');
    expect(readPeVersionInfo(nope)).toBeNull();
  });

  it('instalador de POLY más nuevo con SHA256SUMS correcto ⇒ se puede instalar', async () => {
    const d = tmp();
    const buf = fakePe({ ProductName: 'POLY', ProductVersion: '0.7.0', FileVersion: '0.7.0' }, BIG);
    const f = path.join(d, 'POLY-Setup-0.7.0.exe');
    fs.writeFileSync(f, buf);
    fs.writeFileSync(path.join(d, 'SHA256SUMS.txt'), `${sha(buf)}  POLY-Setup-0.7.0.exe\nabc  POLY.exe (instalado)\n`);
    const r = await inspectInstaller(f, '0.6.0');
    expect(r).toMatchObject({ is_poly: true, version: '0.7.0', comparison: 'nueva', sums_match: true, can_install: true, problems: [] });
    expect(r.sha256).toBe(sha(buf));
  });

  it('hash distinto al de SHA256SUMS ⇒ bloqueado', async () => {
    const d = tmp();
    const f = path.join(d, 'POLY-Setup-0.7.0.exe');
    fs.writeFileSync(f, fakePe({ ProductName: 'POLY', ProductVersion: '0.7.0' }, BIG));
    fs.writeFileSync(path.join(d, 'SHA256SUMS.txt'), `${'0'.repeat(64)}  POLY-Setup-0.7.0.exe\n`);
    const r = await inspectInstaller(f, '0.6.0');
    expect(r.sums_match).toBe(false);
    expect(r.can_install).toBe(false);
    expect(r.problems.join(' ')).toMatch(/NO coincide/);
  });

  it('versión anterior ⇒ bloqueada; misma versión ⇒ reinstalar permitido; sin SHA256SUMS ⇒ sums_match null', async () => {
    const d = tmp();
    const old = path.join(d, 'POLY-Setup-0.5.0.exe');
    fs.writeFileSync(old, fakePe({ ProductName: 'POLY', ProductVersion: '0.5.0' }, BIG));
    const a = await inspectInstaller(old, '0.6.0');
    expect(a.comparison).toBe('anterior');
    expect(a.can_install).toBe(false);
    const same = path.join(d, 'POLY-Setup-0.6.0.exe');
    fs.writeFileSync(same, fakePe({ ProductName: 'POLY', ProductVersion: '0.6.0' }, BIG));
    const b = await inspectInstaller(same, '0.6.0');
    expect(b).toMatchObject({ comparison: 'igual', can_install: true, sums_match: null });
  });

  it('otro programa con nombre de POLY, nombre y versión que no cuadran o archivo pequeño ⇒ bloqueado', async () => {
    const d = tmp();
    const other = path.join(d, 'POLY-Setup-0.9.0.exe');
    fs.writeFileSync(other, fakePe({ ProductName: 'OtraApp', ProductVersion: '0.9.0' }, BIG));
    const a = await inspectInstaller(other, '0.6.0');
    expect(a.is_poly).toBe(false);
    expect(a.can_install).toBe(false);
    const mism = path.join(d, 'POLY-Setup-0.8.0.exe');
    fs.writeFileSync(mism, fakePe({ ProductName: 'POLY', ProductVersion: '0.7.5' }, BIG));
    expect((await inspectInstaller(mism, '0.6.0')).problems.join(' ')).toMatch(/no coincide/);
    const small = path.join(d, 'POLY-Setup-0.9.1.exe');
    fs.writeFileSync(small, fakePe({ ProductName: 'POLY', ProductVersion: '0.9.1' }));
    expect((await inspectInstaller(small, '0.6.0')).can_install).toBe(false);
  });

  it('busca instaladores en subcarpetas (profundidad limitada) y ordena de más nuevo a más viejo', () => {
    const d = tmp();
    const deep = path.join(d, 'Poly', 'releases', '0.7.0');
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, 'POLY-Setup-0.7.0.exe'), fakePe({ ProductName: 'POLY', ProductVersion: '0.7.0' }));
    fs.writeFileSync(path.join(d, 'POLY-Setup-0.5.0.exe'), fakePe({ ProductName: 'POLY', ProductVersion: '0.5.0' }));
    fs.writeFileSync(path.join(d, 'otro.exe'), 'x');
    const tooDeep = path.join(d, 'a', 'b', 'c', 'd');
    fs.mkdirSync(tooDeep, { recursive: true });
    fs.writeFileSync(path.join(tooDeep, 'POLY-Setup-0.9.0.exe'), 'x');
    const list = scanInstallers([d], '0.6.0');
    expect(list.map((x) => [x.version, x.comparison, x.is_poly])).toEqual([['0.7.0', 'nueva', true], ['0.5.0', 'anterior', true]]);
  });
});
