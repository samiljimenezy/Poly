/**
 * Preload: expone una API mínima al renderer mediante contextBridge.
 * Sin acceso a Node en el renderer; sólo un canal IPC con métodos en lista blanca (validados de nuevo en main).
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('poly', {
  invoke: (method: string, args?: unknown) => {
    if (typeof method !== 'string' || !/^[a-zA-Z]+\.[a-zA-Z]+$/.test(method)) return Promise.resolve({ ok: false, error: { kind: 'validation', message: 'Método no permitido' } });
    return ipcRenderer.invoke('poly:invoke', method, args);
  },
  onProgress: (cb: (p: { task: string; done: number; total: number }) => void) => {
    const fn = (_e: unknown, p: { task: string; done: number; total: number }) => cb(p);
    ipcRenderer.on('poly:progress', fn);
    return () => ipcRenderer.removeListener('poly:progress', fn);
  },
});
