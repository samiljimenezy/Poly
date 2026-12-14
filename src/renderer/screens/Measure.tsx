import { useEffect, useState } from 'preact/hooks';
import type { Outcome } from '../../analytics/measure';
import type { AutoConfig } from '../../services/forward';
import type { MeasureReport, MeasureRun } from '../../services/measure';
import { call } from '../api';
import { num, pct, utc } from '../format';
import { Badge, Card, Empty, Icon, Loading, Notice, PageHeader, Seg, useToast } from '../ui';

const PAIRS = ['btc:5m', 'eth:5m', 'sol:5m', 'xrp:5m', 'btc:15m', 'eth:15m', 'sol:15m', 'xrp:15m'];
const pairLabel = (p: string) => { const [a, i] = p.split(':'); return `${a!.toUpperCase()} ${i!.replace('m', ' min')}`; };
const p1 = (v: number | null, sign = false) => (v === null ? '—' : pct(v, 1, sign));
const cents = (v: number) => `${num(v * 100, 1)} ¢`;

function OutcomeRow({ label, o }: { label: string; o: Outcome }) {
  return (
    <tr>
      <td>{label}</td>
      <td class="num">{o.signals}</td>
      <td class="num">{o.n}</td>
      <td class="num">{p1(o.hit_rate)}</td>
      <td class="num">{p1(o.breakeven)}</td>
      <td class="num">{p1(o.roi_instant, true)}</td>
      <td class="num"><b>{p1(o.roi, true)}</b></td>
      <td class="num">{o.roi_ci === null || o.roi === null ? '—' : `${pct(o.roi - o.roi_ci, 1, true)} a ${pct(o.roi + o.roi_ci, 1, true)}`}</td>
    </tr>
  );
}

function OutcomeTable({ first, rows }: { first: string; rows: { label: string; o: Outcome }[] }) {
  return (
    <div class="tbl-wrap">
      <table class="tbl">
        <thead><tr>
          <th>{first}</th>
          <th class="num" title="Veces que quiso comprar y había oferta suficiente">Señales</th>
          <th class="num" title="Seguía siendo posible comprar tras la demora">Compras</th>
          <th class="num">Acertó</th>
          <th class="num" title="Acierto mínimo para no perder a los precios pagados, con comisión">Necesitaba</th>
          <th class="num">Ganancia sin demora</th>
          <th class="num">Ganancia con demora</th>
          <th class="num" title="Rango en que estaría la ganancia real con un 95 % de confianza">Margen de error</th>
        </tr></thead>
        <tbody>{rows.map((r) => <OutcomeRow key={r.label} label={r.label} o={r.o} />)}</tbody>
      </table>
    </div>
  );
}

