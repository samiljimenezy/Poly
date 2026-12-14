/**
 * Actualizaciones. V1: sólo actualización MANUAL (ejecutar POLY-Setup-<nueva>.exe sobre la instalación).
 * No hay canal remoto configurado: el botón lo dice claramente y NO simula consultar internet.
 *
 * Interfaz para el futuro: cuando exista un lugar de publicación de releases, implementar
 * `UpdateChannel` con electron-updater (proveedor "generic" o "github" de electron-builder),
 * verificando metadatos (latest.yml + sha512) antes de instalar y pidiendo reinicio explícito.
 */
import type { UpdateStatus } from '../shared/contracts';

export interface UpdateChannel {
  readonly configured: boolean;
  readonly description: string;
  check(currentVersion: string): Promise<{ available: boolean; version?: string; size_bytes?: number }>;
  download?(onProgress: (pct: number) => void): Promise<void>;
  installOnQuit?(): void;
}

export class NoRemoteChannel implements UpdateChannel {
  readonly configured = false;
  readonly description = 'Sin canal remoto configurado (V1: actualización manual con el Setup).';
  async check(): Promise<{ available: boolean }> {
    return { available: false };
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(/[.-]/).slice(0, 3).map(Number);
  const pb = b.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

export class UpdateService {
  private status: UpdateStatus;
  constructor(private channel: UpdateChannel, private currentVersion: string) {
    this.status = { state: 'idle', message: 'No se ha buscado actualizaciones en esta sesión.', current_version: currentVersion };
  }

  get() {
    return this.status;
  }

  async check(): Promise<UpdateStatus> {
    const checked = new Date().toISOString();
    if (!this.channel.configured) {
      this.status = { state: 'sin_canal', message: 'No hay canal remoto de versiones configurado. No se ha consultado internet. Para actualizar, pulsa «Buscar instalador en mis archivos» y elige el POLY-Setup-<versión>.exe nuevo (o ejecútalo tú mismo): conserva tus datos.', current_version: this.currentVersion, checked_at_utc: checked };
      return this.status;
    }
    try {
      const r = await this.channel.check(this.currentVersion);
      this.status = r.available && r.version && compareSemver(r.version, this.currentVersion) > 0
        ? { state: 'hay_nueva', message: `Hay una nueva versión ${r.version}${r.size_bytes ? ` (${(r.size_bytes / 1e6).toFixed(1)} MB)` : ''}.`, current_version: this.currentVersion, available_version: r.version, checked_at_utc: checked }
        : { state: 'al_dia', message: 'POLY está al día.', current_version: this.currentVersion, checked_at_utc: checked };
    } catch (e) {
      this.status = { state: 'error', message: `Error al comprobar: ${(e as Error).message}. Puedes actualizar manualmente con el Setup.`, current_version: this.currentVersion, checked_at_utc: checked };
    }
    return this.status;
  }
}
