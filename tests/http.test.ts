import { describe, expect, it } from 'vitest';
import { ConnectorError, HttpClient, type FetchLike } from '../src/connectors/http';

const res = (status: number, body: string, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  text: async () => body,
});

const client = (f: FetchLike, extra = {}) => new HttpClient(f, { sleep: async () => {}, minIntervalMs: 0, ...extra });

describe('cliente HTTP', () => {
  it('reintenta tras error de red y luego tiene éxito', async () => {
    let n = 0;
    const c = client(async () => {
      n++;
      if (n === 1) throw new Error('ECONNRESET');
      return res(200, '{"ok":true}');
    });
    await expect(c.getJson('https://x.test/a')).resolves.toEqual({ ok: true });
    expect(n).toBe(2);
  });

  it('respeta 429 con Retry-After y reintenta', async () => {
    const waits: number[] = [];
    let n = 0;
    const c = new HttpClient(async () => (++n === 1 ? res(429, '', { 'retry-after': '2' }) : res(200, '[]')), { sleep: async (ms) => { waits.push(ms); }, minIntervalMs: 0 });
    await expect(c.getJson('https://x.test/a')).resolves.toEqual([]);
    expect(waits).toContain(2000);
  });

  it('agota reintentos con límite de tasa → error rate_limit', async () => {
    const c = client(async () => res(429, ''));
    await expect(c.getJson('https://x.test/a')).rejects.toMatchObject({ kind: 'rate_limit' });
  });

  it('404 no se reintenta', async () => {
    let n = 0;
    const c = client(async () => { n++; return res(404, 'not found'); });
    await expect(c.getJson('https://x.test/a')).rejects.toMatchObject({ kind: 'http', status: 404 });
    expect(n).toBe(1);
  });

  it('5xx se reintenta de forma acotada', async () => {
    let n = 0;
    const c = client(async () => { n++; return res(503, 'busy'); }, { maxRetries: 2 });
    await expect(c.getJson('https://x.test/a')).rejects.toBeInstanceOf(ConnectorError);
    expect(n).toBe(3);
  });

  it('tiempo agotado → error timeout', async () => {
    const c = client((_u, init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), { timeoutMs: 20, maxRetries: 0 });
    await expect(c.getJson('https://x.test/a')).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('respuesta no JSON → error parse', async () => {
    const c = client(async () => res(200, '<html>'));
    await expect(c.getJson('https://x.test/a')).rejects.toMatchObject({ kind: 'parse' });
  });
});

describe('intervalo por host con peticiones simultáneas', () => {
  it('reparte los turnos en vez de enviarlas todas a la vez', async () => {
    const waits: number[] = [];
    const http = new HttpClient((async () => new Response('{}', { status: 200 })) as never, { minIntervalMs: 150, now: () => 1000, sleep: async (ms) => { waits.push(ms); } });
    await Promise.all([1, 2, 3].map(() => http.getJson('https://x.test/a')));
    expect(waits).toEqual([150, 300]);
  });
});