export function Measure() {
  const toast = useToast();
  const [st, setSt] = useState<{ active: MeasureRun | null; runs: MeasureRun[] } | null>(null);
  const [cfg, setCfg] = useState<AutoConfig | null>(null);
  const [rep, setRep] = useState<MeasureReport | null>(null);
  const [cp, setCp] = useState('60');
  const [runId, setRunId] = useState('');
  const [pairs, setPairs] = useState<string[]>(PAIRS.slice(0, 4));
  const [error, setError] = useState('');

  const fail = (e: unknown) => setError((e as Error).message);
  const load = () => {
    call<typeof st>('ms.status').then((s) => { setSt(s); setError(''); }).catch(fail);
    call<MeasureReport | null>('ms.report', { checkpoint: Number(cp), ...(runId ? { run_id: runId } : {}) }).then(setRep).catch(fail);
    call<AutoConfig>('fw.config').then(setCfg).catch(fail);
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [cp, runId]);

  const act = (method: string, args: unknown, msg: string) => call(method, args).then(() => { toast(msg); setRunId(''); load(); }).catch((e) => toast((e as Error).message, true));
  const csv = () => call<string | null>('data.export', { kind: 'csv-measure' }).then((f) => f && toast(`Guardado en ${f}`)).catch((e) => toast((e as Error).message, true));

  if (error && !st) return <Notice tone="neg">{error}</Notice>;
  if (!st || !cfg) return <Loading />;
  const active = st.active;
  const s = rep?.summary;

  return (
    <>
      <PageHeader title="Medición" sub="Comprueba con reglas fijas y precios reales si POLY tiene ventaja. No compra nada, ni con dinero ficticio.">
        {st.runs.length > 0 && <button class="btn sm" onClick={csv}><Icon name="download" />CSV medición</button>}
      </PageHeader>

      {active ? (
        <Card title="Medición en marcha" sub={`desde ${utc(active.started_at_utc)}`} class="mb" right={<button class="btn sm" onClick={() => act('ms.stop', undefined, 'Medición detenida; los datos se conservan')}>Detener</button>}>
          <div class="small muted">Pares: {active.config.pairs.map(pairLabel).join(' · ')}. Sólo avanza con POLY abierto, el PC despierto e internet. Las reglas no cambian hasta que la detengas, aunque modifiques el piloto.</div>
        </Card>
      ) : (
        <Card title="Empezar una medición" class="mb">
          <div class="row wrap mb">
            {PAIRS.map((p) => (
              <label key={p} class="check small"><input type="checkbox" checked={pairs.includes(p)} onChange={() => setPairs(pairs.includes(p) ? pairs.filter((x) => x !== p) : [...pairs, p])} />{pairLabel(p)}</label>
            ))}
          </div>
          <p class="small muted">Se congelarán las reglas actuales del piloto: probabilidad mínima {pct(cfg.late_min_prob, 0)}, ventaja mínima {cents(Number(cfg.min_edge))} y {cfg.stake} USDC por compra.</p>
          <button class="btn primary" disabled={!pairs.length} onClick={() => act('ms.start', { pairs, min_prob: cfg.late_min_prob, min_edge: Number(cfg.min_edge), stake: cfg.stake }, 'Medición iniciada')}><Icon name="play" />Empezar a medir</button>
        </Card>
      )}

      {!rep || !s ? <Card><Empty icon="measure" title="Aún no hay mediciones">Elige los pares y pulsa «Empezar a medir».</Empty></Card> : (
        <>
          <div class="row wrap mb">
            <span class="small muted">Segundos antes del cierre</span>
            <Seg value={cp} options={rep.run.config.checkpoints.map((c) => [String(c), `${c} s`] as [string, string])} onChange={setCp} />
            {st.runs.length > 1 && (
              <select class="input" style={{ width: 'auto' }} aria-label="Medición" value={rep.run.id} onChange={(e) => setRunId((e.target as HTMLSelectElement).value)}>
                {st.runs.map((r) => <option key={r.id} value={r.id}>{utc(r.started_at_utc)}{r.ended_at_utc ? '' : ' (en marcha)'}</option>)}
              </select>
            )}
            <Badge>probabilidad ≥ {pct(rep.run.config.min_prob, 0)}</Badge><Badge>ventaja ≥ {cents(rep.run.config.min_edge)}</Badge><Badge>{rep.run.config.stake} USDC</Badge>
            {rep.run.end_reason && <Badge tone="warn">{rep.run.end_reason}</Badge>}
          </div>
          <div class="mb"><Notice tone={rep.verdict.conclusive ? 'acc' : 'warn'}>{rep.verdict.text}</Notice></div>

          <div class="grid g4 mb">
            <Card><div class="kpi"><div class="label">Ventanas distintas</div><div class="value">{s.windows} <span class="small muted">/ {rep.target_windows}</span></div><div class="foot">{s.n} resultados · {rep.pending} por resolver</div></div></Card>
            <Card><div class="kpi"><div class="label">Acierto de POLY</div><div class="value">{p1(s.model.accuracy)}</div><div class="foot">Mercado: {p1(s.market.accuracy)} (N={s.market.n})</div></div></Card>
            <Card><div class="kpi"><div class="label">Se podía comprar</div><div class="value">{p1(s.buyable)}</div><div class="foot">el lado que POLY ve más probable</div></div></Card>
            <Card><div class="kpi"><div class="label">Revisiones logradas</div><div class="value">{rep.expected ? pct(Math.min(1, rep.captured / rep.expected), 0) : '—'}</div><div class="foot">{rep.captured} de {rep.expected} · descarga media {rep.avg_latency_ms === null ? '—' : `${num(rep.avg_latency_ms / 1000, 1)} s`}</div></div></Card>
          </div>

          <Card title="¿Gana dinero?" sub={`compra simulada ${num(rep.run.config.delay_ms / 1000, 1)} s después de decidir, con comisión`} class="mb">
            <OutcomeTable first="Regla" rows={[
              { label: 'Regla congelada (probabilidad + ventaja)', o: s.rules[0]!.outcome },
              { label: 'Sólo ventaja, cualquier probabilidad', o: s.rules[1]!.outcome },
              { label: 'Comprar siempre el favorito', o: s.rules[2]!.outcome },
            ]} />
            <p class="small muted">Si el margen de error incluye el 0 %, el resultado puede ser suerte. La regla también debe superar a «comprar siempre el favorito».</p>
          </Card>

          <Card title="¿Más ventaja gana más?" sub="probabilidad de POLY menos el coste real de compra" class="mb">
            <OutcomeTable first="Ventaja estimada" rows={s.edges.map((e) => ({ label: e.label, o: e.outcome }))} />
            <p class="small muted">Si la ventaja estimada es real, la ganancia debe subir al bajar por la tabla.</p>
          </Card>

          <div class="grid g2 mb">
            <Card title="¿Son ciertas sus probabilidades?">
              <div class="tbl-wrap"><table class="tbl">
                <thead><tr><th>POLY dice</th><th class="num">Casos</th><th class="num">Media</th><th class="num">Acertó</th></tr></thead>
                <tbody>{s.calibration.map((b) => <tr key={b.from}><td>{pct(b.from, 0)} a {pct(b.to, 0)}</td><td class="num">{b.n}</td><td class="num">{p1(b.says)}</td><td class="num">{p1(b.real)}</td></tr>)}</tbody>
              </table></div>
              <p class="small muted">«Media» y «Acertó» deberían parecerse.</p>
            </Card>
            <Card title="¿Influye la agitación?" sub="sólo se mide, no filtra">
              {s.agitation.length === 0 ? <Empty title="Sin datos suficientes" /> : (
                <div class="tbl-wrap"><table class="tbl">
                  <thead><tr><th>Mercado</th><th class="num">Casos</th><th class="num" title="Error de las probabilidades: menor es mejor">Error (Brier)</th><th class="num">Regla</th><th class="num">Favorito</th></tr></thead>
                  <tbody>{s.agitation.map((g) => <tr key={g.label}><td>{g.label} <span class="dim">{num(g.from, 2)}–{num(g.to, 2)}×</span></td><td class="num">{g.n}</td><td class="num">{num(g.brier_model, 3)}</td><td class="num">{p1(g.regla.roi, true)} <span class="dim">({g.regla.n})</span></td><td class="num">{p1(g.favorito.roi, true)} <span class="dim">({g.favorito.n})</span></td></tr>)}</tbody>
                </table></div>
              )}
              <p class="small muted">Movimiento de los últimos 5 min frente al de la última hora (1× = normal).</p>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
