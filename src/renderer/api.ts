/** Cliente IPC del renderer. Sólo habla con el preload; nunca con la red. */
declare global {
  interface Window {
    poly: {
      invoke: (method: string, args?: unknown) => Promise<{ ok: true; data: unknown } | { ok: false; error: { kind: string; message: string } }>;
      onProgress: (cb: (p: { task: string; done: number; total: number }) => void) => () => void;
    };
  }
}

export class ApiError extends Error {
  constructor(public kind: string, message: string) {
    super(message);
  }
}

export async function call<T = unknown>(method: string, args?: unknown): Promise<T> {
  const r = await window.poly.invoke(method, args);
  // Notifica a la barra superior para refrescar el estado de conexión tras llamadas de red.
  if (/^(markets|bt)\./.test(method)) window.dispatchEvent(new CustomEvent('poly:net'));
  if (!r.ok) throw new ApiError(r.error.kind, r.error.message);
  return r.data as T;
}
