import { useEffect, useRef, useState } from 'preact/hooks';
import { call } from '../api';
import { big, num, price, utc } from '../format';
import type { Nav } from '../main';
import type { UpDownLive } from '../../services/updown';
import { Badge, Card, DataStamp, Empty, ErrorBox, Field, Flash, Icon, LineChart, Loading, Modal, Notice, PageHeader, Reliability, Seg, Spark, useToast } from '../ui';
import type { PaperPosition } from '../../services/paper';
import type { LivePrediction } from '../../services/updown';
import type { AutoConfig, BrakeStatus, PredictionRow } from '../../services/forward';

type Asset = 'btc' | 'eth' | 'sol' | 'xrp';
type Interval = '5m' | '15m';
const ASSETS: [Asset, string][] = [['btc', 'BTC'], ['eth', 'ETH'], ['sol', 'SOL'], ['xrp', 'XRP']];

const mmss = (s: number) => {
  const v = Math.max(0, Math.floor(s));
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);
const fmtRef = (v: number | undefined, asset: Asset) => (v === undefined ? '—' : `$${num(v, asset === 'xrp' ? 4 : 2)}`);
const bps = (v: number | undefined) => (v === undefined ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), 1)} pb`);

/** Vista técnica (≤0.7.0): mercado en vivo, predicción detallada, compra manual, marcador y gráficos. Se muestra plegada bajo el piloto. */
export function UpDownTechnical({ nav }: { nav: Nav }) {
  const [asset, setAsset] = useState<Asset>('btc');
  const [interval, setInterval_] = useState<Interval>('15m');
  const [auto, setAuto] = useState(true);
  const [data, setData] = useState<UpDownLive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(Date.now());
  const skew = useRef(0);
  const seq = useRef(0);

  // Preferencias persistentes
  useEffect(() => {
    call<Record<string, string>>('settings.get').then((s) => {
      try {
        const p = JSON.parse(s.updown_prefs ?? '{}');
        if (p.asset) setAsset(p.asset);
        if (p.interval) setInterval_(p.interval);
      } catch { /* por defecto */ }
    });
  }, []);

  const load = async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await call<UpDownLive>('ud.live', { asset, interval, history: 10 });
      if (n !== seq.current) return;
      skew.current = d.now_sec - Date.now() / 1000;
      setData(d);
      setError(null);
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };

  useEffect(() => {
    setData(null);
    load();
    call('settings.set', { key: 'updown_prefs', value: JSON.stringify({ asset, interval }) }).catch(() => {});
  }, [asset, interval]);

  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [auto, asset, interval]);

  const nowSec = tick / 1000 + skew.current;
  const cur = data?.current;
  // Al terminar la ventana, recargar enseguida.
  useEffect(() => {
    if (cur && nowSec >= cur.end_sec + 2 && !loading) load();
  }, [Math.floor(nowSec / 3)]);

  const header = (
    <div class="row between wrap mb">
      <div class="small muted">Ventanas cripto de 5 y 15 minutos: Up si el precio final ≥ price to beat (TWAP de Chainlink). Sólo análisis, sin órdenes reales.</div>
      {data && <DataStamp source={data.source} captured={data.captured_at_utc} />}
    </div>
  );
  const controls = (
    <div class="row wrap between mb">
      <div class="row wrap">
        <Seg value={asset} options={ASSETS} onChange={setAsset} />
        <Seg value={interval} options={[['5m', '5 min'], ['15m', '15 min']]} onChange={setInterval_} />
      </div>
      <div class="row">
        <label class="check small"><input type="checkbox" checked={auto} onChange={(e) => setAuto((e.target as HTMLInputElement).checked)} />Actualizar cada 5 s</label>
        <button class="btn sm" onClick={load} disabled={loading}>{loading ? <span class="spinner" /> : <Icon name="refresh" />}Actualizar</button>
      </div>
    </div>
  );

  if (error && !data) return <>{header}{controls}<ErrorBox error={error} onRetry={load} /></>;
  if (!data) return <>{header}{controls}<Loading rows={8} /></>;

  const len = interval === '5m' ? 300 : 900;
  const elapsed = cur ? Math.min(len, Math.max(0, nowSec - cur.start_sec)) : 0;
  const remaining = cur ? cur.end_sec - nowSec : 0;
  const move = cur?.move_bps;
  const leaning = move === undefined ? null : move >= 0 ? 'Up' : 'Down';

  return (
    <>
      {header}
      {controls}
      {error && <div class="mb"><Notice tone="neg" icon="offline"><b>Última actualización fallida:</b> {error}. Se muestran los datos anteriores.</Notice></div>}

      <div class="grid" style={{ gridTemplateColumns: 'minmax(0, 2.2fr) minmax(300px, 1fr)', alignItems: 'start' }}>
        <div class="stack">
          {cur && <PredictionCard p={cur.prediction} remaining={remaining} asset={asset} />}
          {cur && <TradeBox asset={asset} interval={interval} cur={cur} remaining={remaining} onDone={load} />}
          {!cur ? (
            <Card><Empty icon="markets" title="Ventana actual no encontrada">La fuente no ha publicado el mercado {data.asset_label} {interval} de esta ventana (slug {`${asset}-updown-${interval}-…`}). Prueba otro activo o intervalo.</Empty></Card>
          ) : (
            <Card>
              <div class="row between wrap">
                <div>
                  <div class="row wrap"><Badge tone={cur.status === 'abierta' ? 'acc' : undefined}>{cur.status}</Badge><span class="small muted">{data.asset_label} · {interval} · mercado #{cur.market_id}</span></div>
                  <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>{hhmm(cur.start_sec)}–{hhmm(cur.end_sec)} UTC</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div class="tiny dim">{remaining > 0 ? 'Cierra en' : 'Cerrada'}</div>
                  <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: '-.02em', fontVariantNumeric: 'tabular-nums' }} class={`countdown ${remaining < 60 && remaining > 0 ? 'hot warnc' : ''}`}>{mmss(remaining)}</div>
                </div>
              </div>
              <div class="probbar mt" style={{ height: 8 }}><div class="progress-fill" style={{ width: `${(elapsed / len) * 100}%`, height: '100%', borderRadius: 6, background: 'var(--accent)' }} /></div>

              <div class="grid g4 mt">
                <div class="outcome-card">
                  <span class="tiny dim">Price to beat (apertura)</span>
                  <span class="big" style={{ fontSize: 22 }}>{fmtRef(cur.price_to_beat, asset)}</span>
                  <span class="tiny dim">{cur.price_to_beat === undefined ? 'aún no publicado por la fuente' : 'eventMetadata.priceToBeat'}</span>
                </div>
                <div class="outcome-card">
                  <span class="tiny dim">Referencia ahora ({data.reference.source})</span>
                  <span class="big" style={{ fontSize: 22 }}>{fmtRef(cur.underlying_last?.price, asset)}</span>
                  <span class="tiny dim">{cur.underlying_last ? `vela cerrada ${hhmm(cur.underlying_last.t)} UTC` : data.reference.error ? 'no disponible' : '—'}</span>
                </div>
                <div class="outcome-card">
                  <span class="tiny dim">Movimiento vs price to beat</span>
                  <span class={`big ${move === undefined ? '' : move >= 0 ? 'pos' : 'neg'}`} style={{ fontSize: 22 }}>{move === undefined ? '—' : move >= 0 ? '▲ ' : '▼ '}{bps(move)}</span>
                  <span class="tiny dim">{leaning ? `ahora iría hacia ${leaning}` : 'sin dato'}</span>
                </div>
                <div class="outcome-card">
                  <span class="tiny dim">Regla oficial</span>
                  <span style={{ fontWeight: 600 }}>Up si final ≥ price to beat</span>
                  <span class="tiny dim">TWAP Chainlink{cur.twap_lookback_seconds ? ` ${cur.twap_lookback_seconds}s` : ''}</span>
                </div>
              </div>

              <div class="grid g2 mt">
                {([['Up', cur.up, cur.up_token_id, 'pos'], ['Down', cur.down, cur.down_token_id, 'neg']] as const).map(([label, q, tok, tone]) => (
                  <div key={label} class="outcome-card">
                    <div class="row between">
                      <b class={tone} style={{ fontSize: 16 }}>{label === 'Up' ? '▲' : '▼'} {label}</b>
                      <Badge title="Precio indicativo de Gamma (no ejecutable)">indicativo {price(q?.indicative_price ?? (label === 'Up' ? cur.up_indicative : cur.down_indicative), 2)}</Badge>
                    </div>
                    <div class="grid g3" style={{ gap: 8 }}>
                      <div><div class="tiny dim">Bid</div><div class="big">{price(q?.bid, 2)}</div></div>
                      <div><div class="tiny dim">Ask</div><div class="big acc">{price(q?.ask, 2)}</div></div>
                      <div><div class="tiny dim">Prob. implícita ≈</div><div class="big">{q?.mid ? `${Math.round(Number(q.mid) * 100)}%` : '—'}</div></div>
                    </div>
                    <div class="small muted">Profundidad ask {q?.available_depth ? `${big(q.available_depth)} part.` : '—'} · spread {q?.bid && q?.ask ? price(Number(q.ask) - Number(q.bid), 2) : '—'}</div>
                    <button class="btn" disabled={!tok || cur.status !== 'abierta' || remaining <= 0} onClick={() => nav({ screen: 'analyzer', marketId: cur.market_id, tokenId: tok })}>
                      <Icon name="analyzer" />Analizar {label} manualmente
                    </button>
                  </div>
                ))}
              </div>
              {cur.status === 'abierta' && !cur.up?.ask && <div class="mt"><Notice tone="warn">Sin libro de órdenes ahora mismo: sólo hay precios indicativos.</Notice></div>}
            </Card>
          )}

          {cur && (
            <div class="grid g2">
              <Card title="Precio del token Up" sub="buckets de 1 min · 0–1">
                <LineChart height={190} yMin={0} yMax={1} yFmt={(v) => v.toFixed(2)} xFmt={(x) => hhmm(x)}
                  series={[{ name: 'Up', color: 'var(--accent)', points: cur.up_series.map((p) => ({ x: p.t, y: p.price })) }]} />
              </Card>
              <Card title="Subyacente vs price to beat" sub={data.reference.source === 'binance' ? 'Binance 1 min (referencia)' : 'simulado'}>
                {cur.underlying.length < 2 ? <Empty title="Sin referencia">{data.reference.error ?? 'Aún no hay velas.'}</Empty> : (
                  <LineChart height={190} xFmt={(x) => hhmm(x)} yFmt={(v) => (asset === 'xrp' ? v.toFixed(4) : v.toFixed(0))}
                    series={[
                      { name: 'Referencia', color: '#C9D4E0', points: cur.underlying.map((k) => ({ x: k.t + 60, y: k.close })) },
                      ...(cur.reference_to_beat ? [{ name: 'Price to beat (escala de la referencia)', color: 'var(--accent)', points: cur.underlying.map((k) => ({ x: k.t + 60, y: cur.reference_to_beat! })) }] : []),
                    ]} />
                )}
              </Card>
            </div>
          )}
          <Notice>{data.reference.note} El precio de cada lado es una probabilidad implícita aproximada; no es la probabilidad verdadera. Para registrar una hipótesis usa «Analizar» y guárdala en el Diario.</Notice>
        </div>

        <div class="stack">
          <Card title="Siguiente ventana">
            {data.next ? (
              <div class="row between">
                <div><b>{hhmm(data.next.start_sec)}–{hhmm(data.next.end_sec)} UTC</b><div class="tiny dim">#{data.next.market_id}</div></div>
                <div style={{ textAlign: 'right' }}><div class="tiny dim">empieza en</div><b style={{ fontSize: 20 }}>{mmss(data.next.start_sec - nowSec)}</b></div>
              </div>
            ) : <div class="small muted">Aún no publicada por la fuente.</div>}
          </Card>
          <Card title="Ventanas anteriores" sub={`Up ${data.stats.up} · Down ${data.stats.down} (N=${data.stats.n})`}>
            {data.previous.length === 0 ? <Empty title="Sin historial" /> : (
              <div class="tbl-wrap">
                <table class="tbl">
                  <thead><tr><th>Ventana</th><th>Resultado</th><th class="num">Apertura → final</th><th class="num">Δ</th></tr></thead>
                  <tbody>
                    {data.previous.map((w) => {
                      const d = w.price_to_beat && w.final_price ? (w.final_price / w.price_to_beat - 1) * 10000 : undefined;
                      return (
                        <tr key={w.slug}>
                          <td class="nowrap">{hhmm(w.start_sec)}</td>
                          <td>{w.winner ? <Badge tone={w.winner === 'Up' ? 'pos' : 'neg'}>{w.winner === 'Up' ? '▲ Up' : '▼ Down'}</Badge> : <Badge>{w.status}</Badge>}</td>
                          <td class="num small">{fmtRef(w.price_to_beat, asset)} → {fmtRef(w.final_price, asset)}</td>
                          <td class={`num small ${d === undefined ? '' : d >= 0 ? 'pos' : 'neg'}`}>{bps(d)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div class="tiny dim mt">Una racha corta no predice la siguiente ventana. N pequeño.</div>
          </Card>
          <Scoreboard asset={asset} interval={interval} />
          {data.errors.length > 0 && <Notice tone="warn">{data.errors.slice(0, 3).join(' · ')}</Notice>}
          <Card title="Probar una estrategia">
            <div class="small muted">Construye un dataset de ventanas pasadas de {data.asset_label} {interval} y ejecuta un backtest sin información futura.</div>
            <button class="btn mt" onClick={() => nav({ screen: 'backtest' })}><Icon name="backtest" />Ir a Backtest Up/Down</button>
            <div class="tiny dim mt">Captura {utc(data.captured_at_utc)}</div>
          </Card>
        </div>
      </div>
    </>
  );
}

const pctTxt = (v?: number | null, dp = 1) => (v === undefined || v === null ? '—' : `${(v * 100).toFixed(dp).replace('.', ',')} %`);
const cents = (v?: number | null) => (v === undefined || v === null ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} ¢`);

