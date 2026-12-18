import { useEffect, useState } from 'preact/hooks';
import type { CollectorConfig, CollectorStatus, LabAsset, LabCheckpointResult, LabRunSummary, LabStatus, PretrainedStatus } from '../../shared/contracts';
import { call } from '../api';
import { num, pct, utc } from '../format';
import { Badge, Card, Empty, Field, Icon, Notice, PageHeader, Reliability, useToast } from '../ui';

const ASSETS: [LabAsset, string][] = [['btc', 'BTC'], ['eth', 'ETH'], ['sol', 'SOL']];
const DAY_CHIPS = [14, 30, 90, 180, 365];
const p1 = (v: number, sign = false) => pct(v, 1, sign);
const VERDICT: Record<string, { tone: 'pos' | 'neg' | undefined; label: string }> = {
  verde: { tone: 'pos', label: 'Verde: hay señal' },
  rojo: { tone: 'neg', label: 'Rojo: sin ventaja' },
  gris: { tone: undefined, label: 'Gris: sin conclusión' },
};
const STATE_LABEL: Record<string, string> = { inactivo: 'Inactivo', descargando: 'Descargando historia', analizando: 'Entrenando y probando', listo: 'Listo', cancelado: 'Cancelado', error: 'Error' };

function CheckpointTable({ run, sel, onSel }: { run: LabRunSummary; sel: number; onSel: (s: number) => void }) {
  return (
    <div class="tbl-wrap">
      <table class="tbl" data-testid="lab-table">
        <thead><tr>
          <th>Momento</th>
          <th class="num" title="Ventanas de prueba: días que el modelo no vio al entrenar">Ventanas</th>
          <th class="num" title="Modelo de POLY hasta 0.10.0: sólo distancia al precio a superar">Aciertos base</th>
          <th class="num" title="Modelo que aprende de la historia">Aciertos modelo</th>
          <th class="num" title="Seguir el impulso del último minuto">Impulso</th>
          <th class="num" title="Mejora del error cuadrático (Brier) frente al base; z ≥ 2 = mejora clara">Mejora (z)</th>
          <th class="num" title="Aciertos del precio REAL de Polymarket en ese momento">Aciertos Polymarket</th>
          <th class="num" title="POLY combinado con el precio de Polymarket contra el precio solo, en la parte más reciente que no vio; z ≥ 2 = añade información">POLY+mercado (z)</th>
          <th class="num" title="Compras simuladas de 1 USD al precio real de Polymarket, con ventaja ≥ mínima y comisión">Compras</th>
          <th class="num" title="Ganancia media por dólar apostado ± margen al 95 %, al precio real de Polymarket">Ganancia/USD</th>
        </tr></thead>
        <tbody>{run.checkpoints.map((c) => (
          <tr key={c.seconds_left} class={c.seconds_left === sel ? 'sel' : ''} style={{ cursor: 'pointer' }} onClick={() => onSel(c.seconds_left)}>
            <td>{c.seconds_left === 300 ? 'Al abrir (300 s)' : `${c.seconds_left} s antes`}</td>
            <td class="num">{c.test_rows}</td>
            <td class="num">{p1(c.base.accuracy)}</td>
            <td class="num"><b>{p1(c.model.accuracy)}</b> <span class="tiny dim">± {num(c.model.accuracy_ci * 100, 1)}</span></td>
            <td class="num">{p1(c.momentum_accuracy)}</td>
            <td class={`num ${c.gain_z >= 2 ? 'pos' : c.gain_z <= -2 ? 'neg' : ''}`}>{num(c.gain_z, 1)}</td>
            <td class="num">{c.market ? p1(c.market.accuracy) : '—'}</td>
            <td class={`num ${(c.stack_vs_market_z ?? 0) >= 2 ? 'pos' : (c.stack_vs_market_z ?? 0) <= -2 ? 'neg' : ''}`}>{c.stack_vs_market_z === null || c.stack_vs_market_z === undefined ? '—' : num(c.stack_vs_market_z, 1)}</td>
            {(() => { const sm = c.sim_stack ?? c.sim_model; return (<>
              <td class="num">{sm.trades || '—'}</td>
              <td class={`num ${sm.trades && sm.roi - sm.roi_ci > 0 ? 'pos' : sm.trades && sm.roi + sm.roi_ci < 0 ? 'neg' : ''}`}>
                {sm.trades ? <>{p1(sm.roi, true)} <span class="tiny dim">± {num(sm.roi_ci * 100, 1)}</span></> : '—'}
              </td>
            </>); })()}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Detail({ c }: { c: LabCheckpointResult }) {
  return (
    <div class="grid g2 mt" style={{ alignItems: 'start' }}>
      <div>
        <div class="small b">Señales que más pesan ({c.seconds_left} s antes del cierre)</div>
        <div class="tiny dim">Peso estandarizado del modelo final: positivo empuja a SUBE, negativo a BAJA.</div>
        <table class="tbl mt">
          <tbody>{c.top_features.map((f) => (
            <tr key={f.feature}><td>{f.label}</td><td class={`num ${f.weight > 0 ? 'pos' : 'neg'}`}>{num(f.weight, 2)}</td></tr>
          ))}</tbody>
        </table>
        <div class="tiny dim mt">
          Brier base {num(c.base.brier, 4)} → modelo {num(c.model.brier, 4)} (menor es mejor). SUBE ganó el {p1(c.up_share)} de las ventanas de prueba.
          {c.dropped_rows ? ` ${c.dropped_rows} filas sin todas las señales quedaron fuera.` : ''} Precio de la simulación: {c.sim_model.price_note}.
        </div>
      </div>
      <div>
        <div class="small b">¿Sus porcentajes se cumplen?</div>
        <div class="tiny dim">Cada punto: cuando el modelo dijo X %, cuántas veces pasó. Sobre la diagonal = bien calibrado.</div>
        <Reliability buckets={c.model.buckets} />
      </div>
    </div>
  );
}

const DOT: Record<string, string> = { verde: 'var(--pos)', amarillo: 'var(--warn)', rojo: 'var(--neg)', apagado: 'var(--line-2)' };

function Collector() {
  const toast = useToast();
  const [st, setSt] = useState<CollectorStatus | null>(null);
  const load = () => { call<CollectorStatus>('collector.status').then(setSt).catch(() => {}); };
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, []);
  const set = async (patch: Partial<CollectorConfig>) => {
    try { setSt(await call<CollectorStatus>('collector.setConfig', patch)); toast('Guardado.'); } catch (e) { toast((e as Error).message, true); }
  };
  if (!st) return null;
  const green = st.sources.filter((s) => s.state === 'verde').length;
  const Toggle = ({ k, label }: { k: keyof CollectorConfig; label: string }) => (
    <label class="row" style={{ gap: 8, alignItems: 'center' }}>
      <input type="checkbox" checked={st.config[k]} onChange={(e) => set({ [k]: (e.target as HTMLInputElement).checked })} />
      <span class="small">{label}</span>
    </label>
  );
  return (
    <Card title="Recolector en vivo" sub="Graba las señales de BTC, ETH y SOL en 6 momentos de cada ventana y el resultado oficial: los datos propios con los que aprende el pronóstico."
      right={<Badge tone={!st.config.enabled ? undefined : green >= st.sources.length - 2 ? 'pos' : 'warn'}>{st.config.enabled ? `${green}/${st.sources.length} fuentes en verde` : 'Apagado'}</Badge>}>
      <div class="grid" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(260px, 1fr)', alignItems: 'start' }} data-testid="collector">
        <div>
          <table class="tbl">
            <tbody>{st.sources.map((s) => (
              <tr key={s.key} title={s.error ?? ''}>
                <td><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 9, background: DOT[s.state], marginRight: 8 }} />{s.label}</td>
                <td class="tiny dim">{s.state === 'apagado' ? 'apagado' : s.last_ok_utc ? `último dato ${utc(s.last_ok_utc, false)}` : 'sin datos aún'}{s.error ? ` · ${s.error.slice(0, 60)}` : ''}</td>
              </tr>
            ))}</tbody>
          </table>
          {st.data_mode === 'simulado' && <div class="tiny dim mt">Modo demostración: las señales son simuladas.</div>}
        </div>
        <div class="stack" style={{ gap: 10 }}>
          <div class="grid g3" style={{ gap: 8 }}>
            <div class="outcome-card"><span class="tiny dim">Filas hoy</span><b>{st.rows_today}</b></div>
            <div class="outcome-card"><span class="tiny dim">Filas en total</span><b>{st.rows_total}</b></div>
            <div class="outcome-card"><span class="tiny dim">Esperando resultado</span><b>{st.pending}</b></div>
          </div>
          <div class="tiny dim">{st.live_days} día{st.live_days === 1 ? '' : 's'} con datos propios. Meta de la Fase 2: 7 días y más de 1500 ventanas con resultado oficial.</div>
          <Toggle k="enabled" label="Recolectar mientras POLY esté abierto" />
          <Toggle k="tray" label="Al cerrar la ventana, seguir en la bandeja (junto al reloj)" />
          <Toggle k="keep_awake" label="Evitar que el equipo se suspenda mientras recolecta" />
          <Toggle k="start_with_windows" label="Abrir POLY al iniciar Windows (minimizado)" />
          <div class={`small ${st.news.active ? 'neg' : ''}`}>
            <b>Modo noticia:</b> {st.news.active ? `ACTIVO (${st.news.reason}) hasta ${utc(st.news.until_utc, false)}: precaución.` : 'tranquilo.'}
          </div>
          <div class="small"><b>Calendario:</b> {st.calendar.active ? `en curso: ${st.calendar.active.title}` : st.calendar.next ? `próximo ${st.calendar.next.title} · ${utc(st.calendar.next.time_utc)}` : 'sin eventos de EE. UU. de impacto alto esta semana.'}</div>
          {st.news.headlines.length > 0 && <ul class="tiny dim" style={{ margin: 0, paddingLeft: 16 }}>{st.news.headlines.slice(0, 3).map((h) => <li key={h.title}>{utc(h.time_utc, false)} · {h.source}: {h.title}</li>)}</ul>}
          {st.basis.some((b) => b.chainlink_basis_bps !== null) && <div class="tiny dim">Chainlink − Binance: {st.basis.filter((b) => b.chainlink_basis_bps !== null).map((b) => `${b.asset.toUpperCase()} ${num(b.chainlink_basis_bps!, 1)} pb`).join(' · ')}</div>}
        </div>
      </div>
    </Card>
  );
}

function Pretrained() {
  const toast = useToast();
  const [st, setSt] = useState<PretrainedStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => { call<PretrainedStatus>('pretrained.status').then(setSt).catch(() => {}); };
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []);
  if (!st) return null;
  const test = async () => {
    setBusy(true);
    try { await call('pretrained.labTest', { sample: 600 }); toast('Prueba con la historia lista.'); load(); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  };
  const lt = st.lab_test;
  const v = st.verdict;
  return (
    <Card title="Modelos avanzados (preentrenados)" sub="Chronos de Amazon, ya entrenado, como segunda opinión. Complemento opcional que corre sólo en tu equipo; POLY funciona igual sin él."
      right={<Badge tone={st.state === 'conectado' ? 'pos' : st.state === 'error' ? 'neg' : undefined}>{st.state === 'conectado' ? `conectado · ${st.model}${st.fake ? ' (prueba)' : ''}` : st.state === 'error' ? 'error' : 'no conectado'}</Badge>}>
      <div class="stack" style={{ gap: 10 }} data-testid="pretrained">
        {st.state !== 'conectado' && (
          <div class="small">
            Para activarlo: instala Python, ejecuta <b>instalar.bat</b> de la carpeta del complemento (descarga unos 300–500 MB una vez) y luego <b>iniciar.bat</b>, dejando esa ventana abierta. {st.error ? <span class="neg">Último error: {st.error}</span> : null}
          </div>
        )}
        <div class="row wrap" style={{ gap: 8 }}>
          <button class="btn sm" onClick={() => call('pretrained.openFolder').catch((e) => toast((e as Error).message, true))}><Icon name="folder" />Abrir carpeta del complemento</button>
          <button class="btn sm" disabled={busy || st.state !== 'conectado'} onClick={test}><Icon name="play" />Probar con la historia</button>
        </div>
        <div class="small"><b>¿Entra en el pronóstico?</b> <Badge tone={v.state === 'entra' ? 'pos' : v.state === 'apagado' ? 'neg' : undefined}>{v.state === 'entra' ? 'entra' : v.state === 'apagado' ? 'apagado' : 'sin datos'}</Badge> {v.text}</div>
        <div class="tiny dim">{st.live_rows} de {st.needed} momentos en vivo con su opinión y resultado oficial. Se decide de nuevo cada día.</div>
        {lt && (
          <div class="small">
            <b>Prueba con la historia ({lt.n} ventanas, {lt.model}):</b> aciertos base {pct(lt.base.accuracy, 1)} · preentrenado {pct(lt.pretrained.accuracy, 1)} · mejora z = {num(lt.gain_z, 1)}. {lt.text}
          </div>
        )}
      </div>
    </Card>
  );
}

export function Lab() {
  const toast = useToast();
  const [st, setSt] = useState<LabStatus | null>(null);
  const [runs, setRuns] = useState<LabRunSummary[]>([]);
  const [run, setRun] = useState<LabRunSummary | null>(null);
  const [sel, setSel] = useState(300);
  const [assets, setAssets] = useState<LabAsset[]>(['btc']);
  const [days, setDays] = useState(90);
  const [futures, setFutures] = useState(true);
  const [pmDays, setPmDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => {
    call<LabStatus>('lab.status').then((s) => {
      setSt(s);
      setError('');
      if (s.last_run && (!run || (s.last_run.created_at_utc > run.created_at_utc && run.id === runs[0]?.id))) setRun(s.last_run);
    }).catch((e) => setError((e as Error).message));
    call<LabRunSummary[]>('lab.runs', { limit: 20 }).then(setRuns).catch(() => {});
  };
  useEffect(load, []);
  const active = st && (st.job.state === 'descargando' || st.job.state === 'analizando');
  useEffect(() => {
    const t = setInterval(load, active ? 1000 : 5000);
    return () => clearInterval(t);
  }, [active, run?.id, runs[0]?.id]);

  const act = async (method: string, args?: unknown, msg?: string) => {
    setBusy(true);
    try {
      const r = await call<LabStatus | LabRunSummary>(method, args);
      if (method === 'lab.analyze') { setRun(r as LabRunSummary); toast('Análisis listo.'); }
      else if (msg) toast(msg);
      load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const exportRun = async (format: 'csv' | 'json') => {
    if (!run) return;
    try {
      const r = await call<{ path: string } | null>('lab.export', { id: run.id, format });
      if (r) toast(`Exportado: ${r.path}`);
    } catch (e) { toast((e as Error).message, true); }
  };

  const est = st ? days * assets.length * (st.estimate_mb_per_day.spot + (futures ? st.estimate_mb_per_day.futures : 0)) : 0;
  const daysOk = Number.isInteger(days) && days >= 14 && days <= 365;
  const cur = run?.checkpoints.find((c) => c.seconds_left === sel) ?? run?.checkpoints[0];

  return (
    <div class="stack" style={{ gap: 16 }}>
      <PageHeader title="Laboratorio" sub="¿Algún modelo predice las ventanas de 5 min mejor que el actual? Se prueba con historia pública de Binance, siempre en días que el modelo no vio." />
      {error && <Notice tone="neg">{error}</Notice>}
      <Collector />
      <Pretrained />
      {st?.data_mode === 'simulado' && <Notice tone="warn">Modo demostración: la historia es SIMULADA (no viene de Binance). Sirve para ver cómo funciona el Laboratorio, no dice nada del mercado real.</Notice>}

      <div class="grid" style={{ gridTemplateColumns: 'minmax(0, 1.1fr) minmax(300px, 1fr)', alignItems: 'start' }}>
        <Card title="Historia a usar" sub="Se descarga una vez; lo ya procesado no se vuelve a bajar.">
          <div class="stack" style={{ gap: 12 }}>
            <Field label="Monedas">
              <div class="row wrap" style={{ gap: 6 }}>
                {ASSETS.map(([a, l]) => (
                  <button key={a} class={`btn sm ${assets.includes(a) ? 'primary' : ''}`} onClick={() => setAssets(assets.includes(a) ? assets.filter((x) => x !== a) : [...assets, a])}>{l}</button>
                ))}
              </div>
            </Field>
            <Field label="Días hacia atrás (hasta ayer)" hint="Mínimo 14 para poder entrenar con unos días y probar con otros.">
              <div class="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                {DAY_CHIPS.map((d) => <button key={d} class={`btn sm ${days === d ? 'primary' : ''}`} onClick={() => setDays(d)}>{d}</button>)}
                <input class={`input ${daysOk ? '' : 'err'}`} style={{ width: 80, textAlign: 'right' }} inputMode="numeric" value={String(days)} onInput={(e) => setDays(Number((e.target as HTMLInputElement).value.replace(/[^0-9]/g, '')) || 0)} />
              </div>
            </Field>
            <label class="row" style={{ gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={futures} onChange={(e) => setFutures((e.target as HTMLInputElement).checked)} />
              <span class="small">Incluir futuros (diferencia con el contado y flujo en futuros)</span>
            </label>
            <Field label="Días con precios REALES de Polymarket" hint="Para compararse con el mercado de verdad. Son 2 consultas por ventana (~576 por día y moneda): 7 días tardan unos minutos.">
              <div class="row wrap" style={{ gap: 6 }}>
                {[0, 3, 7, 14, 30].map((d) => <button key={d} class={`btn sm ${pmDays === d ? 'primary' : ''}`} onClick={() => setPmDays(d)}>{d}</button>)}
              </div>
            </Field>
            <div class="tiny dim">
              Descarga aproximada: <b>{num(est, 0)} MB</b> ({days} días × {assets.length} moneda{assets.length === 1 ? '' : 's'}). Las velas se procesan y se borran; sólo se guardan las filas de aprendizaje.
            </div>
            <div class="row wrap" style={{ gap: 8 }}>
              <button class="btn primary" data-testid="lab-start" disabled={busy || !!active || !assets.length || !daysOk} onClick={() => act('lab.start', { assets, days, futures, pm_days: Math.min(pmDays, days) }, 'Empezó la descarga. Puedes seguir usando POLY.')}>
                <Icon name="download" />Descargar y analizar
              </button>
              {active && <button class="btn" onClick={() => act('lab.cancel', undefined, 'Se cancelará al terminar el archivo en curso.')}>Cancelar</button>}
              <button class="btn" disabled={busy || !!active || !st?.stored.some((s) => s.days)} onClick={() => act('lab.analyze', { assets: assets.length ? assets : undefined })}>
                <Icon name="refresh" />Volver a analizar lo guardado
              </button>
            </div>
          </div>
        </Card>

        <Card title="Estado" right={st && <Badge tone={st.job.state === 'error' ? 'neg' : st.job.state === 'listo' ? 'pos' : 'acc'}>{STATE_LABEL[st.job.state]}</Badge>}>
          {!st ? <div class="tiny dim">Cargando…</div> : (
            <div class="stack" style={{ gap: 10 }} data-testid="lab-status">
              {st.job.total > 0 && (
                <div>
                  <div class="probbar" style={{ height: 8 }}><div class="progress-fill" style={{ width: `${(st.job.done / st.job.total) * 100}%`, height: '100%', borderRadius: 6, background: 'var(--accent)' }} /></div>
                  <div class="tiny dim mt">{st.job.done} de {st.job.total} archivos · {num(st.job.bytes_downloaded / 1048576, 1)} MB descargados{st.job.current ? ` · ahora: ${st.job.current}` : ''}</div>
                </div>
              )}
              {st.job.message && <div class={`small ${st.job.state === 'error' ? 'neg' : ''}`}>{st.job.message}</div>}
              {st.job.skipped.length > 0 && <div class="tiny dim">Omitidos: {st.job.skipped.slice(-5).map((s) => `${s.asset.toUpperCase()} ${s.day} (${s.reason})`).join('; ')}{st.job.skipped.length > 5 ? ` y ${st.job.skipped.length - 5} más` : ''}.</div>}
              <table class="tbl">
                <thead><tr><th>Moneda</th><th class="num">Días guardados</th><th>Desde</th><th>Hasta</th></tr></thead>
                <tbody>{st.stored.map((s) => <tr key={s.asset}><td>{s.asset.toUpperCase()}</td><td class="num">{s.days}</td><td>{s.first_day ?? '—'}</td><td>{s.last_day ?? '—'}</td></tr>)}</tbody>
              </table>
              <div class="row between">
                <span class="tiny dim">Ocupa {num(st.store_bytes / 1048576, 1)} MB en tu carpeta de datos.</span>
                <button class="btn sm" disabled={!!active || !st.store_bytes} onClick={() => confirm('¿Borrar la historia procesada? Los análisis guardados se conservan.') && act('lab.clear', undefined, 'Historia borrada.')}>Borrar historia</button>
              </div>
            </div>
          )}
        </Card>
      </div>

      {!run ? (
        <Card title="Resultado"><Empty icon="backtest" title="Todavía no hay análisis">Elige monedas y días y pulsa «Descargar y analizar». Con 90 días de BTC tarda unos minutos.</Empty></Card>
      ) : (
        <Card
          title={<span>Resultado · {run.first_day} a {run.last_day} · {run.assets.map((a) => a.toUpperCase()).join(', ')}</span>}
          sub={`Analizado ${utc(run.created_at_utc)} · ${run.days} días en ${run.folds} tramos (entrena con los anteriores, prueba con el siguiente)`}
          right={<div class="row" style={{ gap: 6 }}><button class="btn sm" onClick={() => exportRun('csv')}><Icon name="export" />CSV</button><button class="btn sm" onClick={() => exportRun('json')}><Icon name="export" />JSON</button></div>}
        >
          <div class="row" style={{ gap: 10, alignItems: 'center' }} data-testid="lab-verdict">
            <Badge tone={VERDICT[run.verdict]!.tone}>{VERDICT[run.verdict]!.label}</Badge>
            <span class="small">{run.verdict_text}</span>
          </div>
          <div class="mt"><CheckpointTable run={run} sel={cur?.seconds_left ?? 300} onSel={setSel} /></div>
          {cur && <Detail c={cur} />}
          <ul class="tiny dim mt">{run.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Card>
      )}

      {runs.length > 1 && (
        <Card title="Análisis anteriores">
          <table class="tbl">
            <thead><tr><th>Fecha</th><th>Monedas</th><th>Días</th><th>Veredicto</th><th /></tr></thead>
            <tbody>{runs.map((r) => (
              <tr key={r.id} class={run?.id === r.id ? 'sel' : ''}>
                <td>{utc(r.created_at_utc)}</td><td>{r.assets.map((a) => a.toUpperCase()).join(', ')}</td><td>{r.first_day} a {r.last_day}</td>
                <td><Badge tone={VERDICT[r.verdict]!.tone}>{r.verdict}</Badge></td>
                <td><button class="btn sm" onClick={() => setRun(r)}>Ver</button></td>
              </tr>
            ))}</tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
