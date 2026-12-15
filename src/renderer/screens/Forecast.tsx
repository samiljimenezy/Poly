import { useEffect, useState } from 'preact/hooks';
import type { Forecast, ForecastScore } from '../../shared/contracts';
import { call } from '../api';
import { num, pct, utc } from '../format';
import { Badge, Notice } from '../ui';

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