function PredictionCard({ p, remaining, asset }: { p?: LivePrediction; remaining: number; asset: Asset }) {
  const [showF, setShowF] = useState(false);
  if (!p) return null;
  if (!p.ok || !p.output) {
    return (
      <Card title="Predicción de POLY">
        <Notice icon="info">{p.error ?? 'Sin predicción.'} {remaining > 0 ? 'Se recalcula cada 5 s.' : ''}</Notice>
      </Card>
    );
  }
  const o = p.output;
  const up = o.direction === 'up';
  const rec = p.recommendation!;
  const recLabel = rec.action === 'up' ? 'COMPRAR UP' : rec.action === 'down' ? 'COMPRAR DOWN' : 'NO OPERAR';
  return (
    <section class="card neon-frame" style={{ borderColor: 'var(--accent-line)' }}>
      <div class="row between wrap" style={{ alignItems: 'flex-start' }}>
        <div>
          <div class="lbl"><span class="live-badge acc" /> Predicción de POLY · {remaining > 0 ? `faltan ${Math.floor(remaining / 60)}:${String(Math.floor(remaining % 60)).padStart(2, '0')}` : 'ventana cerrada'}</div>
          <Flash k={o.direction}><div class={`verdict ${up ? 'up pos' : 'down neg'}`} style={{ fontSize: 46, fontWeight: 800, letterSpacing: '-.02em', lineHeight: 1.1, marginTop: 6 }}>{up ? '▲ SUBE' : '▼ BAJA'}</div></Flash>
          <div class="small muted">Probabilidad estimada: <b class="pos">Up {pctTxt(o.p_up)}</b> · <b class="neg">Down {pctTxt(o.p_down)}</b> · confianza {pctTxt(o.confidence, 0)}</div>
        </div>
        <div style={{ textAlign: 'right', minWidth: 230 }}>
          <div class="lbl">Recomendación</div>
          <div style={{ marginTop: 6 }}><Badge tone={rec.action === 'none' ? 'warn' : 'solid'}>{rec.action === 'up' ? '▲ ' : rec.action === 'down' ? '▼ ' : ''}{recLabel}</Badge></div>
          <div class="tiny dim" style={{ marginTop: 6, maxWidth: 320 }}>{rec.reason}</div>
        </div>
      </div>
      <div class="probsplit mt">
        <div class="u" style={{ width: `${o.p_up * 100}%` }} />
        <div class="d" />
      </div>
      <div class="grid g4 mt">
        <div class="outcome-card"><span class="tiny dim">Cierre esperado vs price to beat</span><b class={o.move_bps >= 0 ? 'pos' : 'neg'}>{o.move_bps >= 0 ? '▲ +' : '▼ '}{o.move_bps.toFixed(1).replace('.', ',')} pb</b><span class="tiny dim">{p.ptb_source === 'binance-proxy' ? 'price to beat APROXIMADO (Binance)' : 'price to beat oficial'}{p.basis_bps !== undefined ? ` · descontada diferencia Binance/Chainlink ${p.basis_bps.toFixed(1).replace('.', ',')} pb` : ''}</span></div>
        <div class="outcome-card"><span class="tiny dim">Movimiento típico hasta el cierre</span><b>±{o.expected_move_bps.toFixed(1).replace('.', ',')} pb</b><span class="tiny dim">volatilidad 1 h (EWMA, {p.vol_returns} datos)</span></div>
        <div class="outcome-card"><span class="tiny dim">Mercado dice (Up)</span><b>{pctTxt(p.market_p_up)}</b><span class="tiny dim">POLY dice {pctTxt(o.p_up)} · diferencia {p.market_p_up == null ? '—' : `${((o.p_up - p.market_p_up) * 100).toFixed(1).replace('.', ',')} pts`}</span></div>
        <div class="outcome-card"><span class="tiny dim">Ventaja por participación</span><b class={(rec.best_ev ?? -1) >= rec.min_edge ? 'pos' : ''}>Up {cents(rec.up?.ev_per_share)} · Down {cents(rec.down?.ev_per_share)}</b><span class="tiny dim">tras comisión {p.fee_rate} ({p.fee_status}) · mínimo {cents(rec.min_edge)}</span></div>
      </div>
      <div class="row between mt">
        <span class="tiny dim">Modelo {o.model_version} · precio usado {asset === 'xrp' ? p.price_used?.toFixed(4) : p.price_used?.toFixed(2)} a las {p.price_time_sec ? new Date(p.price_time_sec * 1000).toISOString().slice(11, 19) : '—'} UTC · estimación estadística, no garantía.</span>
        <button class="btn sm ghost" onClick={() => setShowF(!showF)}>{showF ? 'Ocultar cálculo' : 'Ver cálculo'}</button>
      </div>
      {showF && (
        <div class="mt">
          <div class="formula"><b>z</b><code>ln(cierre esperado / promedio de Binance al inicio) / (σ · √τ_ef)</code><span class="mono">{Number.isFinite(o.z) ? o.z.toFixed(3) : String(o.z)}</span></div>
          <div class="formula"><b>Cierre esperado</b><code>precio actual; en el último minuto, promedio ya transcurrido + resto al precio actual</code><span class="mono">{o.expected_final.toFixed(asset === 'xrp' ? 4 : 2)}</span></div>
          <div class="formula"><b>P(Up)</b><code>Φ(z) (normal estándar), tope 0,5 %–99,5 %</code><span class="mono">{o.p_up.toFixed(4)}</span></div>
          <div class="formula"><b>τ_ef</b><code>τ − 2·60/3 si τ ≥ 60 s; τ³/(3·60²) si no (cierre = TWAP 60 s)</code><span class="mono">{o.effective_seconds.toFixed(1)} s</span></div>
          <div class="formula"><b>σ</b><code>EWMA λ=0,94 de rendimientos log de 1 min (60 min), por √s</code><span class="mono">{p.sigma?.toExponential(3)}</span></div>
          <div class="formula"><b>VE por lado</b><code>P − ask − tasa·ask·(1 − ask)</code><span class="mono">Up {rec.up?.ev_per_share.toFixed(4) ?? '—'} · Down {rec.down?.ev_per_share.toFixed(4) ?? '—'}</span></div>
          <div class="tiny dim mt">Límites: no modela noticias, saltos ni colas gruesas; usa Binance como referencia (la resolución usa Chainlink). Si el mercado ya incorpora esta información, no habrá ventaja: por eso POLY se califica solo en el marcador.</div>
        </div>
      )}
    </section>
  );
}

