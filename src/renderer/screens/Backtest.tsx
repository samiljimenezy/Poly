import { useEffect, useState } from 'preact/hooks';
import { call } from '../api';
import { num, pct, price, usd, utc } from '../format';
import type { BacktestReport, Strategy } from '../../backtest/engine';
import { Badge, Card, Empty, Field, Icon, LineChart, Loading, Notice, PageHeader, Reliability, Seg, SignTag, useAsync, useToast, Money } from '../ui';

interface DatasetRow { id: string; name: string; source: string; content_hash: string; market_count: number; created_at_utc: string }
interface RunRow { id: string; dataset_id: string; created_at_utc: string; summary: { strategy_version: string; result_hash: string; sample_count: number; excluded_count: number; engine_version: string; app_version: string } }


export function Backtest() {
  const toast = useToast();
  const ds = useAsync(() => call<DatasetRow[]>('bt.datasets'), []);
  const runs = useAsync(() => call<RunRow[]>('bt.runs'), []);
  const [dsId, setDsId] = useState('');
  const [st, setSt] = useState<Strategy | null>(null);
  const [report, setReport] = useState<{ id: string; report: BacktestReport } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [mode, setMode] = useState<'updown' | 'general'>('updown');
  const isoLocal = (d: Date) => d.toISOString().slice(0, 16);
  const [ud, setUd] = useState({ asset: 'btc', interval: '15m', from: isoLocal(new Date(Date.now() - 2 * 86400000)), to: isoLocal(new Date()), max: 192, ref: true });
  const [build, setBuild] = useState({ name: '', from: '', to: '', limit: 60 });
  const [repro, setRepro] = useState<{ identical: boolean; original_hash: string; new_hash: string } | null>(null);

  useEffect(() => { call<Strategy>('bt.defaultModelStrategy').then(setSt); return window.poly.onProgress((p) => p.task === 'dataset' && setProgress(p)); }, []);
  useEffect(() => { if (!dsId && ds.data?.[0]) setDsId(ds.data[0].id); }, [ds.data]);
  if (!st) return <Loading />;
  const set = (p: Partial<Strategy>) => setSt({ ...st, ...p });

  const after = async (r: { id: string; market_count: number; skipped: unknown[] }) => {
    toast(`Dataset creado: ${r.market_count} mercados (${r.skipped.length} omitidos)`);
    setDsId(r.id);
    ds.reload();
  };
  const doBuildUd = async () => {
    setBusy('ud');
    setProgress(null);
    try {
      await after(await call('ud.build', { asset: ud.asset, interval: ud.interval, from_utc: new Date(ud.from + ':00Z').toISOString(), to_utc: new Date(ud.to + ':00Z').toISOString(), max_windows: ud.max, with_reference: ud.ref }));
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(null); setProgress(null); }
  };
  const doBuild = async (simulated: boolean) => {
    setBusy(simulated ? 'demo' : 'api');
    setProgress(null);
    try {
      await after(await call('bt.build', {
        name: simulated ? 'Demostración (SIMULADO)' : build.name || `API ${new Date().toISOString().slice(0, 10)}`,
        limit: simulated ? 48 : build.limit, simulated,
        end_date_min: build.from ? new Date(build.from + 'T00:00:00Z').toISOString() : undefined,
        end_date_max: build.to ? new Date(build.to + 'T23:59:59Z').toISOString() : undefined,
      }));
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(null); setProgress(null); }
  };
  const run = async () => {
    setBusy('run');
    setRepro(null);
    try {
      const r = await call<{ id: string; report: BacktestReport }>('bt.run', { dataset_id: dsId, strategy: st });
      setReport(r);
      runs.reload();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(null); }
  };
  const open = async (id: string) => {
    const r = await call<{ id: string; report: BacktestReport; strategy: Strategy; dataset_id: string }>('bt.getRun', { id });
    setReport({ id: r.id, report: r.report });
    setSt(r.strategy);
    setDsId(r.dataset_id);
    setRepro(null);
  };
  const reproduce = async (id: string) => setRepro(await call('bt.reproduce', { id }));
  const template = async (kind: 'model' | 'updown' | 'general') => setSt(await call<Strategy>(kind === 'model' ? 'bt.defaultModelStrategy' : kind === 'updown' ? 'bt.defaultUpDownStrategy' : 'bt.defaultStrategy'));

  const sig = st.signal;
  const dec = st.decision;
  const decValue = dec.rule === 'hours_before_close' ? dec.hours : dec.seconds;
  const n = (e: Event) => Number((e.target as HTMLInputElement).value);
  const current = ds.data?.find((d) => d.id === dsId);
  return (
    <>
      <PageHeader title="Backtesting" sub="Estrategias definidas antes de evaluar, sin información futura y con supuestos explícitos. Ideal para ventanas Up/Down." />

      <div class="grid" style={{ gridTemplateColumns: '400px minmax(0,1fr)', alignItems: 'start' }}>
        <div class="stack">
          <Card title="1 · Dataset" right={<Seg value={mode} options={[['updown', 'Up/Down'], ['general', 'General']]} onChange={setMode} />}>
            <div class="stack">
              {ds.data && ds.data.length > 0 ? (
                <Field label="Dataset para ejecutar">
                  <select class="input" value={dsId} onChange={(e) => setDsId((e.target as HTMLSelectElement).value)}>
                    {ds.data.map((d) => <option key={d.id} value={d.id}>{d.source === 'fixture-simulado' ? '[SIMULADO] ' : ''}{d.name} · {d.market_count}</option>)}
                  </select>
                </Field>
              ) : <Notice>No hay datasets todavía.</Notice>}
              {current && <div class="tiny dim mono">hash {current.content_hash.slice(0, 16)} · {utc(current.created_at_utc)}</div>}
              {mode === 'updown' ? (
                <>
                  <div class="grid g2">
                    <Field label="Activo"><Seg value={ud.asset} options={[['btc', 'BTC'], ['eth', 'ETH'], ['sol', 'SOL'], ['xrp', 'XRP']]} onChange={(v) => setUd({ ...ud, asset: v })} /></Field>
                    <Field label="Ventana"><Seg value={ud.interval} options={[['5m', '5 min'], ['15m', '15 min']]} onChange={(v) => setUd({ ...ud, interval: v })} /></Field>
                  </div>
                  <div class="grid g2">
                    <Field label="Desde (UTC)"><input class="input" type="datetime-local" value={ud.from} onChange={(e) => setUd({ ...ud, from: (e.target as HTMLInputElement).value })} /></Field>
                    <Field label="Hasta (UTC)"><input class="input" type="datetime-local" value={ud.to} onChange={(e) => setUd({ ...ud, to: (e.target as HTMLInputElement).value })} /></Field>
                  </div>
                  <div class="grid g2">
                    <Field label="Máx. ventanas"><input class="input" type="number" min="1" max="1000" value={ud.max} onInput={(e) => setUd({ ...ud, max: n(e) })} /></Field>
                    <Field label="Subyacente"><label class="check small" style={{ height: 36 }}><input type="checkbox" checked={ud.ref} onChange={(e) => setUd({ ...ud, ref: (e.target as HTMLInputElement).checked })} />Velas 1 min (Binance)</label></Field>
                  </div>
                  <button class="btn primary" disabled={!!busy} onClick={doBuildUd}>{busy === 'ud' ? <span class="spinner" /> : <Icon name="download" />}Construir dataset Up/Down</button>
                  <div class="tiny dim">≈3 peticiones por ventana (evento + histórico de Up y de Down). 1 min de detalle sólo en los últimos 7 días (retención documentada); más antiguo: 5 min.</div>
                </>
              ) : (
                <>
                  <div class="grid g2">
                    <Field label="Cierre desde"><input class="input" type="date" value={build.from} onChange={(e) => setBuild({ ...build, from: (e.target as HTMLInputElement).value })} /></Field>
                    <Field label="Cierre hasta"><input class="input" type="date" value={build.to} onChange={(e) => setBuild({ ...build, to: (e.target as HTMLInputElement).value })} /></Field>
                  </div>
                  <div class="grid g2">
                    <Field label="Nombre"><input class="input" value={build.name} onInput={(e) => setBuild({ ...build, name: (e.target as HTMLInputElement).value })} /></Field>
                    <Field label="Máx. mercados"><input class="input" type="number" min="1" max="300" value={build.limit} onInput={(e) => setBuild({ ...build, limit: n(e) })} /></Field>
                  </div>
                  <div class="row wrap">
                    <button class="btn" disabled={!!busy} onClick={() => doBuild(false)}>{busy === 'api' ? <span class="spinner" /> : <Icon name="download" />}Construir desde la API</button>
                    <button class="btn ghost" disabled={!!busy} onClick={() => doBuild(true)}>{busy === 'demo' ? <span class="spinner" /> : null}Dataset de demostración</button>
                  </div>
                </>
              )}
              {progress && <div class="small muted">Descargando {progress.done}/{progress.total}…</div>}
            </div>
          </Card>

          <Card title="2 · Estrategia" sub="se fija antes de ver resultados">
            <div class="stack">
              <div class="row wrap"><span class="tiny dim">Plantillas:</span><button class="btn sm" onClick={() => template('model')}>⚡ Modelo POLY</button><button class="btn sm ghost" onClick={() => template('updown')}>Movimiento</button><button class="btn sm ghost" onClick={() => template('general')}>General</button></div>
              <div class="grid g2">
                <Field label="Nombre"><input class="input" value={st.name} onInput={(e) => set({ name: (e.target as HTMLInputElement).value })} /></Field>
                <Field label="Versión"><input class="input" value={st.version} onInput={(e) => set({ version: (e.target as HTMLInputElement).value })} /></Field>
              </div>
              <Field label="Instante de decisión" hint="Sólo se usan datos disponibles hasta ese instante. En Up/Down usa múltiplos de 60 s: el histórico del mercado tiene un precio por minuto.">
                <div class="row">
                  <select class="input" style={{ flex: 1.4 }} value={dec.rule} onChange={(e) => {
                    const r = (e.target as HTMLSelectElement).value as Strategy['decision']['rule'];
                    set({ decision: r === 'hours_before_close' ? { rule: r, hours: 72 } : { rule: r, seconds: r === 'seconds_before_close' ? 120 : 180 } });
                  }}>
                    <option value="seconds_before_close">segundos antes del cierre</option>
                    <option value="seconds_after_start">segundos tras el inicio</option>
                    <option value="hours_before_close">horas antes del cierre</option>
                  </select>
                  <input class="input" style={{ flex: 0.6 }} type="number" min="1" value={decValue} onInput={(e) => set({ decision: dec.rule === 'hours_before_close' ? { rule: dec.rule, hours: n(e) } : { rule: dec.rule, seconds: Math.round(n(e)) } })} />
                </div>
              </Field>
              <Field label="Señal">
                <Seg value={sig.kind} options={[['model', 'Modelo POLY'], ['underlying_move', 'Movimiento'], ['price_band', 'Banda'], ['momentum', 'Momentum']]} onChange={(k) => set({ signal:
                  k === 'model' ? { kind: 'model', min_edge: 0.03, ptb_policy: 'official_only' }
                  : k === 'underlying_move' ? { kind: 'underlying_move', direction: 'follow', min_move_bps: 5, max_entry_price: 0.85, ptb_policy: 'official_only' }
                  : k === 'price_band' ? { kind: 'price_band', outcome: 'YES', min_price: 0.2, max_price: 0.45 } : { kind: 'momentum', outcome: 'YES', lookback_hours: 0.05, min_change: 0.05 } })} />
              </Field>
              {sig.kind === 'model' && (
                <>
                  <Notice>El modelo estima P(Up) con el movimiento frente al price to beat, el tiempo restante y la volatilidad de la última hora (los mismos cálculos que la pantalla Up/Down) y opera sólo si la ventaja tras comisión supera el mínimo.</Notice>
                  <div class="grid g2">
                    <Field label="Ventaja mínima (¢/part.)"><input class="input" type="number" step="0.5" min="0" value={Math.round(sig.min_edge * 1000) / 10} onInput={(e) => set({ signal: { ...sig, min_edge: n(e) / 100 } })} /></Field>
                    <Field label="Price to beat"><Seg value={sig.ptb_policy} options={[['official_only', 'Oficial'], ['allow_proxy', '+ aprox.']]} onChange={(p) => set({ signal: { ...sig, ptb_policy: p } })} /></Field>
                  </div>
                </>
              )}
              {sig.kind === 'underlying_move' && (
                <>
                  <Field label="Dirección" hint="Seguir: si el subyacente va por encima del price to beat, comprar Up (y al revés). Contraria: lo opuesto.">
                    <Seg value={sig.direction} options={[['follow', 'Seguir movimiento'], ['fade', 'Contraria']]} onChange={(d) => set({ signal: { ...sig, direction: d } })} />
                  </Field>
                  <div class="grid g2">
                    <Field label="Movimiento mín. (pb)" hint="1 pb = 0,01 %"><input class="input" type="number" step="0.5" min="0" value={sig.min_move_bps} onInput={(e) => set({ signal: { ...sig, min_move_bps: n(e) } })} /></Field>
                    <Field label="Precio máx. de entrada"><input class="input" type="number" step="0.01" value={sig.max_entry_price} onInput={(e) => set({ signal: { ...sig, max_entry_price: n(e) } })} /></Field>
                  </div>
                  <Field label="Price to beat"><Seg value={sig.ptb_policy} options={[['official_only', 'Sólo oficial'], ['allow_proxy', 'Permitir aproximado']]} onChange={(p) => set({ signal: { ...sig, ptb_policy: p } })} /></Field>
                </>
              )}
              {sig.kind === 'price_band' && (
                <>
                  <Field label="Resultado"><Seg value={sig.outcome} options={[['YES', 'YES / Up'], ['NO', 'NO / Down'], ['favorite', 'Favorito'], ['underdog', 'Menos probable']]} onChange={(o) => set({ signal: { ...sig, outcome: o } })} /></Field>
                  <div class="grid g2">
                    <Field label="Precio mín."><input class="input" type="number" step="0.01" value={sig.min_price} onInput={(e) => set({ signal: { ...sig, min_price: n(e) } })} /></Field>
                    <Field label="Precio máx."><input class="input" type="number" step="0.01" value={sig.max_price} onInput={(e) => set({ signal: { ...sig, max_price: n(e) } })} /></Field>
                  </div>
                </>
              )}
              {sig.kind === 'momentum' && (
                <>
                  <Field label="Resultado"><Seg value={sig.outcome} options={[['YES', 'YES / Up'], ['NO', 'NO / Down']]} onChange={(o) => set({ signal: { ...sig, outcome: o } })} /></Field>
                  <div class="grid g2">
                    <Field label="Ventana (min)"><input class="input" type="number" min="1" value={Math.round(sig.lookback_hours * 60)} onInput={(e) => set({ signal: { ...sig, lookback_hours: n(e) / 60 } })} /></Field>
                    <Field label="Subida mín. del precio"><input class="input" type="number" step="0.01" value={sig.min_change} onInput={(e) => set({ signal: { ...sig, min_change: n(e) } })} /></Field>
                  </div>
                </>
              )}
              <div class="grid g3">
                <Field label="Importe"><input class="input" value={st.sizing.stake} onInput={(e) => set({ sizing: { stake: (e.target as HTMLInputElement).value } })} /></Field>
                <Field label="Tasa comisión" hint="Cripto: 0,07 (docs)"><input class="input" value={st.costs.fee_rate} onInput={(e) => set({ costs: { ...st.costs, fee_rate: (e.target as HTMLInputElement).value } })} /></Field>
                <Field label="Deslizamiento"><input class="input" value={st.costs.slippage} onInput={(e) => set({ costs: { ...st.costs, slippage: (e.target as HTMLInputElement).value } })} /></Field>
              </div>
              <div class="grid g2">
                <Field label="Evaluación desde (UTC)" hint="Decisiones anteriores = desarrollo"><input class="input" type="datetime-local" value={st.split.evaluation_start_utc.slice(0, 16)} onChange={(e) => set({ split: { evaluation_start_utc: new Date((e.target as HTMLInputElement).value + ':00Z').toISOString() } })} /></Field>
                <Field label="Semilla"><input class="input" type="number" value={st.seed} onInput={(e) => set({ seed: Math.floor(n(e)) })} /></Field>
              </div>
              <div class="grid g2">
                <Field label="Mín. puntos previos"><input class="input" type="number" min="1" value={st.universe.min_points_before_decision} onInput={(e) => set({ universe: { ...st.universe, min_points_before_decision: n(e) } })} /></Field>
                <Field label="Antigüedad máx. (min)"><input class="input" type="number" min="1" value={Math.round(st.universe.max_staleness_hours * 60)} onInput={(e) => set({ universe: { ...st.universe, max_staleness_hours: n(e) / 60 } })} /></Field>
              </div>
              <div class="card flat" style={{ padding: 12, borderColor: 'var(--accent-line)' }}>
                <div class="lbl mb">Dinero ficticio (capital)</div>
                <div class="grid g2">
                  <Field label="Capital inicial (USDC)"><input class="input" value={st.capital?.initial ?? '1000'} onInput={(e) => set({ capital: { initial: (e.target as HTMLInputElement).value, mode: st.capital?.mode ?? 'fixed', percent: st.capital?.percent ?? 2 } })} /></Field>
                  <Field label="Tamaño por operación"><Seg value={st.capital?.mode ?? 'fixed'} options={[['fixed', 'Fijo'], ['percent', '% capital']]} onChange={(m) => set({ capital: { initial: st.capital?.initial ?? '1000', mode: m, percent: st.capital?.percent ?? 2 } })} /></Field>
                </div>
                {st.capital?.mode === 'percent' && <Field label="% del capital por operación"><input class="input" type="number" min="0.1" max="100" step="0.5" value={st.capital.percent} onInput={(e) => set({ capital: { ...st.capital!, percent: n(e) } })} /></Field>}
                <div class="tiny dim mt">{st.capital?.mode === 'percent' ? 'El importe se recalcula con el capital de cada momento (sólo cuenta lo ya cobrado).' : `Cada operación usa el importe fijo (${st.sizing.stake} USDC); si no hay saldo, se salta.`}</div>
              </div>
              <label class="check small"><input type="checkbox" checked={st.universe.exclude_extreme_prices} onChange={(e) => set({ universe: { ...st.universe, exclude_extreme_prices: (e.target as HTMLInputElement).checked } })} />Excluir precios ≤ 0,02 o ≥ 0,98</label>
              <button class="btn primary" disabled={!dsId || !!busy} onClick={run}>{busy === 'run' ? <span class="spinner" /> : <Icon name="play" />}Ejecutar backtest</button>
            </div>
          </Card>

          <Card title="Corridas guardadas" sub={`${runs.data?.length ?? 0}`}>
            {!runs.data?.length ? <div class="small muted">Aún no hay corridas.</div> : (
              <div class="stack" style={{ gap: 6 }}>
                {runs.data.slice(0, 12).map((r) => (
                  <div key={r.id} class="row between small">
                    <a onClick={() => open(r.id)}>{r.summary.strategy_version}</a>
                    <span class="dim">N={r.summary.sample_count} · {utc(r.created_at_utc, false)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div class="stack">
          {!report ? <Card><Empty icon="backtest" title="Sin reporte">Construye un dataset Up/Down (o usa el de demostración), define la estrategia y ejecútala.</Empty></Card> : <Report r={report.report} id={report.id} onReproduce={reproduce} repro={repro} />}
        </div>
      </div>
    </>
  );
}

function SegMetrics({ title, m }: { title: string; m: BacktestReport['segments']['total'] }) {
  return (
    <Card>
      <div class="kpi">
        <div class="label">{title} <Badge>N={m.n}</Badge></div>
        <div class={`value ${Number(m.pnl) > 0 ? 'pos' : Number(m.pnl) < 0 ? 'neg' : ''}`}><SignTag v={m.pnl} /> <Money v={m.pnl} sign /></div>
        <div class="mini">
          <div><span>ROI</span><b>{m.roi === null ? '—' : pct(m.roi, 1, true)}</b></div>
          <div><span>Acierto</span><b>{m.hit_rate === null ? '—' : pct(m.hit_rate, 0)}</b></div>
          <div><span>Drawdown máx.</span><b>{usd(m.max_drawdown)}</b></div>
          <div><span>Brier precio</span><b>{m.brier_entry_price === null ? '—' : num(m.brier_entry_price, 3)}</b></div>
        </div>
      </div>
    </Card>
  );
}

function Report({ r, id, onReproduce, repro }: { r: BacktestReport; id: string; onReproduce: (id: string) => void; repro: { identical: boolean; original_hash: string; new_hash: string } | null }) {
  const c = r.coverage;
  return (
    <>
      <Card>
        <div class="row between wrap">
          <div class="row wrap">
            <Badge tone="warn">APROXIMADO</Badge>
            {r.dataset_source === 'fixture-simulado' && <Badge tone="warn">DATASET SIMULADO</Badge>}
            <span class="small muted">{r.dataset_name}</span>
          </div>
          <div class="row">
            <button class="btn sm" onClick={() => onReproduce(id)}><Icon name="refresh" />Reproducir corrida</button>
            {repro && (repro.identical ? <Badge tone="pos">✓ idéntica</Badge> : <Badge tone="neg">✗ distinta</Badge>)}
          </div>
        </div>
        <div class="tiny dim mono mt">motor {r.engine_version} · estrategia #{r.strategy_hash.slice(0, 12)} · dataset #{r.dataset_hash.slice(0, 12)} · semilla {r.seed} · resultado #{r.result_hash.slice(0, 16)}</div>
      </Card>
      <div class="stack" style={{ gap: 8 }}>{r.warnings.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}</div>

      <div class="grid g3">
        <SegMetrics title="Total" m={r.segments.total} />
        <SegMetrics title="Desarrollo" m={r.segments.desarrollo} />
        <SegMetrics title="Evaluación" m={r.segments.evaluacion} />
      </div>

      {r.capital && (
        <Card class="neon-frame" title="Dinero ficticio · resultado de la cuenta" sub={r.capital.mode === 'percent' ? `${r.capital.percent} % del capital por operación` : 'importe fijo por operación'}>
          <div class="grid g4">
            <div class="outcome-card"><span class="tiny dim">Capital inicial</span><b style={{ fontSize: 20 }}>{usd(r.capital.initial)}</b><span class="tiny dim">{r.capital.taken} operaciones · {r.capital.skipped_insufficient} sin saldo</span></div>
            <div class="outcome-card"><span class="tiny dim">Capital final</span><b class="balance" style={{ fontSize: 26 }}>{usd(r.capital.final)}</b><span class="tiny dim">mínimo {usd(r.capital.min_balance)}</span></div>
            <div class="outcome-card"><span class="tiny dim">Ganancia</span><b style={{ fontSize: 20 }} class={Number(r.capital.pnl) > 0 ? 'pos' : Number(r.capital.pnl) < 0 ? 'neg' : ''}><SignTag v={r.capital.pnl} /> {usd(r.capital.pnl, true)}</b><span class="tiny dim">{pct(r.capital.roi, 1, true)} sobre el capital</span></div>
            <div class="outcome-card"><span class="tiny dim">Peor caída</span><b style={{ fontSize: 20 }} class="neg">▼ {usd(r.capital.max_drawdown)}</b><span class="tiny dim">{pct(r.capital.max_drawdown_pct, 1)} desde el máximo</span></div>
          </div>
          <div class="mt">
            <LineChart height={180} yFmt={(v) => v.toFixed(0)} series={[{ name: 'Capital (USDC ficticios)', color: 'var(--accent)', points: r.capital.equity.map((e) => ({ x: Date.parse(e.t) / 1000, y: Number(e.equity) })) }]} />
          </div>
        </Card>
      )}

      {r.model_eval && (
        <Card title="Calidad de la predicción del modelo" sub={`${r.model_eval.model_version} · N=${r.model_eval.n} ventanas (opere o no)`}>
          <div class="grid g4">
            <div class="outcome-card"><span class="tiny dim">Acierto de dirección</span><b style={{ fontSize: 20 }}>{r.model_eval.accuracy_model === null ? '—' : pct(r.model_eval.accuracy_model, 1)}</b><span class="tiny dim">mercado {r.model_eval.accuracy_market === null ? '—' : pct(r.model_eval.accuracy_market, 1)}</span></div>
            <div class="outcome-card"><span class="tiny dim">Brier modelo</span><b style={{ fontSize: 20 }} class={r.model_eval.brier_model !== null && r.model_eval.brier_market !== null ? (r.model_eval.brier_model < r.model_eval.brier_market ? 'pos' : 'neg') : ''}>{r.model_eval.brier_model === null ? '—' : num(r.model_eval.brier_model, 4)}</b><span class="tiny dim">mercado {r.model_eval.brier_market === null ? '—' : num(r.model_eval.brier_market, 4)}</span></div>
            <div class="span2 small muted" style={{ alignSelf: 'center' }}>{r.model_eval.note}</div>
          </div>
          {r.model_eval.calibration.n > 0 && <div class="row mt" style={{ justifyContent: 'center' }}><Reliability buckets={r.model_eval.calibration.buckets} /></div>}
        </Card>
      )}

      <div class="grid g3">
        <Card title="P&L acumulado" class="span2" sub="ordenado por resolución">
          <LineChart height={200} yFmt={(v) => v.toFixed(0)} series={[{ name: 'P&L acumulado (USDC)', color: 'var(--accent)', points: [{ x: r.equity[0] ? Date.parse(r.equity[0].t) / 1000 - 1 : 0, y: 0 }, ...r.equity.map((e) => ({ x: Date.parse(e.t) / 1000, y: Number(e.cum_pnl) }))] }]} />
        </Card>
        <Card title="Cobertura">
          <dl class="kv">
            <dt>Mercados en dataset</dt><dd>{c.markets_total}</dd>
            <dt>En universo</dt><dd>{c.in_universe}</dd>
            <dt>Operados</dt><dd>{c.traded}</dd>
            <dt>Sin señal</dt><dd>{c.no_signal}</dd>
            <dt>Excluidos</dt><dd>{c.excluded}</dd>
            <dt>Puntos futuros ocultados</dt><dd>{c.hidden_future_points}</dd>
            <dt>Período</dt><dd class="small">{c.period_from_utc ? `${c.period_from_utc.slice(0, 10)} → ${c.period_to_utc?.slice(0, 10)}` : '—'}</dd>
          </dl>
          {Object.keys(c.excluded_by_reason).length > 0 && (
            <div class="stack mt" style={{ gap: 4 }}>
              <span class="lbl">Excluidos por motivo</span>
              {Object.entries(c.excluded_by_reason).map(([k, v]) => <div key={k} class="row between small"><span>{k}</span><b>{v}</b></div>)}
            </div>
          )}
        </Card>
      </div>

      <div class="grid g2">
        <Card title="Referencias simples" sub="mismo instante y costes">
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Referencia</th><th class="num">N</th><th class="num">P&L</th><th class="num">ROI</th></tr></thead>
              <tbody>
                <tr><td><b>Estrategia</b></td><td class="num">{r.segments.total.n}</td><td class="num">{usd(r.segments.total.pnl, true)}</td><td class="num">{r.segments.total.roi === null ? '—' : pct(r.segments.total.roi, 1, true)}</td></tr>
                {r.benchmarks.map((b) => <tr key={b.name} title={b.description}><td>{b.name}</td><td class="num">{b.metrics.n}</td><td class="num">{usd(b.metrics.pnl, true)}</td><td class="num">{b.metrics.roi === null ? '—' : pct(b.metrics.roi, 1, true)}</td></tr>)}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Sensibilidad" sub="P&L total según comisión × deslizamiento">
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Comisión</th>{[...new Set(r.sensitivity.map((s) => s.slippage))].map((s) => <th key={s} class="num">desl. {s}</th>)}</tr></thead>
              <tbody>
                {['0', '1', '2'].map((fm) => (
                  <tr key={fm}><td>×{fm}</td>{r.sensitivity.filter((s) => s.fee_multiplier === fm).map((s) => <td key={s.slippage} class={`num ${Number(s.pnl) >= 0 ? 'pos' : 'neg'}`}>{Number(s.pnl) >= 0 ? '▲' : '▼'} {num(s.pnl, 0)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card title="Operaciones simuladas" sub={`${r.trades.length}`}>
        {r.trades.length === 0 ? <Empty title="Ninguna operación" >La señal no se activó o todos los mercados fueron excluidos.</Empty> : (
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Mercado</th><th>Segmento</th><th>Decisión</th><th>Dato usado hasta</th><th>Resultado</th><th class="num">Precio obs.</th><th class="num">Entrada</th><th class="num">Coste</th><th>Resolución</th><th class="num">P&L</th></tr></thead>
              <tbody>
                {r.trades.map((t) => (
                  <tr key={t.market_id}>
                    <td class="q small">{t.question}</td>
                    <td><Badge tone={t.segment === 'evaluacion' ? 'acc' : undefined}>{t.segment}</Badge></td>
                    <td class="nowrap small">{t.decision_at_utc.slice(0, 16).replace('T', ' ')}</td>
                    <td class="nowrap small dim">{t.data_used_until_utc.slice(0, 16).replace('T', ' ')}</td>
                    <td>{t.outcome_label}</td>
                    <td class="num">{price(t.observed_price)}</td>
                    <td class="num">{price(t.entry_price)}</td>
                    <td class="num">{usd(t.cost)}</td>
                    <td><Badge tone={t.resolution === 'gana' ? 'pos' : t.resolution === 'pierde' ? 'neg' : undefined}>{t.resolution}</Badge></td>
                    <td class="num"><SignTag v={t.pnl} /> {usd(t.pnl, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Limitaciones declaradas">
        <ul class="small muted" style={{ margin: 0, paddingLeft: 18 }}>{r.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </Card>
    </>
  );
}
