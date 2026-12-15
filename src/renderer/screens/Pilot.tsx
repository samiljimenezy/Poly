/**
 * Up/Down — pantalla principal (0.8.0): piloto de prueba con dinero ficticio en ventanas de 5 minutos.
 * Responde: ¿qué moneda prueba?, ¿cuándo decide?, ¿cuánto usa?, ¿qué compró y por qué?, ¿cuánto ganó o perdió?
 * Toda la lógica (decisión, importes, liquidación, valoración) está en los servicios; aquí sólo se muestra y se configura.
 */
import { Fragment } from 'preact';
import Decimal from 'decimal.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { call } from '../api';
import { ForecastPanel, ScoreCard, TournamentCard } from './Forecast';
import type { Nav } from '../main';
import type { AccountView, LiveBookSide, LiveSnapshot, LiveTrade, PilotAsset } from '../../shared/contracts';
import type { PilotRow, PilotService } from '../../services/pilot';
import { Badge, Card, Field, Icon, Loading, Modal, Notice, PageHeader, Seg, useToast } from '../ui';
import { UpDownTechnical } from './UpDown';

type Status = ReturnType<PilotService['status']>;

const ASSETS: [PilotAsset, string][] = [['btc', 'Bitcoin (BTC)'], ['eth', 'Ethereum (ETH)'], ['sol', 'Solana (SOL)']];
const PCT_CHIPS = [1, 5, 10, 25, 50, 100];
const SEC_CHIPS = [60, 120, 180, 240];

