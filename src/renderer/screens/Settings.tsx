import { useState } from 'preact/hooks';
import { call } from '../api';
import { num, utc } from '../format';
import type { AppInfo, InstallerCandidate, InstallerInfo, UpdateStatus } from '../../shared/contracts';
import { Badge, Card, Field, Icon, Loading, Notice, PageHeader, useAsync, useToast } from '../ui';

const UPD_LABEL: Record<string, [string, 'acc' | 'pos' | 'warn' | 'neg' | undefined]> = {
  idle: ['sin comprobar', undefined], sin_canal: ['sin canal remoto', 'warn'], al_dia: ['al día', 'pos'], hay_nueva: ['hay nueva versión', 'acc'],
  descargando: ['descargando', 'acc'], lista: ['lista para instalar', 'acc'], error: ['error', 'neg'],
};

export function Settings({ info, onInfo }: { info: AppInfo | null; onInfo: (i: AppInfo) => void }) {
  const toast = useToast();
  const upd = useAsync(() => call<UpdateStatus>('updates.status'), []);
  const cache = useAsync(() => call<{ entries: number; bytes: number; expired: number }>('cache.stats'), []);
  const settings = useAsync(() => call<Record<string, string>>('settings.get'), []);
  const [checking, setChecking] = useState(false);
  const [stake, setStake] = useState<string | null>(null);
  if (!info) return <Loading />;

  const check = async () => {
    setChecking(true);
    try { await call('updates.check'); upd.reload(); } finally { setChecking(false); }
  };
  const setDemo = async (on: boolean) => {
    const i = await call<AppInfo>('settings.set', { key: 'demo_mode', value: on ? '1' : '0' });
    onInfo(i);
    toast(on ? 'Modo demostración activado: datos SIMULADOS' : 'Usando la API pública de Polymarket');
  };
  const u = upd.data;
  const [ulabel, utone] = UPD_LABEL[u?.state ?? 'idle'] ?? ['—', undefined];

  return (
    <>
      <PageHeader title="Ajustes" sub="Versión, actualizaciones, fuente de datos, caché y almacenamiento local." />
      <div class="grid g2">
        <Card title="Versión instalada">
          <div class="row" style={{ gap: 16, alignItems: 'center' }}>
            <img src="assets/mark.png" width="56" height="56" alt="" style={{ borderRadius: 14 }} />
            <div>
              <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-.02em' }}>POLY {info.version}</div>
              <div class="small muted">Compilado {utc(info.build_date_utc)}</div>
            </div>
          </div>
          <dl class="kv mt">
            <dt>Esquema de base de datos</dt><dd>v{info.schema_version}</dd>
            <dt>Motor de backtest</dt><dd class="mono">{info.engine_version}</dd>
            <dt>Fórmulas</dt><dd class="mono">{info.formula_version}</dd>
            <dt>Contrato de datos</dt><dd class="mono">{info.contract_version}</dd>
            <dt>Electron / plataforma</dt><dd>{info.electron} · {info.platform}</dd>
          </dl>
        </Card>

        <Card title="Actualizaciones" right={<Badge tone={utone}>{ulabel}</Badge>}>
          <div class="stack">
            <div class="small">{u?.message ?? '…'}</div>
            {u?.checked_at_utc && <div class="tiny dim">Comprobado {utc(u.checked_at_utc)}</div>}
            <div><button class="btn" disabled={checking} onClick={check}>{checking ? <span class="spinner" /> : <Icon name="refresh" />}Buscar actualizaciones</button></div>
            <Notice>
              <b>Actualización manual:</b> abajo, en «Actualizar desde un archivo», elige el <span class="mono">POLY-Setup-&lt;versión&gt;.exe</span> nuevo. Se instala sobre la versión anterior y conserva tu cuenta ficticia, predicciones, diario y ajustes; la base de datos se migra creando antes una copia de seguridad.
            </Notice>
          </div>
        </Card>

        <div style={{ gridColumn: '1 / -1' }}><ManualUpdate current={info.version} /></div>

        <Card title="Fuente de datos">
          <div class="stack">
            <div class="row between">
              <div>
                <div><b>{info.demo_mode ? 'Modo demostración (simulado)' : 'API pública de Polymarket'}</b></div>
                <div class="small muted">{info.demo_mode ? 'Eventos ficticios deterministas. Siempre etiquetados como SIMULADOS.' : 'gamma-api (mercados), clob (libro), data-api (histórico). Sólo lectura, sin cuenta ni billetera.'}</div>
              </div>
              <button class={`btn ${info.demo_mode ? 'primary' : ''}`} onClick={() => setDemo(!info.demo_mode)}>{info.demo_mode ? 'Usar API real' : 'Activar demostración'}</button>
            </div>
            <Field label="Importe hipotético por defecto (USDC)">
              <div class="row">
                <input class="input" value={stake ?? settings.data?.default_stake ?? '100'} onInput={(e) => setStake((e.target as HTMLInputElement).value)} />
                <button class="btn" disabled={stake === null || !/^\d+(\.\d+)?$/.test(stake)} onClick={async () => { await call('settings.set', { key: 'default_stake', value: stake }); toast('Guardado'); settings.reload(); setStake(null); }}>Guardar</button>
              </div>
            </Field>
          </div>
        </Card>

        <Card title="Apariencia">
          <label class="check"><input type="checkbox" checked={settings.data?.visual_fx !== '0'} onChange={async (e) => { await call('settings.set', { key: 'visual_fx', value: (e.target as HTMLInputElement).checked ? '1' : '0' }); settings.reload(); window.dispatchEvent(new Event('poly:fx')); }} />Efectos neón y animaciones</label>
          <div class="tiny dim mt">Sólo CSS ligero (brillos, pulsos, transiciones). Desactívalos si tu PC va lenta. Si Windows tiene «reducir movimiento», las animaciones se detienen solas.</div>
        </Card>

        <Card title="Caché" right={<button class="btn sm" onClick={async () => { await call('cache.clear'); cache.reload(); toast('Caché vaciada'); }}>Vaciar caché</button>}>
          {cache.data ? (
            <dl class="kv">
              <dt>Entradas</dt><dd>{cache.data.entries}</dd>
              <dt>Vencidas</dt><dd>{cache.data.expired}</dd>
              <dt>Tamaño</dt><dd>{num(cache.data.bytes / 1024, 0)} KB</dd>
              <dt>Expiración</dt><dd class="small">listas 60 s · ficha 30 s · libro 10 s · histórico 5 min</dd>
            </dl>
          ) : <Loading rows={3} />}
          <div class="tiny dim mt">Sin conexión, POLY muestra la última copia en caché marcada como vencida, con su hora real de captura.</div>
        </Card>

        <Card title="Almacenamiento local">
          <dl class="kv">
            <dt>Carpeta de datos</dt><dd class="mono break">{info.data_dir}</dd>
            <dt>Base de datos</dt><dd class="mono break">{info.db_path}</dd>
          </dl>
          <div class="row wrap mt">
            <button class="btn" onClick={() => call('app.openDataDir')}><Icon name="folder" />Abrir carpeta</button>
            <button class="btn" onClick={async () => { const p = await call<string>('data.backup'); toast(`Copia creada: ${p}`); }}><Icon name="db" />Copia de seguridad ahora</button>
          </div>
          <div class="tiny dim mt">Los datos viven fuera de la carpeta de instalación: desinstalar o actualizar no los borra.</div>
        </Card>

        <Card title="Exportar / importar">
          <div class="row wrap">
            <button class="btn" onClick={async () => { const p = await call<string | null>('data.export', { kind: 'json' }); if (p) toast(`Exportado: ${p}`); }}><Icon name="download" />Exportar todo (JSON)</button>
            <button class="btn" onClick={async () => { const p = await call<string | null>('data.export', { kind: 'csv-signals' }); if (p) toast(`Exportado: ${p}`); }}><Icon name="download" />Señales en vivo (CSV)</button>
            <button class="btn" onClick={async () => { const p = await call<string | null>('data.export', { kind: 'csv-tournament' }); if (p) toast(`Exportado: ${p}`); }}><Icon name="download" />Torneo de pilotos (CSV)</button>
            <button class="btn" onClick={async () => { try { const r = await call<{ backup: string } | null>('data.import'); if (r) { toast(`Importado. Copia previa: ${r.backup}`); } } catch (e) { toast((e as Error).message, true); } }}><Icon name="upload" />Importar…</button>
          </div>
          <div class="tiny dim mt">La exportación incluye versión de esquema y no contiene secretos (POLY no guarda claves ni billeteras). Importar reemplaza los datos actuales tras crear una copia de seguridad.</div>
        </Card>
      </div>
      <div class="mt">
        <Notice>POLY es una herramienta personal de análisis. No ejecuta órdenes, no conecta billeteras y no promete rentabilidad. Ningún resultado de muestra demuestra una ventaja estadística.</Notice>
      </div>
    </>
  );
}

