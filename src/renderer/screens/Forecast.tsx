import { useEffect, useState } from 'preact/hooks';
import type { Forecast, ForecastScore, TournamentStatus } from '../../shared/contracts';
import { call } from '../api';
import { num, pct, utc } from '../format';
import { Badge, LineChart, Notice, type Series } from '../ui';

const p1 = (v: number | null | undefined) => (v === null || v === undefined ? '—' : pct(v, 1));
const usd = (v: number) => `$${num(v, v >= 1000 ? 2 : 4)}`;

/** Pronóstico de los próximos minutos (0.13.0): POLY frente a Polymarket, con sus razones. */
export function ForecastPanel({ asset }: { asset: string }) {
  const [f, setF] = useState<Forecast | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => call<Forecast>('forecast.now', { asset }).then((x) => { if (alive) { setF(x); setErr(null); } }).catch((e) => alive && setErr((e as Error).message));
    load();
    const t = setInterval(load, 2000);
    return () => { alive = false; clearInterval(t); };
  }, [asset]);
  if (err && !f) return <Notice tone="neg">Pronóstico no disponible: {err}</Notice>;
  if (!f) return null;
  const up = f.side === 'Up';
  const lead = f.lead_pts;
  return (
    <section class="card" style={{ padding: 18 }} data-testid="forecast">
      <div class="row between wrap" style={{ gap: 12, alignItems: 'center' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Pronóstico 5 min · {asset.toUpperCase()}</div>
          <div class="tiny dim">Lo que POLY espera al cierre de esta ventana con señales públicas (impulso, flujo de compras, otras monedas, futuros), antes de que el mercado se mueva.</div>
        </div>
        {f.data_mode === 'simulado' && <Badge tone="warn">simulado</Badge>}
      </div>
      {!f.ok ? <div class="small mt">{f.error}</div> : (
        <>
          <div class="grid g3 mt" style={{ gap: 10 }}>
            <div class="outcome-card">
              <span class="tiny dim">POLY predice</span>
              <b class={up ? 'pos' : 'neg'} style={{ fontSize: 26 }}>{up ? '▲ SUBE' : '▼ BAJA'} {p1(up ? f.p_poly : 1 - f.p_poly)}</b>
              <span class="tiny dim">{f.model ? `modelo entrenado ${f.model.trained_from} a ${f.model.trained_to}` : 'sin modelo entrenado: usa el modelo base (corre el Laboratorio)'}</span>
            </div>
            <div class="outcome-card">
              <span class="tiny dim">Polymarket dice</span>
              <b style={{ fontSize: 26 }}>{f.p_market === null ? '—' : `${up ? 'SUBE' : 'BAJA'} ${p1(up ? f.p_market : 1 - f.p_market)}`}</b>
              <span class="tiny dim">precio medio de {up ? 'Up' : 'Down'} ahora</span>
            </div>
            <div class="outcome-card">
              <span class="tiny dim">Diferencia</span>
              <b class={lead === null ? '' : lead > 0 ? 'pos' : 'neg'} style={{ fontSize: 26 }}>{lead === null ? '—' : `${lead > 0 ? '+' : ''}${num(lead, 1)} pts`}</b>
              <span class="tiny dim">{lead === null ? 'sin precio de mercado' : lead > 0 ? 'POLY va por delante del mercado' : 'el mercado ya descuenta lo que ve POLY'}</span>
            </div>
          </div>
          <div class="row wrap mt" style={{ gap: 16 }}>
            <div class="small">Precio esperado al cierre: <b>{usd(f.expected_price)}</b> <span class="dim">± {usd(f.band)}</span> · precio a superar {usd(f.ref_price)} · ahora {usd(f.price)}</div>
            <div class="small dim">Combinado (lo que usa el piloto): <b>{p1(f.p_final)}</b> de SUBE · peso de POLY {num(f.weight_poly * 100, 0)} % ({f.weight_source})</div>
          </div>
          {f.reasons.length > 0 && (
            <div class="row wrap mt" style={{ gap: 8 }}>
              <span class="tiny dim">Por qué:</span>
              {f.reasons.map((r) => <Badge key={r.label} tone={r.pts > 0 ? 'pos' : 'neg'}>{r.label} {r.pts > 0 ? '+' : ''}{num(r.pts, 1)}</Badge>)}
            </div>
          )}
          {(f.flags.calendar || f.flags.news || f.flags.missing.length > 0) && (
            <div class="tiny mt warn">
              {f.flags.calendar && <>Evento económico: {f.flags.calendar} (incertidumbre ampliada; el piloto no compra). </>}
              {f.flags.news && <>Modo noticia: {f.flags.news} (el piloto pide el doble de ventaja). </>}
              {f.flags.missing.length > 0 && <>Faltan señales ({f.flags.missing.join(', ')}): usa el modelo base.</>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Marcador: ¿POLY va por delante de Polymarket? */
export function ScoreCard() {
  const [s, setS] = useState<ForecastScore | null>(null);
  useEffect(() => {
    const load = () => call<ForecastScore>('forecast.score').then(setS).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);
  if (!s) return null;
  const tone = s.verdict === 'verde' ? 'pos' : s.verdict === 'rojo' ? 'neg' : undefined;
  return (
    <section class="card" style={{ padding: 18 }} data-testid="scorecard">
      <div class="row between wrap" style={{ gap: 10 }}>
        <div style={{ fontWeight: 700 }}>Marcador · POLY contra Polymarket</div>
        <Badge tone={tone}>{s.verdict === 'verde' ? 'POLY va adelantado' : s.verdict === 'rojo' ? 'POLY no va adelantado' : 'sin conclusión'}</Badge>
      </div>
      <div class="small mt">{s.text}</div>
      <div class="probbar mt" style={{ height: 8 }}><div class="progress-fill" style={{ width: `${Math.min(100, (s.n / s.needed) * 100)}%`, height: '100%', borderRadius: 6, background: 'var(--accent)' }} /></div>
      <div class="tiny dim mt">{s.n} de {s.needed} momentos comparados (con resultado oficial).</div>
      {s.n > 0 && (
        <table class="tbl mt">
          <thead><tr><th>Momento</th><th class="num">Casos</th><th class="num">Aciertos POLY</th><th class="num">Aciertos Polymarket</th><th class="num">Mejora (z)</th></tr></thead>
          <tbody>{s.by_checkpoint.filter((c) => c.n > 0).map((c) => (
            <tr key={c.seconds_left}><td>{c.seconds_left} s antes</td><td class="num">{c.n}</td><td class="num">{p1(c.poly_accuracy)}</td><td class="num">{p1(c.market_accuracy)}</td><td class={`num ${c.gain_z >= 2 ? 'pos' : c.gain_z <= -2 ? 'neg' : ''}`}>{num(c.gain_z, 1)}</td></tr>
          ))}</tbody>
        </table>
      )}
      <div class="tiny dim mt">
        Compras simuladas cuando POLY superaba al precio por 3 puntos (con comisión): {s.sim.trades}{s.sim.trades ? `, ganancia ${pct(s.sim.roi, 1, true)} ± ${num(s.sim.roi_ci * 100, 1)} por USD` : ''} ({s.sim.price_note}).
        {' '}Peso de POLY en la mezcla: {num(s.blend.weight_poly * 100, 0)} % ({s.blend.source}{s.blend.rows ? `, ${s.blend.rows} filas` : ''}).{s.last_retrain_utc ? ` Último reentrenamiento: ${utc(s.last_retrain_utc)}.` : ''}
      </div>
    </section>
  );
}

const PILOT_COLOR: Record<string, string> = { A: '#91A1B4', B: '#E8B44C', C: 'var(--accent)', D: '#B48CF2', E: '#4CC38A' };

/** Torneo de pilotos en sombra (0.15.0): mismas ventanas, saldos ficticios separados. */
export function TournamentCard() {
  const [s, setS] = useState<TournamentStatus | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const load = () => call<TournamentStatus>('tournament.status').then(setS).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);
  if (!s) return null;
  const series: Series[] = s.pilots.filter((p) => p.curve.length > 1).map((p) => ({ name: p.name, color: PILOT_COLOR[p.id]!, points: p.curve.map((c) => ({ x: c.t * 1000, y: c.balance })) }));
  const toggle = () => call<TournamentStatus>('tournament.setConfig', { enabled: !s.enabled }).then(setS).catch(() => {});
  return (
    <section class="card" style={{ padding: 18 }} data-testid="tournament">
      <div class="row between wrap" style={{ gap: 10 }}>
        <div>
          <div style={{ fontWeight: 700 }}>Torneo de pilotos · {s.asset.toUpperCase()} 5 min (dinero ficticio)</div>
          <div class="tiny dim">Cinco estrategias en las mismas ventanas, cada una con 10 USDC ficticios propios. No tocan tu cuenta ficticia principal. Meta: {s.needed_days} días seguidos y {s.needed_trades} compras resueltas por piloto.</div>
        </div>
        <button class="btn sm" onClick={toggle}>{s.enabled ? 'Pausar torneo' : 'Reanudar torneo'}</button>
      </div>
      <div class="tbl-wrap mt">
        <table class="tbl">
          <thead><tr><th>Piloto</th><th class="num">Saldo</th><th class="num">Ganancia</th><th class="num">Compras</th><th class="num">Aciertos</th><th class="num">Ganancia/USD</th><th class="num">Caída máx.</th><th>Semáforo</th></tr></thead>
          <tbody>{s.pilots.map((p) => (
            <tr key={p.id} title={p.rule}>
              <td><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 9, background: PILOT_COLOR[p.id], marginRight: 8 }} />{p.name}</td>
              <td class="num">{num(p.balance, 2)}</td>
              <td class={`num ${Number(p.pnl) > 0 ? 'pos' : Number(p.pnl) < 0 ? 'neg' : ''}`}>{Number(p.pnl) > 0 ? '+' : ''}{num(p.pnl, 2)}</td>
              <td class="num">{p.resolved}{p.trades > p.resolved ? ` (+${p.trades - p.resolved})` : ''}</td>
              <td class="num">{p.resolved ? pct(p.wins / p.resolved, 1) : '—'}</td>
              <td class="num">{p.roi === null ? '—' : `${pct(p.roi, 1, true)}${p.roi_ci !== null ? ` ± ${num(p.roi_ci * 100, 1)}` : ''}`}</td>
              <td class="num">{num(p.max_drawdown_pct, 1)} %</td>
              <td><Badge tone={p.light === 'verde' ? 'pos' : p.light === 'rojo' ? 'neg' : undefined} title={p.light_text}>{p.light}</Badge></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {series.length > 0 && <div class="mt"><LineChart series={series} height={200} yFmt={(v) => num(v, 2)} xFmt={(v) => new Date(v).toISOString().slice(5, 16).replace('T', ' ')} /></div>}
      <div class="tiny dim mt">
        Up + Down por menos de 1 USD (con comisión): {s.arb.events} vez{s.arb.events === 1 ? '' : 'es'}, {s.arb.total_seconds} s en total{s.arb.last ? `; la última el ${utc(s.arb.last.start_utc)} a ${num(s.arb.last.best_cost, 3)}` : ''}. Sólo se mide.
      </div>
      <button class="btn sm mt" onClick={() => setOpen(!open)}>{open ? 'Ocultar reglas y últimas compras' : 'Ver reglas y últimas compras'}</button>
      {open && (
        <div class="mt stack" style={{ gap: 8 }}>
          <ul class="tiny" style={{ margin: 0, paddingLeft: 16 }}>{s.pilots.map((p) => <li key={p.id}><b>{p.name}:</b> {p.rule} {p.light_text}</li>)}</ul>
          <table class="tbl">
            <thead><tr><th>Hora</th><th>Piloto</th><th>Lado</th><th class="num">Precio</th><th class="num">Coste</th><th>Resultado</th><th>Motivo</th></tr></thead>
            <tbody>{s.recent.map((t) => (
              <tr key={t.id}><td>{utc(t.decided_at_utc, false)}</td><td>{t.pilot}</td><td>{t.side}</td><td class="num">{num(t.avg_price, 3)}</td><td class="num">{num(t.cost, 2)}</td>
                <td class={t.status === 'ganada' ? 'pos' : t.status === 'perdida' ? 'neg' : ''}>{t.status}{t.pnl ? ` (${Number(t.pnl) > 0 ? '+' : ''}${num(t.pnl, 2)})` : ''}</td><td class="tiny dim">{t.reason}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