const n2 = (v: string | number) => Number(v).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (v?: string | number | null) => (v === undefined || v === null || v === '' ? '—' : `${n2(v)} USDC`);
const signedUsd = (v?: string | number | null) => {
  if (v === undefined || v === null || v === '') return '—';
  const x = Number(v);
  return `${x > 0 ? '+' : x < 0 ? '−' : ''}${n2(Math.abs(x))} USDC`;
};
const tone = (v?: string | number | null) => (v === undefined || v === null ? '' : Number(v) > 0 ? 'pos' : Number(v) < 0 ? 'neg' : '');
const pct1 = (v?: number | null) => (v === undefined || v === null ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} %`);
const mmss = (s: number) => {
  const v = Math.max(0, Math.floor(s));
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};
const hhmmss = (iso?: string | null) => (iso ? iso.slice(11, 19) : '—');
const hm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
const winLabel = (r: { window_start_utc: string; window_end_utc: string }) => `${r.window_start_utc.slice(11, 16)}–${r.window_end_utc.slice(11, 16)}`;
const sideTxt = (s?: string | null) => (s === 'Up' ? '▲ SUBE (Up)' : s === 'Down' ? '▼ BAJA (Down)' : '—');

const STATE_LABEL: Record<PilotRow['display_state'], [string, 'acc' | 'pos' | 'neg' | 'warn' | undefined]> = {
  sin_compra: ['Intento sin compra', 'warn'],
  esperando_cierre: ['Abierta · esperando cierre', 'acc'],
  esperando_resultado: ['Esperando resultado', 'acc'],
  sin_resolucion: ['Sin resolución todavía', 'warn'],
  ganada: ['Ganada', 'pos'],
  perdida: ['Perdida', 'neg'],
  vendida: ['Vendida', undefined],
};

/** Reloj local corregido con la hora del servicio. */
function useClock(serverNow?: number) {
  const skew = useRef(0);
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    if (serverNow !== undefined) skew.current = serverNow - Date.now() / 1000;
  }, [serverNow]);
  useEffect(() => {
    const i = setInterval(() => setT(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  return t / 1000 + skew.current;
}

function onRefresh(fn: () => void, everyMs: number) {
  useEffect(() => {
    fn();
    const i = setInterval(fn, everyMs);
    const off = window.poly.onProgress((p) => (p.task === 'pilot' || p.task === 'forward') && fn());
    window.addEventListener('poly:paper', fn);
    return () => { clearInterval(i); off(); window.removeEventListener('poly:paper', fn); };
  }, []);
}

export function UpDown({ nav }: { nav: Nav }) {
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tech, setTech] = useState(false);
  const load = () => call<Status>('pilot.status').then((s) => { setSt(s); setErr(null); }).catch((e) => setErr((e as Error).message));
  onRefresh(load, 2000);
  const nowSec = useClock(st?.now_sec);

  return (
    <>
      <PageHeader title="Up/Down · Piloto de prueba" sub="POLY decide y compra solo, con dinero FICTICIO, en las ventanas de 5 minutos de la moneda que elijas. No usa dinero real ni promete ganancias.">
        {st && <Badge tone={st.data_mode === 'real' ? 'acc' : 'warn'}>{st.data_mode === 'real' ? 'precios reales de Polymarket · dinero ficticio' : 'datos simulados (demostración)'}</Badge>}
      </PageHeader>
      {err && !st && <Notice tone="neg">No se pudo leer el estado del piloto: {err}</Notice>}
      {!st ? <Loading rows={6} /> : (
        <div class="stack">
          <PilotPanel st={st} nowSec={nowSec} onChange={load} />
          <ForecastPanel asset={st.config.asset} />
          <div class="grid" style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(320px, 1fr)', alignItems: 'start' }}>
            <CurrentOp st={st} nowSec={nowSec} />
            <AccountCard />
          </div>
          <LiveMarket asset={st.config.asset} />
          <ScoreCard />
          <TournamentCard />
          <History />
          <section class="card">
            <button class="row between" style={{ width: '100%', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0 }} onClick={() => setTech(!tech)}>
              <span style={{ fontWeight: 600 }}><Icon name="markets" /> Vista técnica: mercado en vivo, predicción detallada, compra manual, marcador y gráficos</span>
              <span class="small muted">{tech ? 'Ocultar ▲' : 'Mostrar ▼'}</span>
            </button>
            {tech && <div class="mt"><UpDownTechnical nav={nav} /></div>}
          </section>
        </div>
      )}
    </>
  );
}

// ─── Bloque principal del piloto ──────────────────────────────────────────────

function PilotPanel({ st, nowSec, onChange }: { st: Status; nowSec: number; onChange: () => void }) {
  const toast = useToast();
  const [acct, setAcct] = useState<AccountView | null>(null);
  onRefresh(() => { call<AccountView>('paper.view').then(setAcct).catch(() => {}); }, 6000);
  const c = st.config;
  const [pct, setPct] = useState(String(c.percent));
  const [secs, setSecs] = useState(String(c.decision_seconds));
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);
  useEffect(() => setPct(String(c.percent)), [c.percent]);
  useEffect(() => setSecs(String(c.decision_seconds)), [c.decision_seconds]);

  const save = async (patch: Record<string, unknown>, msg?: string) => {
    setBusy(true);
    try {
      const r = await call<{ applies_from: { label: string } }>('pilot.setConfig', patch);
      setApplied(r.applies_from.label);
      toast(msg ?? `Guardado. Se aplica desde la ventana ${r.applies_from.label}.`);
      onChange();
    } catch (e) {
      toast((e as Error).message, true);
      setPct(String(c.percent));
      setSecs(String(c.decision_seconds));
    } finally {
      setBusy(false);
    }
  };
  const pctNum = Number(pct);
  const pctOk = Number.isInteger(pctNum) && pctNum >= 1 && pctNum <= 100;
  const secNum = Number(secs);
  const secOk = Number.isInteger(secNum) && secNum >= st.limits.min_seconds && secNum <= st.limits.max_seconds;
  const savePct = (v: number) => { if (v !== c.percent) save({ percent: v }); };
  const saveSecs = (v: number) => { if (v !== c.decision_seconds) save({ decision_seconds: v }); };
  const budgetTooSmall = Number(st.budget_now) < Number(st.limits.min_order);
  const state = stateOf(st, nowSec);

  return (
    <section class={`card ${c.enabled ? 'neon-frame' : ''}`} style={{ padding: 18 }}>
      <div class="row between wrap" style={{ gap: 14, alignItems: 'center' }}>
        <div class="row" style={{ gap: 14 }}>
          <button class={`btn ${c.enabled ? 'primary' : ''}`} disabled={busy} style={{ height: 46, minWidth: 180, fontSize: 15, fontWeight: 800, letterSpacing: '.04em' }}
            onClick={() => save({ enabled: !c.enabled }, c.enabled ? 'Piloto apagado' : 'Piloto encendido: decidirá solo en cada ventana de 5 minutos')}>
            {c.enabled ? '● PILOTO ENCENDIDO' : '○ PILOTO APAGADO'}
          </button>
          <div>
            <div class="tiny dim">Moneda (sólo ventanas de 5 minutos)</div>
            <select class="input" style={{ minWidth: 190, marginTop: 4 }} value={c.asset} disabled={busy} onChange={(e) => save({ asset: (e.target as HTMLSelectElement).value })}>
              {ASSETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        <div class="row wrap" style={{ gap: 22 }}>
          <Countdown label="Próxima decisión" sec={st.next ? st.next.decision_sec - nowSec : null} sub={st.next ? `ventana ${hm(st.next.window_start_sec)}–${hm(st.next.window_end_sec)} UTC` : c.enabled ? 'calculando…' : 'piloto apagado'} hot />
          <Countdown label="Cierre de la ventana" sec={(st.next ? st.next.window_end_sec : st.window.end_sec) - nowSec} sub={`${st.asset_name}`} />
        </div>
      </div>

      {st.notice && (
        <div class="mt"><Notice tone="warn"><div class="row between wrap" style={{ gap: 8 }}><span>{st.notice}</span><button class="btn sm" onClick={() => call('pilot.dismissNotice').then(onChange)}>Entendido</button></div></Notice></div>
      )}

      <div class="grid g4 mt" style={{ gap: 10 }}>
        <Big label="Saldo disponible" value={acct ? usd(acct.available) : '…'} sub={acct ? `aportaste ${usd(acct.contributed)}` : ''} />
        <Big label={`Ganancias / pérdidas${acct?.includes_estimate ? ' (con estimación)' : ''}`} value={acct ? signedUsd(acct.total_pnl) : '…'} cls={acct ? tone(acct.total_pnl) : ''}
          sub={acct ? `${acct.total_return === null ? '—' : `${Number(acct.total_return) > 0 ? '+' : ''}${(Number(acct.total_return) * 100).toFixed(2).replace('.', ',')} %`} · cobrado ${signedUsd(acct.realized_pnl)}` : ''} />
        <Big label="En operaciones abiertas" value={acct ? usd(acct.committed) : '…'} sub={acct ? `${acct.open_positions} abierta(s)${acct.estimated_value !== null ? ` · valen ~${usd(acct.estimated_value)}` : ''}` : ''} />
        <Big label="Compras del piloto" value={`${st.counts.bought}`} sub={`${st.counts.won} ganadas · ${st.counts.lost} perdidas · ${st.counts.no_buy} sin compra${st.counts.assumed ? ` · ${st.counts.assumed} a precio supuesto` : ''}`} />
      </div>

      <div class={`mt outcome-card ${state.tone === 'neg' ? 'neg' : state.tone === 'pos' ? 'pos' : ''}`} style={{ gap: 4 }}>
        <div class="row wrap" style={{ gap: 8 }}><Badge tone={state.tone}>{state.title}</Badge><span class="small">{state.detail}</span></div>
        {state.extra && <div class="tiny dim">{state.extra}</div>}
      </div>

      <div class="grid g2 mt" style={{ alignItems: 'start' }}>
        <Field label="Cuánto usa en cada compra (% del saldo disponible, comisión incluida)">
          <div class="stack" style={{ gap: 8 }}>
            <div class="row wrap" style={{ gap: 6 }}>
              {PCT_CHIPS.map((p) => <button key={p} class={`btn sm ${c.percent === p ? 'primary' : ''}`} disabled={busy} onClick={() => { setPct(String(p)); savePct(p); }}>{p} %</button>)}
            </div>
            <div class="row" style={{ gap: 10 }}>
              <input type="range" min={1} max={100} step={1} value={pctOk ? pctNum : c.percent} style={{ flex: 1, accentColor: 'var(--accent)' }}
                onInput={(e) => setPct((e.target as HTMLInputElement).value)} onChange={(e) => savePct(Number((e.target as HTMLInputElement).value))} />
              <input class={`input ${pctOk ? '' : 'err'}`} style={{ width: 74, textAlign: 'right' }} inputMode="numeric" value={pct}
                onInput={(e) => setPct((e.target as HTMLInputElement).value.replace(/[^0-9]/g, ''))}
                onBlur={() => pctOk && savePct(pctNum)} onKeyDown={(e) => e.key === 'Enter' && pctOk && savePct(pctNum)} />
              <span class="small">%</span>
            </div>
            <div class={`tiny ${budgetTooSmall ? 'neg' : 'dim'}`}>
              {pctOk ? <>Con el saldo de ahora usaría hasta <b>{usd(st.budget_now)}</b> por compra (se recalcula en cada decisión con el saldo de ese momento).</> : 'Escribe un número entero entre 1 y 100.'}
              {budgetTooSmall && pctOk && <> Es menos que el mínimo de {usd(st.limits.min_order)}: el piloto registrará «intento sin compra».</>}
            </div>
          </div>
        </Field>
        <Field label="Cuándo decide y compra (segundos antes del cierre de cada ventana)">
          <div class="stack" style={{ gap: 8 }}>
            <div class="row wrap" style={{ gap: 6 }}>
              {SEC_CHIPS.map((s) => <button key={s} class={`btn sm ${c.decision_seconds === s ? 'primary' : ''}`} disabled={busy} onClick={() => { setSecs(String(s)); saveSecs(s); }}>{s} s</button>)}
            </div>
            <div class="row" style={{ gap: 10 }}>
              <input class={`input ${secOk ? '' : 'err'}`} style={{ width: 90, textAlign: 'right' }} inputMode="numeric" value={secs}
                onInput={(e) => setSecs((e.target as HTMLInputElement).value.replace(/[^0-9]/g, ''))}
                onBlur={() => secOk && saveSecs(secNum)} onKeyDown={(e) => e.key === 'Enter' && secOk && saveSecs(secNum)} />
              <span class="small">segundos antes del cierre</span>
            </div>
            <div class={`tiny ${secOk ? 'dim' : 'neg'}`}>
              {secOk
                ? <>Empieza a intentar comprar al minuto {mmss(st.limits.window_seconds - secNum)} de cada ventana de 5:00; si nadie vende, lo reintenta cada 5 s hasta 10 s antes del cierre. Cuanto más tarde, más a menudo el resultado ya está casi decidido y nadie vende el lado ganador (a 60 s pasaba en 6 de cada 10 ventanas). Rango: {st.limits.min_seconds}–{st.limits.max_seconds} s.</>
                : `Fuera de rango: usa entre ${st.limits.min_seconds} y ${st.limits.max_seconds} segundos.`}
            </div>
          </div>
        </Field>
      </div>
      <div class="mt" data-testid="pilot-strategy">
        <Field label="Cómo decide">
          <div class="stack" style={{ gap: 6 }}>
            <Seg value={c.strategy ?? 'ventaja'} options={[['pronostico', 'Pronóstico 5 min'], ['ventaja', 'Sólo con ventaja'], ['siempre', 'Comprar siempre (pruebas)']]} onChange={(v) => save({ strategy: v })} />
            <div class="tiny dim">{c.strategy === 'pronostico'
              ? <>Vigila la ventana desde que abre (20 s) y compra en el <b>primer momento</b> en que el Pronóstico 5 min (POLY combinado con el mercado) supera el precio real del libro, con comisión, por al menos <b>{c.min_edge_pts} puntos</b> y sin pasar de <b>{String(c.max_price).replace('.', ',')}</b>. Con «modo noticia» pide el doble; durante un evento económico no compra. El momento de decisión de abajo no se usa en este modo.</>
              : (c.strategy ?? 'ventaja') === 'ventaja'
              ? <>Compra sólo si la probabilidad de POLY supera el precio real del libro (con comisión) por al menos <b>{c.min_edge_pts} puntos</b> y el precio medio no pasa de <b>{String(c.max_price).replace('.', ',')}</b>. Desde el momento de decisión sigue mirando cada 5 s y compra en el primer momento en que aparece la ventaja; si no aparece, no compra.</>
              : 'Para probar que el piloto opera: compra en cada ventana el lado más probable aunque no haya ventaja (incluso caro). Así se pierde dinero a la larga por la comisión.'}</div>
          </div>
        </Field>
        {(c.strategy ?? 'ventaja') !== 'siempre' ? (
          <div class="grid g2 mt" style={{ gap: 16 }}>
            <Field label="Ventaja mínima (puntos)">
              <div class="row wrap" style={{ gap: 6 }}>
                {[0, 2, 3, 5, 8].map((v) => <button key={v} class={`btn sm ${c.min_edge_pts === v ? 'primary' : ''}`} disabled={busy} onClick={() => save({ min_edge_pts: v })}>{v}</button>)}
              </div>
            </Field>
            <Field label="Tope de precio por participación">
              <div class="row wrap" style={{ gap: 6 }}>
                {['0.70', '0.80', '0.90', '0.95'].map((v) => <button key={v} class={`btn sm ${c.max_price === v ? 'primary' : ''}`} disabled={busy} onClick={() => save({ max_price: v })}>{v.replace('.', ',')}</button>)}
              </div>
            </Field>
          </div>
        ) : (
          <div class="mt">
            <Field label="Si nadie vende el lado elegido">
              <div class="stack" style={{ gap: 6 }}>
                <Seg value={c.no_seller} options={[['assume', 'Comprar igual (precio supuesto)'], ['wait', 'Esperar a un vendedor real']]} onChange={(v) => save({ no_seller: v })} />
                <div class="tiny dim">{c.no_seller === 'assume'
                  ? 'El piloto ejecuta SIEMPRE su decisión. Si nadie vende, simula la compra al peor precio razonable (0,99 o más) y la marca «precio supuesto»: en Polymarket real esa compra no habría sido posible.'
                  : 'Más realista: si nadie vende, lo reintenta cada 5 s hasta 10 s antes del cierre; si no aparece vendedor, no compra.'}</div>
              </div>
            </Field>
          </div>
        )}
      </div>
      <div class="tiny dim mt">
        Configuración vigente desde la ventana <b>{st.applies_from.label}</b>{applied && applied !== st.applies_from.label ? ` (último cambio: desde ${applied})` : ''}.
        {' '}Cada cambio se aplica desde la primera ventana que todavía no llegó a su momento de decisión. El piloto sólo funciona con POLY abierto (puede estar minimizado) y el equipo despierto.
      </div>
    </section>
  );
}

function Big({ label, value, sub, cls }: { label: string; value: string; sub?: string; cls?: string }) {
  return (
    <div class="outcome-card" style={{ gap: 2, padding: '10px 12px' }}>
      <span class="tiny dim">{label}</span>
      <b class={cls} style={{ fontSize: 22, fontVariantNumeric: 'tabular-nums', letterSpacing: '-.01em' }}>{value}</b>
      {sub && <span class="tiny dim">{sub}</span>}
    </div>
  );
}

function Countdown({ label, sec, sub, hot }: { label: string; sec: number | null; sub: string; hot?: boolean }) {
  return (
    <div style={{ textAlign: 'right' }}>
      <div class="tiny dim">{label}</div>
      <div class={`countdown ${hot && sec !== null && sec < 15 ? 'hot warnc' : ''}`} style={{ fontSize: 30, fontWeight: 700, fontVariantNumeric: 'tabular-nums', letterSpacing: '-.02em' }}>
        {sec === null ? '—' : sec <= 0 ? 'ahora' : mmss(sec)}
      </div>
      <div class="tiny dim">{sub}</div>
    </div>
  );
}

function stateOf(st: Status, nowSec: number): { title: string; detail: string; tone: 'acc' | 'pos' | 'neg' | 'warn' | undefined; extra?: string } {
  const c = st.config;
  const lastTxt = st.last ? `Última ventana registrada ${winLabel(st.last)} UTC: ${STATE_LABEL[st.last.display_state][0].toLowerCase()}${st.last.pnl !== null ? ` (${signedUsd(st.last.pnl)})` : ''}.` : undefined;
  if (!c.enabled) return { title: 'Piloto apagado', tone: undefined, detail: `Enciéndelo para que POLY decida y compre solo en cada ventana de 5 minutos de ${st.asset_name}.`, extra: lastTxt };
  if (st.last_error && Date.parse(st.last_error.at_utc) / 1000 > nowSec - 30) return { title: 'Error', tone: 'neg', detail: st.last_error.message, extra: lastTxt };
  const cur = st.current;
  if (cur) {
    const [label, t] = STATE_LABEL[cur.display_state];
    const detail = cur.status === 'sin_compra' ? cur.reason
      : cur.display_state === 'esperando_cierre' ? `Compró ${sideTxt(cur.side)} por ${usd(cur.used_amount)}${cur.fill_mode === 'supuesto' ? ' a precio supuesto (nadie vendía)' : ''}. Se cobra 1 USDC por participación si acierta, 0 si falla.`
      : cur.display_state === 'esperando_resultado' ? 'La ventana cerró: esperando la resolución oficial de Polymarket.'
      : cur.pnl !== null ? `${label}: ${signedUsd(cur.pnl)}` : label;
    return { title: label, tone: t, detail, extra: st.next ? `Siguiente decisión en la ventana ${hm(st.next.window_start_sec)}–${hm(st.next.window_end_sec)} UTC.` : undefined };
  }
  if (st.pending_retry) {
    const w = st.pending_retry;
    const lado = w.side ? `Eligió ${sideTxt(w.side)}${w.p_up !== null ? ` (${pct1(w.side === 'Up' ? w.p_up : 1 - w.p_up)})` : ''}, pero ` : '';
    return { title: 'Esperando vendedor', tone: 'warn', detail: `${lado}${w.reason}. Vuelve a intentarlo cada 5 s hasta 10 s antes del cierre y compra en cuanto alguien venda (intento ${w.tries}).`, extra: lastTxt };
  }
  if (st.next && st.next.decision_sec <= nowSec) return { title: 'Decidiendo', tone: 'acc', detail: 'Consultando la ventana, los precios y el libro de órdenes…', extra: lastTxt };
  const open = st.open.find((r) => r.display_state !== 'esperando_cierre');
  if (open) return { title: STATE_LABEL[open.display_state][0], tone: 'acc', detail: `Operación de la ventana ${winLabel(open)} UTC: ${open.display_state === 'sin_resolucion' ? 'Polymarket aún no publicó el resultado oficial; se sigue verificando.' : 'esperando la resolución oficial.'}`, extra: lastTxt };
  return { title: 'Esperando la próxima decisión', tone: 'acc', detail: c.strategy === 'pronostico' ? `Vigila cada ventana desde el segundo 20 y compra en el primer momento en que el pronóstico va adelantado, con el ${c.percent} % del saldo.` : `Decidirá a ${c.decision_seconds} s del cierre usando el ${c.percent} % del saldo disponible en ese momento.`, extra: lastTxt };
}

// ─── Operación actual ─────────────────────────────────────────────────────────

function CurrentOp({ st, nowSec }: { st: Status; nowSec: number }) {
  const r = st.current && st.current.status !== 'sin_compra' ? st.current : st.open[0] ?? st.current ?? null;
  return (
    <Card title="Operación actual" sub={r ? `${r.asset.toUpperCase()} · ventana ${winLabel(r)} UTC` : undefined}>
      {!r ? (
        <div class="small muted">Todavía no hay operación en esta ventana. {st.config.enabled ? 'Cuando llegue el momento de decidir, aquí verás qué compró y por qué.' : 'Enciende el piloto para empezar.'}</div>
      ) : (
        <div class="stack" style={{ gap: 10 }}>
          <div class="row between wrap">
            <Badge tone={STATE_LABEL[r.display_state][1]}>{STATE_LABEL[r.display_state][0]}</Badge>
            {r.display_state === 'esperando_cierre' && <span class="small">cierra en <b>{mmss(Date.parse(r.window_end_utc) / 1000 - nowSec)}</b></span>}
          </div>
          <div class="grid g3" style={{ gap: 8 }}>
            <KV k="POLY prevé" v={<span class={r.side === 'Up' ? 'pos' : r.side === 'Down' ? 'neg' : ''}>{r.p_up === null ? '—' : r.p_up >= 0.5 ? `▲ SUBE ${pct1(r.p_up)}` : `▼ BAJA ${pct1(r.p_down)}`}</span>} />
            <KV k="Análisis de ventaja" v={r.analyzer_action === null ? '—' : r.analyzer_action === 'none' ? 'NO OPERAR' : `OPERAR ${r.analyzer_action === 'up' ? 'Up' : 'Down'}`} />
            <KV k="Compró" v={r.used_amount ? sideTxt(r.side) : 'nada'} />
            <KV k="Coste (con comisión)" v={usd(r.used_amount)} />
            <KV k="Participaciones" v={r.shares ? `${n2(r.shares)} a ${Number(r.avg_price).toFixed(3)}` : '—'} />
            <KV k="Si acierta cobra" v={r.shares ? usd(r.shares) : '—'} />
          </div>
          <div class="small">{r.reason}</div>
          {r.pnl !== null && <div class={`big ${tone(r.pnl)}`} style={{ fontSize: 22 }}>{signedUsd(r.pnl)}</div>}
        </div>
      )}
    </Card>
  );
}

function KV({ k, v }: { k: string; v: preact.ComponentChildren }) {
  return <div class="outcome-card" style={{ gap: 2, padding: '8px 10px' }}><span class="tiny dim">{k}</span><b style={{ fontSize: 14 }}>{v}</b></div>;
}

// ─── Cuenta ficticia ──────────────────────────────────────────────────────────

/** Cuenta ficticia desglosada (también se usa en Resumen). */
export function AccountCard() {
  const toast = useToast();
  const [v, setV] = useState<AccountView | null>(null);
  const [modal, setModal] = useState<null | 'reset' | 'deposit' | 'withdraw'>(null);
  const [amount, setAmount] = useState('');
  const load = () => call<AccountView>('paper.view').then(setV).catch(() => {});
  onRefresh(load, 8000);
  if (!v) return <Card title="Cuenta ficticia"><Loading rows={4} /></Card>;
  const run = async () => {
    try {
      await call(`paper.${modal}`, { amount });
      toast(modal === 'reset' ? `Capital ficticio fijado en ${amount} USDC: cuenta empezada de cero` : modal === 'deposit' ? 'Fondos ficticios añadidos' : 'Fondos ficticios retirados');
      setModal(null);
      window.dispatchEvent(new Event('poly:paper'));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const ret = v.total_return === null ? null : Number(v.total_return);
  return (
    <Card title="Cuenta ficticia" sub={`desde ${v.since_utc.slice(0, 16).replace('T', ' ')} UTC`} right={<Badge tone="warn">no es dinero real</Badge>}>
      <div class="stack" style={{ gap: 10 }}>
        <div class="grid g3" style={{ gap: 8 }}>
          <KV k="Capital aportado" v={usd(v.contributed)} />
          <KV k="Saldo disponible" v={usd(v.available)} />
          <div class={`outcome-card ${tone(v.total_pnl)}`} style={{ gap: 2, padding: '8px 10px' }}>
            <span class="tiny dim">Resultado total{v.includes_estimate ? ' (incluye estimación)' : ''}</span>
            <b class={tone(v.total_pnl)} style={{ fontSize: 16 }}>{signedUsd(v.total_pnl)}</b>
            <span class="tiny dim">{ret === null ? '—' : `${ret > 0 ? '+' : ''}${(ret * 100).toFixed(2).replace('.', ',')} % sobre lo aportado`}</span>
          </div>
        </div>
        <div class="grid g2" style={{ gap: 8 }}>
          <KV k={`En operaciones abiertas (${v.open_positions})`} v={usd(v.committed)} />
          <KV k="Valor estimado si vendieras ahora" v={v.estimated_value === null ? (v.open_positions ? 'no valorable ahora' : '—') : usd(v.estimated_value)} />
          <KV k={`Ganancia/pérdida realizada (${v.closed} terminadas)`} v={<span class={tone(v.realized_pnl)}>{signedUsd(v.realized_pnl)}</span>} />
          <KV k="Ganancia/pérdida no realizada" v={<span class={tone(v.unrealized_pnl)}>{v.unrealized_pnl === null ? '—' : `${signedUsd(v.unrealized_pnl)} (estimada)`}</span>} />
        </div>
        <div class="tiny dim">
          {v.closed > 0 && <>Terminadas: {v.wins} ganadas · {v.losses} perdidas. </>}
          {v.valued_positions > 0 && <>El valor estimado usa los compradores actuales del libro, con comisión; no es dinero cobrado. </>}
          {v.unvalued_positions > 0 && <>{v.unvalued_positions} operación(es) por {usd(v.unvalued_cost)} sin valorar: la ventana ya cerró (espera el resultado oficial) o no hay compradores suficientes; no entran en el resultado hasta resolverse. </>}
          {v.legacy_assumed > 0 && <>{v.legacy_assumed} operación(es) antiguas se cerraron «devolviendo el coste» por falta de resolución (versiones ≤ 0.7.0): no son resultados reales y se corrigen solas si Polymarket publica el resultado. </>}
        </div>
        <div class="row wrap">
          <button class="btn sm primary" onClick={() => { setModal('reset'); setAmount('10'); }}>Fijar capital inicial…</button>
          <button class="btn sm" onClick={() => { setModal('deposit'); setAmount('10'); }}><Icon name="plus" />Añadir</button>
          <button class="btn sm" onClick={() => { setModal('withdraw'); setAmount(''); }}>Retirar</button>
        </div>
      </div>
      {modal && (
        <Modal title={modal === 'reset' ? 'Fijar capital ficticio inicial' : modal === 'deposit' ? 'Añadir dinero ficticio' : 'Retirar dinero ficticio'} onClose={() => setModal(null)}>
          <div class="stack">
            <Field label="Importe (USDC ficticios)" hint={modal === 'reset'
              ? 'La cuenta empieza de cero con este capital: saldo = capital aportado y resultados a 0. El historial anterior se conserva. Necesita que no haya operaciones abiertas.'
              : modal === 'deposit' ? 'Se suma al capital aportado (no cuenta como ganancia).' : `Se resta del capital aportado. Disponible: ${usd(v.available)}`}>
              <input class="input" value={amount} autoFocus onInput={(e) => setAmount((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && run()} />
            </Field>
            <div class="row"><button class="btn" onClick={() => setModal(null)}>Cancelar</button><button class="btn primary" onClick={run}>Confirmar</button></div>
          </div>
        </Modal>
      )}
    </Card>
  );
}

// ─── Historial ────────────────────────────────────────────────────────────────

function History() {
  const toast = useToast();
  const [rows, setRows] = useState<PilotRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(30);
  const load = () => call<PilotRow[]>('pilot.history', { limit: limitRef.current }).then(setRows).catch(() => {});
  const limitRef = useRef(limit);
  limitRef.current = limit;
  onRefresh(load, 10000);
  useEffect(() => { load(); }, [limit]);
  const exp = async (format: 'csv' | 'json') => {
    try {
      const r = await call<{ path: string; rows: number } | null>('pilot.export', { format });
      if (r) toast(`Historial exportado (${r.rows} filas): ${r.path}`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const recheck = async () => {
    try {
      await call('pilot.recheck');
      toast('Verificando de nuevo las operaciones sin resolución…');
      load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <Card title="Historial del piloto" sub="cada ventana: qué previó, qué hizo, por qué y cómo terminó"
      right={<div class="row" style={{ gap: 6 }}><button class="btn sm" onClick={() => exp('csv')}><Icon name="download" />Exportar historial (CSV)</button><button class="btn sm ghost" onClick={() => exp('json')}>JSON</button></div>}>
      {!rows ? <Loading rows={3} /> : rows.length === 0 ? (
        <div class="small muted">Aún no hay decisiones. Con el piloto encendido, la primera aparecerá en la próxima ventana.</div>
      ) : (
        <>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Ventana (UTC)</th><th>POLY prevé</th><th>Análisis</th><th>Qué hizo</th><th>Resultado</th><th class="num">Ganancia / pérdida</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr style={{ cursor: 'pointer' }} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      <td class="nowrap small"><b>{r.asset.toUpperCase()}</b> {winLabel(r)}<div class="tiny dim">{r.window_start_utc.slice(0, 10)}</div></td>
                      <td class="small">{r.p_up === null ? '—' : r.p_up >= 0.5 ? <span class="pos">▲ SUBE {pct1(r.p_up)}</span> : <span class="neg">▼ BAJA {pct1(r.p_down)}</span>}</td>
                      <td class="small">{r.analyzer_action === null ? '—' : r.analyzer_action === 'none' ? <span class="dim">NO OPERAR</span> : `OPERAR ${r.analyzer_action === 'up' ? 'Up' : 'Down'}`}</td>
                      <td class="small">{r.used_amount ? <>Compró {sideTxt(r.side)} · {usd(r.used_amount)}{r.fill_mode === 'supuesto' && <> <Badge tone="warn">precio supuesto</Badge></>}{r.fill_mode === 'parcial' && <> <Badge>parcial</Badge></>}</> : <span class="warnc" title={r.reason}>Sin compra: {short(r.reason.replace(/^Intento sin compra: /, ''))}</span>}</td>
                      <td class="small"><Badge tone={STATE_LABEL[r.display_state][1]}>{STATE_LABEL[r.display_state][0]}</Badge>{r.winner && <span class="tiny dim"> salió {r.winner}</span>}</td>
                      <td class={`num small ${tone(r.pnl)}`}>{r.pnl === null ? '—' : signedUsd(r.pnl)}</td>
                      <td class="small acc nowrap">{open === r.id ? 'Ocultar' : 'Ver detalles de la decisión'}</td>
                    </tr>
                    {open === r.id && <tr><td colSpan={7}><Details r={r} onRecheck={recheck} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length >= limit && <div class="mt"><button class="btn sm ghost" onClick={() => setLimit(limit + 50)}>Ver más</button></div>}
        </>
      )}
    </Card>
  );
}

const short = (s: string) => (s.length > 80 ? `${s.slice(0, 78)}…` : s);

function Details({ r, onRecheck }: { r: PilotRow; onRecheck: () => void }) {
  let cfg: { asset?: string; percent?: number; decision_seconds?: number } = {};
  try { cfg = JSON.parse(r.config); } catch { /* sin config */ }
  let levels: { price: string; size: string }[] = [];
  try { levels = r.book_levels ? JSON.parse(r.book_levels) : []; } catch { /* sin libro */ }
  const items: [string, preact.ComponentChildren][] = [
    ['Decisión programada', `${hhmmss(r.scheduled_decision_utc)} UTC`],
    ['Decisión real', `${hhmmss(r.decided_at_utc)} UTC · a ${r.seconds_before_close} s del cierre`],
    ['Configuración vigente', `${String(cfg.asset ?? r.asset).toUpperCase()} 5 min · ${cfg.percent ?? r.percent} % · ${cfg.decision_seconds ?? '—'} s antes del cierre`],
    ['Saldo antes de comprar', usd(r.balance_before)],
    ['Importe solicitado (saldo × %)', usd(r.requested_amount)],
    ['Importe usado (con comisión)', usd(r.used_amount)],
    ['Participaciones · precio medio', r.shares ? `${r.shares} · ${r.avg_price}` : '—'],
    ['Mejor precio de venta (ask)', r.best_ask ?? '—'],
    ['Comisión', r.fee ? `${r.fee} USDC (tasa ${r.fee_rate})` : r.fee_rate ? `tasa ${r.fee_rate}` : '—'],
    ['Libro usado (asks, hasta 10 niveles)', levels.length ? levels.map((l) => `${l.price} × ${l.size}`).join(' · ') : 'sin ofertas de venta'],
    ['Probabilidad Up / Down', `${pct1(r.p_up)} / ${pct1(r.p_down)}`],
    ['Lado elegido y motivo', r.side ? `${sideTxt(r.side)} — ${r.side_reason}` : r.side_reason || '—'],
    ['Recomendación del analizador', r.analyzer_action === null ? '—' : `${r.analyzer_action === 'none' ? 'NO OPERAR' : `OPERAR ${r.analyzer_action}`}${r.analyzer_ev !== null ? ` · VE ${(r.analyzer_ev * 100).toFixed(1).replace('.', ',')} ¢/part.` : ''} — ${r.analyzer_reason ?? ''}`],
    ['Probabilidad del mercado (Up)', pct1(r.market_p_up)],
    ['Price to beat · precio usado', `${r.price_to_beat ?? '—'} · ${r.price_used ?? '—'} (${r.ptb_source ?? '—'})`],
    ['Modelo', r.model_version ?? '—'],
    ['Fuente de datos', `${r.source} (${r.data_mode === 'real' ? 'precios reales, dinero ficticio' : 'simulado'})`],
    ['Tipo de compra', r.fill_mode === 'supuesto' ? 'precio supuesto (nadie vendía; no habría sido posible en real)' : r.fill_mode === 'parcial' ? 'parcial (con las ofertas reales que había)' : r.fill_mode === 'libro' ? 'con ofertas reales del libro' : '—'],
    ['ID de la posición', r.position_id ?? '—'],
    ['Estado', `${STATE_LABEL[r.display_state][0]} (${r.status})`],
    ['Resultado oficial', r.winner ?? (r.status === 'abierta' ? 'aún sin publicar' : '—')],
    ['Pago · ganancia/pérdida', `${usd(r.payout)} · ${signedUsd(r.pnl)}`],
    ['Comprobado por última vez', r.last_check_utc ? `${r.last_check_utc.replace('T', ' ').slice(0, 19)} UTC (${r.check_count} comprobaciones)` : '—'],
    ['Error', r.error ?? '—'],
  ];
  return (
    <div class="stack" style={{ gap: 8, padding: '6px 2px' }}>
      <div class="small"><b>Por qué:</b> {r.reason}</div>
      <div class="grid g2" style={{ gap: '4px 18px' }}>
        {items.map(([k, v]) => <div key={k} class="row between" style={{ gap: 12, borderBottom: '1px solid var(--line)', padding: '3px 0' }}><span class="tiny dim">{k}</span><span class="tiny" style={{ textAlign: 'right', wordBreak: 'break-word' }}>{v}</span></div>)}
      </div>
      {r.status === 'abierta' && r.display_state !== 'esperando_cierre' && <div><button class="btn sm" onClick={onRecheck}><Icon name="refresh" />Volver a verificar el resultado</button></div>}
    </div>
  );
}

// ─── Mercado en vivo (como en Polymarket) ─────────────────────────────────────

const usdPrice = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `$${v.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const cents = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === '') return '—';
  const c = Number(v) * 100;
  return `${c.toLocaleString('es-ES', { maximumFractionDigits: c < 1 || c > 99 ? 1 : 0 })}¢`;
};
const SOURCE_LABEL: Record<string, string> = { chainlink: 'Chainlink · el precio de Polymarket', 'binance-rtds': 'Binance (vía Polymarket)', 'binance-rest': 'Binance (referencia)', simulado: 'simulado' };