const CMP: Record<InstallerCandidate['comparison'], [string, 'acc' | 'pos' | 'warn' | 'neg' | undefined]> = {
  nueva: ['más nueva', 'pos'], igual: ['la misma que tienes', 'warn'], anterior: ['anterior: no se permite', 'neg'], desconocida: ['versión desconocida', 'neg'],
};
const mb = (n: number) => `${(n / 1048576).toFixed(1).replace('.', ',')} MB`;

function ManualUpdate({ current }: { current: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [found, setFound] = useState<{ roots: string[]; installers: InstallerCandidate[] } | null>(null);
  const [sel, setSel] = useState<InstallerInfo | null>(null);
  const run = async <T,>(label: string, f: () => Promise<T>) => {
    setBusy(label);
    try { return await f(); } catch (e) { toast((e as Error).message, true); return undefined; } finally { setBusy(null); }
  };
  const pick = () => run('pick', async () => { const r = await call<InstallerInfo | null>('updates.pickInstaller'); if (r) setSel(r); });
  const scan = () => run('scan', async () => setFound(await call<{ roots: string[]; installers: InstallerCandidate[] }>('updates.scanInstallers')));
  const inspect = (p: string) => run('inspect', async () => setSel(await call<InstallerInfo>('updates.inspect', { path: p })));
  const install = () => sel && run('install', async () => {
    const r = await call<{ backup: string; launched: boolean; version: string } | null>('updates.install', { path: sel.path, sha256: sel.sha256 });
    if (r?.launched) toast(`Abriendo el instalador de POLY ${r.version}. POLY se cerrará; copia de tus datos guardada.`);
  });
  const ok = (b: boolean | null, yes: string, no: string, unk?: string) => (
    <div class="row" style={{ gap: 8 }}><span class={b === null ? 'dim' : b ? 'pos' : 'neg'} style={{ width: 16 }}>{b === null ? '•' : b ? '✓' : '✗'}</span><span class="small">{b === null ? unk : b ? yes : no}</span></div>
  );
  return (
    <Card title="Actualizar desde un archivo" sub={`tienes POLY ${current} · sin internet: eliges el instalador en tu PC`}>
      <div class="stack">
        <div class="row wrap" style={{ gap: 10 }}>
          <button class="btn primary" disabled={!!busy} onClick={pick}>{busy === 'pick' ? <span class="spinner" /> : <Icon name="search" />}Buscar instalador en mis archivos…</button>
          <button class="btn" disabled={!!busy} onClick={scan}>{busy === 'scan' ? <span class="spinner" /> : <Icon name="refresh" />}Buscar en Descargas, Escritorio y Documentos</button>
        </div>

        {found && (
          found.installers.length === 0
            ? <div class="small muted">No encontré ningún <span class="mono">POLY-Setup-*.exe</span> en {found.roots.join(', ')} (hasta 3 carpetas de profundidad). Usa «Buscar instalador en mis archivos…».</div>
            : (
              <div class="tbl-wrap">
                <table class="tbl">
                  <thead><tr><th>Instalador</th><th>Versión</th><th>Carpeta</th><th class="num">Tamaño</th><th /></tr></thead>
                  <tbody>
                    {found.installers.map((c) => (
                      <tr key={c.path}>
                        <td class="small mono">{c.file_name}</td>
                        <td class="small"><b>{c.version ?? '—'}</b> <Badge tone={CMP[c.comparison][1]}>{CMP[c.comparison][0]}</Badge>{!c.is_poly && <Badge tone="neg">no es de POLY</Badge>}</td>
                        <td class="tiny dim" title={c.folder}>{c.folder.length > 60 ? '…' + c.folder.slice(-58) : c.folder}</td>
                        <td class="num small">{mb(c.size_bytes)}</td>
                        <td><button class="btn sm" disabled={!!busy} onClick={() => inspect(c.path)}>{busy === 'inspect' ? <span class="spinner" /> : null}Comprobar</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        )}

        {sel && (
          <div class={`outcome-card ${sel.can_install ? 'neon-frame' : ''}`} style={{ gap: 10, padding: 16 }}>
            <div class="row between wrap">
              <div>
                <div class="tiny dim">Instalador elegido</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{sel.file_name}</div>
                <div class="tiny dim mono" style={{ wordBreak: 'break-all' }}>{sel.path}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div class="tiny dim">Versión</div>
                <div style={{ fontSize: 22, fontWeight: 800 }}>{current} → <span class={sel.comparison === 'nueva' ? 'pos' : sel.comparison === 'igual' ? '' : 'neg'}>{sel.version ?? '?'}</span></div>
              </div>
            </div>
            <div class="stack" style={{ gap: 4 }}>
              {ok(sel.is_poly, `Es un instalador de POLY (producto «${sel.product_name}», versión ${sel.product_version})`, `No es un instalador de POLY (producto «${sel.product_name ?? 'desconocido'}»)`)}
              {ok(sel.comparison === 'nueva' || sel.comparison === 'igual', sel.comparison === 'nueva' ? 'Versión más nueva que la instalada' : 'Misma versión: se reinstalará', 'Versión anterior o desconocida: no se permite')}
              {ok(sel.sums_match, `SHA-256 coincide con ${sel.sums_file}`, `SHA-256 NO coincide con ${sel.sums_file}`, 'No hay SHA256SUMS.txt junto al instalador: compara tú la huella con la que te pasaron')}
              {ok(null, '', '', 'Sin firma digital: Windows puede mostrar un aviso de SmartScreen («Más información» → «Ejecutar de todas formas»)')}
            </div>
            <div>
              <div class="tiny dim">SHA-256 · {mb(sel.size_bytes)}</div>
              <div class="mono small" style={{ wordBreak: 'break-all' }}>{sel.sha256}</div>
            </div>
            {sel.problems.length > 0 && <Notice tone="neg"><b>No se puede instalar:</b> {sel.problems.join(' ')}</Notice>}
            <div class="row wrap" style={{ gap: 10 }}>
              <button class="btn primary" disabled={!sel.can_install || !!busy} onClick={install}>{busy === 'install' ? <span class="spinner" /> : null}{sel.comparison === 'igual' ? `Reinstalar POLY ${sel.version}` : `Instalar POLY ${sel.version ?? ''}`}</button>
              <button class="btn ghost" disabled={!!busy} onClick={() => setSel(null)}>Cancelar</button>
            </div>
            <div class="tiny dim">Al instalar: se guarda una copia de tus datos en la carpeta de copias, POLY se cierra y se abre el instalador; sigue sus pasos. Tu cuenta ficticia, predicciones, diario y ajustes se conservan.</div>
          </div>
        )}
      </div>
    </Card>
  );
}