interface Stats {
  source: string; pending: number; n: number; period: { from: string | null; to: string | null };
  direction_accuracy: number | null; market_direction_accuracy: number | null; brier_model: number | null; brier_market: number | null; brier_market_n: number;
  calibration: { n: number; buckets: { from: number; to: number; n: number; mean_forecast: number; observed: number }[] };
  trades: { n: number; wins: number; pnl: string; cost: string; roi: number | null; max_drawdown: string; no_trade: number };
  warning?: string; last_tick: { at_utc: string; recorded: number; resolved: number; errors: string[] } | null;
}

function Scoreboard({ asset, interval }: { asset: Asset; interval: Interval }) {
  const toast = useToast();
  const pair = `${asset}:${interval}`;
  const [scope, setScope] = useState<'pair' | 'all'>('pair');
  const [stats, setStats] = useState<Stats | null>(null);
  const [rows, setRows] = useState<PredictionRow[]>([]);
  const [cfg, setCfg] = useState<AutoConfig | null>(null);
  const [edit, setEdit] = useState(false);
  const load = () => {
    call<Stats>('fw.stats', scope === 'pair' ? { pair } : {}).then(setStats).catch(() => {});
    call<PredictionRow[]>('fw.list', { limit: 40 }).then(setRows).catch(() => {});
    call<AutoConfig>('fw.config').then(setCfg).catch(() => {});
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    const off = window.poly.onProgress((p) => p.task === 'forward' && load());
    return () => { clearInterval(t); off(); };
  }, [pair, scope]);
  if (!stats || !cfg) return <Card title="Marcador de POLY"><Loading rows={3} /></Card>;
  const active = cfg.enabled && cfg.pairs.includes(pair);
  const save = async (c: AutoConfig) => {
    try { setCfg(await call<AutoConfig>('fw.setConfig', c)); toast('Configuración guardada'); } catch (e) { toast((e as Error).message, true); }
  };
  const list = rows.filter((r) => scope === 'all' || `${r.asset}:${r.interval}` === pair).slice(0, 12);
  const roi = stats.trades.roi;
  return (
    <Card title="Marcador de POLY" sub="prueba en vivo">
      <div class="stack">
        <Seg value={scope} options={[['pair', `${asset.toUpperCase()} ${interval}`], ['all', 'Todos los pares']]} onChange={setScope} />
        <div class="row wrap">
          {active ? <Badge tone="acc">● registrando {asset.toUpperCase()} {interval}</Badge> : <Badge tone="warn">no se registra este par</Badge>}
          {stats.pending > 0 && <Badge>{stats.pending} pendiente(s)</Badge>}
          <button class="btn sm ghost" onClick={() => setEdit(!edit)}>{edit ? 'Cerrar' : 'Configurar'}</button>
        </div>
        {!active && (
          <button class="btn sm" onClick={() => save({ ...cfg, enabled: true, pairs: [...new Set([...cfg.pairs, pair])] })}>Registrar predicciones de {asset.toUpperCase()} {interval}</button>
        )}
        {edit && (
          <div class="stack" style={{ gap: 8 }}>
            <label class="check small"><input type="checkbox" checked={cfg.enabled} onChange={(e) => save({ ...cfg, enabled: (e.target as HTMLInputElement).checked })} />Predicciones automáticas activadas</label>
            <div class="row wrap">
              {(['btc', 'eth', 'sol', 'xrp'] as Asset[]).flatMap((a) => (['5m', '15m'] as Interval[]).map((i) => `${a}:${i}`)).map((pp) => (
                <label key={pp} class="check tiny"><input type="checkbox" checked={cfg.pairs.includes(pp)} onChange={(e) => save({ ...cfg, pairs: (e.target as HTMLInputElement).checked ? [...cfg.pairs, pp] : cfg.pairs.filter((x) => x !== pp) })} />{pp.replace(':', ' ').toUpperCase()}</label>
              ))}
            </div>
            <div class="grid g2">
              <Field label="Decidir a (s) del cierre · 5 m"><input class="input" type="number" min="10" max="290" value={cfg.seconds_before_close['5m']} onChange={(e) => save({ ...cfg, seconds_before_close: { ...cfg.seconds_before_close, '5m': Number((e.target as HTMLInputElement).value) } })} /></Field>
              <Field label="Decidir a (s) del cierre · 15 m"><input class="input" type="number" min="10" max="890" value={cfg.seconds_before_close['15m']} onChange={(e) => save({ ...cfg, seconds_before_close: { ...cfg.seconds_before_close, '15m': Number((e.target as HTMLInputElement).value) } })} /></Field>
              <Field label="Importe por operación (USDC)"><input class="input" value={cfg.stake} onChange={(e) => save({ ...cfg, stake: (e.target as HTMLInputElement).value })} /></Field>
              <Field label="Ventaja mínima (0–1)"><input class="input" value={cfg.min_edge} onChange={(e) => save({ ...cfg, min_edge: (e.target as HTMLInputElement).value })} /></Field>
            </div>
            <div class="tiny dim">Funciona mientras POLY está abierto. Cada predicción se guarda antes del cierre y no se modifica. El marcador usa siempre el importe fijo para comparar; el piloto automático (arriba) opera con tu saldo ficticio.</div>
          </div>
        )}
        <div class="grid g2" style={{ gap: 8 }}>
          <div class="outcome-card" style={{ gap: 4 }}><span class="tiny dim">Acierto de dirección (N={stats.n})</span><b style={{ fontSize: 20 }}>{pctTxt(stats.direction_accuracy, 1)}</b><span class="tiny dim">mercado: {pctTxt(stats.market_direction_accuracy, 1)}</span></div>
          <div class="outcome-card" style={{ gap: 4 }}><span class="tiny dim">Brier POLY vs mercado</span><b style={{ fontSize: 20 }} class={stats.brier_model !== null && stats.brier_market !== null ? (stats.brier_model < stats.brier_market ? 'pos' : 'neg') : ''}>{stats.brier_model?.toFixed(3).replace('.', ',') ?? '—'}</b><span class="tiny dim">mercado {stats.brier_market?.toFixed(3).replace('.', ',') ?? '—'} (menor = mejor)</span></div>
          <div class="outcome-card" style={{ gap: 4 }}><span class="tiny dim">P&L simulado siguiendo a POLY</span><b style={{ fontSize: 20 }} class={Number(stats.trades.pnl) > 0 ? 'pos' : Number(stats.trades.pnl) < 0 ? 'neg' : ''}>{Number(stats.trades.pnl) > 0 ? '▲ +' : Number(stats.trades.pnl) < 0 ? '▼ ' : ''}{stats.trades.pnl.replace('.', ',')} USDC</b><span class="tiny dim">N={stats.trades.n} · ROI {roi === null ? '—' : pctTxt(roi, 1)} · DD {stats.trades.max_drawdown}</span></div>
          <div class="outcome-card" style={{ gap: 4 }}><span class="tiny dim">Ventanas sin operar</span><b style={{ fontSize: 20 }}>{stats.trades.no_trade}</b><span class="tiny dim">aciertos al operar {stats.trades.n ? `${stats.trades.wins}/${stats.trades.n}` : '—'}</span></div>
        </div>
        {stats.warning && <div class="tiny warnc">{stats.warning}</div>}
        {stats.calibration.n > 0 && <div style={{ display: 'flex', justifyContent: 'center' }}><Reliability buckets={stats.calibration.buckets} /></div>}
        {list.length === 0 ? <div class="small muted">Aún no hay predicciones registradas para este par. La primera llegará a {interval === '5m' ? cfg.seconds_before_close['5m'] : cfg.seconds_before_close['15m']} s del cierre de la ventana en curso.</div> : (
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Ventana</th><th>POLY</th><th>Acción</th><th>Resultado</th><th class="num">P&L</th></tr></thead>
              <tbody>
                {list.map((r) => {
                  const hit = r.winner ? (r.p_up >= 0.5 ? 'Up' : 'Down') === r.winner : null;
                  return (
                    <tr key={r.id}>
                      <td class="nowrap small">{scope === 'all' ? `${r.asset.toUpperCase()} ${r.interval} ` : ''}{r.window_start_utc.slice(11, 16)}</td>
                      <td class="small">{r.p_up >= 0.5 ? <span class="pos">▲ {pctTxt(r.p_up, 0)}</span> : <span class="neg">▼ {pctTxt(1 - r.p_up, 0)}</span>}</td>
                      <td class="small">{r.action === 'none' ? <span class="dim">—</span> : <Badge tone="acc">{r.action === 'up' ? 'Up' : 'Down'}</Badge>}</td>
                      <td class="small">{r.status === 'pendiente' ? <span class="dim">pendiente</span> : r.winner ? <span class={hit ? 'pos' : 'neg'}>{hit ? '✓' : '✗'} {r.winner}</span> : <span class="dim">sin resolución</span>}</td>
                      <td class="num small">{r.pnl === null ? '—' : `${Number(r.pnl) > 0 ? '+' : ''}${Number(r.pnl).toFixed(2).replace('.', ',')}`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div class="tiny dim">{stats.source === 'fixture-simulado' ? 'Fuente: SIMULADO. El marcador real empieza al usar la API.' : 'Fuente: API pública (sólo predicciones reales).'} {stats.last_tick ? `Última revisión ${stats.last_tick.at_utc.slice(11, 19)} UTC.` : ''}</div>
      </div>
    </Card>
  );
}

const usd2 = (v?: string | number | null) => (v === undefined || v === null || v === '' ? '—' : `${Number(v).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`);
const signed = (v?: string | number | null) => {
  if (v === undefined || v === null || v === '') return '—';
  const n = Number(v);
  return `${n > 0 ? '▲ +' : n < 0 ? '▼ −' : ''}${Math.abs(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

interface PaperSummary {
  balance: string; equity: string; base: string; total_pnl: string; total_return: number | null; realized_pnl: string; open_positions: number; open_cost: string;
  closed: number; wins: number; win_rate: number | null; max_drawdown: string; since_utc: string;
  manual: { n: number; wins: number; pnl: string; roi: number | null }; poly: { n: number; wins: number; pnl: string; roi: number | null };
  curve: { t: string; pnl: number }[];
}

type Mark = PaperPosition & { mark_bid: string | null; mark_value: string | null; unrealized_pnl: string | null };

function TradeBox({ asset, interval, cur, remaining, onDone }: { asset: Asset; interval: Interval; cur: NonNullable<UpDownLive['current']>; remaining: number; onDone: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState('10');
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<Mark[]>([]);
  const [closed, setClosed] = useState<PaperPosition[]>([]);
  const pair = `${asset}:${interval}`;
  const refresh = () => {
    call<Mark[]>('paper.live', { asset, interval }).then(setOpen).catch(() => {});
    call<PaperPosition[]>('paper.positions', { status: 'cerradas', pair, limit: 8 }).then(setClosed).catch(() => {});
  };
  useEffect(() => {
    call<{ stake: string }>('fw.config').then((c) => setAmount(c.stake)).catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    const on = () => refresh();
    window.addEventListener('poly:paper', on);
    const off = window.poly.onProgress((p) => p.task === 'forward' && refresh());
    return () => { clearInterval(t); window.removeEventListener('poly:paper', on); off(); };
  }, [pair]);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      const r = (await fn()) as PaperPosition;
      toast(r?.status === 'vendida' ? `${ok}: cobraste ${Number(r.payout).toFixed(2)} USDC · resultado ${signed(r.pnl)} USDC` : r && r.shares ? `${ok}: ${Number(r.shares).toFixed(2)} part. a ${Number(r.avg_price).toFixed(3)} · coste ${Number(r.cost).toFixed(2)} USDC${r.note ? ` · ${r.note}` : ''}` : ok);
      window.dispatchEvent(new Event('poly:paper'));
      refresh();
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const rec = cur.prediction?.recommendation;
  const closedWin = cur.status !== 'abierta' || remaining <= 5;
  return (
    <Card title="Operar con dinero ficticio" sub={`${asset.toUpperCase()} ${interval} · ventana ${cur.start_utc.slice(11, 16)}–${cur.end_utc.slice(11, 16)} UTC`}>
      <div class="stack">
        <div class="row wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Importe (USDC)"><input class="input" style={{ width: 120 }} value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} /></Field>
          <button class="btn buy-up" disabled={closedWin || !!busy || !cur.up?.ask} title={cur.up?.ask ? undefined : 'Nadie vende Up ahora mismo'} onClick={() => act('up', () => call('paper.buy', { asset, interval, side: 'Up', amount }), 'Compraste Up')}>{busy === 'up' ? <span class="spinner" /> : '▲'} Comprar Up · {price(cur.up?.ask, 2)}</button>
          <button class="btn buy-down" disabled={closedWin || !!busy || !cur.down?.ask} title={cur.down?.ask ? undefined : 'Nadie vende Down ahora mismo'} onClick={() => act('down', () => call('paper.buy', { asset, interval, side: 'Down', amount }), 'Compraste Down')}>{busy === 'down' ? <span class="spinner" /> : '▼'} Comprar Down · {price(cur.down?.ask, 2)}</button>
          <button class="btn follow" disabled={closedWin || !!busy || !rec || rec.action === 'none'} title={rec?.reason} onClick={() => act('poly', () => call('paper.followPoly', { asset, interval, amount }), 'Seguiste a POLY')}>⚡ Seguir a POLY{rec && rec.action !== 'none' ? ` (${rec.action === 'up' ? 'Up' : 'Down'})` : ' · no opera ahora'}</button>
        </div>
        <div class="tiny dim">Se compra al libro real del momento recorriendo los asks, con comisión {cur.prediction?.fee_rate ?? '0.07'}. Al cierre se cobra solo: 1 USDC por participación si aciertas, 0 si no. Puedes vender antes al mejor bid.</div>
        {open.length > 0 && (
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Posición</th><th>Origen</th><th class="num">Part.</th><th class="num">Precio</th><th class="num">Coste</th><th class="num">Valor ahora</th><th class="num">P&L</th><th /></tr></thead>
              <tbody>
                {open.map((p) => (
                  <tr key={p.id} class="new-row">
                    <td><b class={p.side === 'Up' ? 'pos' : 'neg'}>{p.side === 'Up' ? '▲ Up' : '▼ Down'}</b> <span class="tiny dim">{p.window_start_utc.slice(11, 16)}</span></td>
                    <td><Badge tone={p.origin === 'poly-auto' ? 'acc' : undefined}>{p.origin === 'poly-auto' ? 'POLY' : 'Manual'}</Badge></td>
                    <td class="num">{Number(p.shares).toFixed(2)}</td>
                    <td class="num">{Number(p.avg_price).toFixed(3)}</td>
                    <td class="num">{Number(p.cost).toFixed(2)}</td>
                    <td class="num">{p.mark_value ?? '—'}</td>
                    <td class={`num ${Number(p.unrealized_pnl) > 0 ? 'pos' : Number(p.unrealized_pnl) < 0 ? 'neg' : ''}`}><Flash k={p.unrealized_pnl}>{signed(p.unrealized_pnl)}</Flash></td>
                    <td><button class="btn sm" disabled={!!busy || closedWin} onClick={() => act(`s${p.id}`, () => call('paper.sell', { id: p.id }), 'Vendida')}>Vender</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {closed.length > 0 && (
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Cerradas ({pair.replace(':', ' ').toUpperCase()})</th><th>Origen</th><th>Resultado</th><th class="num">Coste</th><th class="num">Cobro</th><th class="num">P&L</th></tr></thead>
              <tbody>
                {closed.map((p) => (
                  <tr key={p.id}>
                    <td><span class={p.side === 'Up' ? 'pos' : 'neg'}>{p.side === 'Up' ? '▲' : '▼'} {p.side}</span> <span class="tiny dim">{p.window_start_utc.slice(11, 16)}</span></td>
                    <td><Badge tone={p.origin === 'poly-auto' ? 'acc' : undefined}>{p.origin === 'poly-auto' ? 'POLY' : 'Manual'}</Badge></td>
                    <td><Badge tone={p.status === 'ganada' ? 'pos' : p.status === 'perdida' ? 'neg' : undefined}>{p.status}</Badge></td>
                    <td class="num">{Number(p.cost).toFixed(2)}</td>
                    <td class="num">{p.payout === null ? '—' : Number(p.payout).toFixed(2)}</td>
                    <td class={`num ${Number(p.pnl) > 0 ? 'pos' : Number(p.pnl) < 0 ? 'neg' : ''}`}>{signed(p.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