function LiveMarket({ asset }: { asset: PilotAsset }) {
  const [snap, setSnap] = useState<LiveSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [bookSide, setBookSide] = useState<'up' | 'down'>('up');
  const busy = useRef(false);
  const assetRef = useRef(asset);
  assetRef.current = asset;
  useEffect(() => {
    const tick = () => {
      if (busy.current || document.hidden) return;
      busy.current = true;
      call<LiveSnapshot>('live.snapshot', { asset: assetRef.current })
        .then((s) => { setSnap(s); setErr(null); })
        .catch((e) => setErr((e as Error).message))
        .finally(() => { busy.current = false; });
    };
    tick();
    const i = setInterval(tick, 1000);
    return () => clearInterval(i);
  }, [asset]);
  const nowSec = useClock(snap?.now_sec);
  if (!snap) return <Card title="En vivo en Polymarket">{err ? <Notice tone="neg">No se pudo leer el mercado en vivo: {err}</Notice> : <Loading rows={4} />}</Card>;
  const up = snap.price !== null && snap.price_to_beat !== null ? snap.price.price >= snap.price_to_beat : null;
  const left = snap.window_end_sec - nowSec;
  const pUp = snap.market_p_up;
  const book = bookSide === 'up' ? snap.up : snap.down;
  return (
    <section class="card" style={{ padding: 18 }}>
      <div class="row between wrap" style={{ gap: 10 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>En vivo en Polymarket · {asset.toUpperCase()} Up or Down 5 min</div>
          <div class="tiny dim">{snap.question ?? snap.slug} · ventana {hm(snap.window_start_sec)}–{hm(snap.window_end_sec)} UTC · se actualiza cada segundo</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div class="tiny dim">Cierra en</div>
          <div class={`countdown ${left < 30 ? 'hot warnc' : ''}`} style={{ fontSize: 26, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{mmss(left)}</div>
        </div>
      </div>

      <div class="grid mt" style={{ gridTemplateColumns: 'minmax(0, 1.7fr) minmax(300px, 1fr)', gap: 16, alignItems: 'start' }}>
        <div class="stack" style={{ gap: 10 }}>
          <div class="grid g3" style={{ gap: 10 }}>
            <Big label="Precio actual" value={usdPrice(snap.price?.price)} cls={up === null ? '' : up ? 'pos' : 'neg'} sub={snap.price_source ? SOURCE_LABEL[snap.price_source] : 'sin precio'} />
            <Big label="Precio a superar" value={usdPrice(snap.price_to_beat)} sub={snap.price_to_beat === null ? 'aún no publicado' : snap.data_mode === 'simulado' ? 'simulado' : 'Chainlink al inicio de la ventana'} />
            <Big label="Diferencia" value={snap.diff === null ? '—' : `${snap.diff >= 0 ? '+' : '−'}${usdPrice(Math.abs(snap.diff))}`} cls={up === null ? '' : up ? 'pos' : 'neg'}
              sub={snap.diff_pct === null ? '' : `${snap.diff_pct >= 0 ? '+' : ''}${snap.diff_pct.toFixed(3).replace('.', ',')} % · ${up ? 'ahora ganaría SUBE (Up)' : 'ahora ganaría BAJA (Down)'}`} />
          </div>
          <PriceChart snap={snap} nowSec={nowSec} />
          {snap.price_note && <div class="tiny warnc">{snap.price_note}</div>}
          <TradesTable trades={snap.trades} />
        </div>

        <div class="stack" style={{ gap: 10 }}>
          <div class="tiny dim">Lo que dice Polymarket (precio de cada lado = probabilidad que le da el mercado)</div>
          <div class="grid g2" style={{ gap: 8 }}>
            <OddsPill label="▲ Up · SUBE" side={snap.up} cls="pos" />
            <OddsPill label="▼ Down · BAJA" side={snap.down} cls="neg" />
          </div>
          {pUp !== null && (
            <div>
              <div style={{ display: 'flex', height: 10, borderRadius: 6, overflow: 'hidden', background: 'var(--line)' }}>
                <div style={{ width: `${Math.max(0, Math.min(100, pUp * 100))}%`, background: 'var(--pos, #2fd18b)' }} />
                <div style={{ flex: 1, background: 'var(--neg, #ff5d6c)' }} />
              </div>
              <div class="row between tiny dim" style={{ marginTop: 3 }}><span>Up {(pUp * 100).toFixed(1).replace('.', ',')} %</span><span>Down {((1 - pUp) * 100).toFixed(1).replace('.', ',')} %</span></div>
            </div>
          )}
          <div class="row between">
            <span style={{ fontWeight: 600 }}>Libro de órdenes</span>
            <Seg value={bookSide} options={[['up', 'Up · SUBE'], ['down', 'Down · BAJA']]} onChange={setBookSide} />
          </div>
          <OrderBookTable side={book} />
          <div class="tiny dim">{snap.books_at_utc ? `Libro a las ${snap.books_at_utc.slice(11, 19)} UTC · ${snap.books_source === 'ws' ? 'en tiempo real (canal de Polymarket)' : snap.data_mode === 'simulado' ? 'simulado' : 'consultado cada segundo'}` : 'Sin libro (ventana cerrada o no publicada)'}{snap.errors.length ? ` · ${snap.errors.join(' · ')}` : ''}</div>
        </div>
      </div>
    </section>
  );
}

function OddsPill({ label, side, cls }: { label: string; side: LiveBookSide | null; cls: string }) {
  const v = side?.mid ?? side?.indicative ?? null;
  return (
    <div class="outcome-card" style={{ gap: 2, padding: '10px 12px', textAlign: 'center' }}>
      <span class={`small ${cls}`} style={{ fontWeight: 700 }}>{label}</span>
      <b class={cls} style={{ fontSize: 26, fontVariantNumeric: 'tabular-nums' }}>{cents(v)}</b>
      <span class="tiny dim">compran a {cents(side?.bid)} · venden a {cents(side?.ask)}</span>
    </div>
  );
}

function OrderBookTable({ side }: { side: LiveBookSide | null }) {
  if (!side) return <div class="small muted">Sin datos del libro.</div>;
  const asks = side.asks.slice(0, 6).reverse();
  const bids = side.bids.slice(0, 6);
  const row = (l: { price: string; size: string }, cls: string) => (
    <tr key={`${cls}${l.price}`}>
      <td class={`small ${cls}`} style={{ fontVariantNumeric: 'tabular-nums' }}>{cents(l.price)}</td>
      <td class="num small">{Number(l.size).toLocaleString('es-ES', { maximumFractionDigits: 2 })}</td>
      <td class="num small">${(Number(l.size) * Number(l.price)).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
    </tr>
  );
  const spread = side.bid && side.ask ? new Decimal(side.ask).minus(side.bid).toNumber() : null;
  return (
    <div class="tbl-wrap">
      <table class="tbl">
        <thead><tr><th>Precio</th><th class="num">Participaciones</th><th class="num">Total</th></tr></thead>
        <tbody>
          {asks.length ? asks.map((l) => row(l, 'neg')) : <tr><td colSpan={3} class="small dim">Nadie vende ahora</td></tr>}
          <tr><td colSpan={3} class="tiny dim" style={{ textAlign: 'center' }}>{spread === null ? '—' : `diferencia compra/venta ${cents(spread)}`} · venden ↑ / compran ↓</td></tr>
          {bids.length ? bids.map((l) => row(l, 'pos')) : <tr><td colSpan={3} class="small dim">Nadie compra ahora</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function PriceChart({ snap, nowSec }: { snap: LiveSnapshot; nowSec: number }) {
  const W = 760;
  const H = 230;
  const pad = { l: 8, r: 92, t: 12, b: 22 };
  const pts = snap.series;
  const ptb = snap.price_to_beat;
  if (!pts.length) return <div class="outcome-card small muted" style={{ height: H, display: 'grid', placeItems: 'center' }}>Esperando precios…</div>;
  const vals = pts.map((p) => p.price).concat(ptb !== null ? [ptb] : []);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = Math.max(hi - lo, (hi || 1) * 0.0004);
  lo -= span * 0.15;
  hi += span * 0.15;
  const x0 = snap.window_start_sec * 1000;
  const x1 = snap.window_end_sec * 1000;
  const X = (t: number) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t_ms).toFixed(1)},${Y(p.price).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  const above = ptb === null ? true : last.price >= ptb;
  const col = above ? 'var(--pos, #2fd18b)' : 'var(--neg, #ff5d6c)';
  const nowX = X(Math.min(nowSec * 1000, x1));
  const ticks = [0, 1, 2, 3, 4, 5].map((m) => snap.window_start_sec + m * 60);
  const yTicks = [0.15, 0.5, 0.85].map((f) => lo + (hi - lo) * f);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Precio en vivo frente al precio a superar">
      {yTicks.map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--line)" stroke-width="1" /><text x={W - pad.r + 6} y={Y(v) + 4} font-size="11" fill="var(--text-2, #91A1B4)">{usdPrice(v)}</text></g>)}
      {ticks.map((t) => <text key={t} x={X(t * 1000)} y={H - 6} font-size="11" text-anchor="middle" fill="var(--text-2, #91A1B4)">{hm(t)}</text>)}
      <line x1={nowX} x2={nowX} y1={pad.t} y2={H - pad.b} stroke="var(--line)" stroke-dasharray="2 4" />
      {ptb !== null && (
        <g>
          <line x1={pad.l} x2={W - pad.r} y1={Y(ptb)} y2={Y(ptb)} stroke="#e7c35a" stroke-width="1.5" stroke-dasharray="6 5" />
          <text x={pad.l + 4} y={Y(ptb) - 6} font-size="11" fill="#e7c35a">Precio a superar {usdPrice(ptb)}</text>
        </g>
      )}
      <path d={d} fill="none" stroke={col} stroke-width="2.2" stroke-linejoin="round" />
      <circle cx={X(last.t_ms)} cy={Y(last.price)} r="4.5" fill={col} />
      <rect x={W - pad.r + 2} y={Y(last.price) - 11} width={pad.r - 4} height="22" rx="5" fill={col} />
      <text x={W - pad.r + 6} y={Y(last.price) + 4} font-size="12" font-weight="700" fill="#0B1018">{usdPrice(last.price)}</text>
    </svg>
  );
}

function TradesTable({ trades }: { trades: LiveTrade[] }) {
  return (
    <div class="stack" style={{ gap: 6 }}>
      <div class="row between"><span style={{ fontWeight: 600 }}>Últimas operaciones en Polymarket</span><span class="tiny dim">lo que la gente acaba de comprar y vender en esta ventana</span></div>
      {trades.length === 0 ? <div class="small muted">Todavía no hay operaciones en esta ventana.</div> : (
        <div class="tbl-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
          <table class="tbl">
            <thead><tr><th>Hora (UTC)</th><th>Resultado</th><th>Operación</th><th class="num">Precio</th><th class="num">Participaciones</th><th class="num">Total</th></tr></thead>
            <tbody>
              {trades.map((t, i) => (
                <tr key={`${t.t_ms}-${i}`}>
                  <td class="small nowrap">{new Date(t.t_ms).toISOString().slice(11, 19)}</td>
                  <td class={`small ${t.outcome === 'Up' ? 'pos' : 'neg'}`}>{t.outcome === 'Up' ? '▲ Up' : '▼ Down'}</td>
                  <td class="small">{t.side === 'BUY' ? 'compró' : 'vendió'}</td>
                  <td class="num small">{cents(t.price)}</td>
                  <td class="num small">{Number(t.size).toLocaleString('es-ES', { maximumFractionDigits: 2 })}</td>
                  <td class="num small">${(Number(t.size) * Number(t.price)).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
