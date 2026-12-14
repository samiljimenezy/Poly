import { useEffect, useState } from 'preact/hooks';
import { call } from '../api';
import { num, pct, price, usd, utc } from '../format';
import type { Nav } from '../main';
import type { AnalysisResult, FeeInfo, MarketDetail, PricingBasis } from '../../shared/contracts';
import { Badge, Bars, Card, DataStamp, Empty, ErrorBox, Field, Icon, Loading, Notice, PageHeader, Seg, SignTag, useAsync, useToast, Money } from '../ui';

interface Compute {
  result: AnalysisResult;
  market_price_note: string;
  quote: { bid?: string; ask?: string; mid?: string; indicative?: string; spread?: string; depth?: string };
  captured_at_utc: string;
  source: string;
  fee: FeeInfo;
  scenarios?: {
    size: { stake: string; avg_price?: string; shares?: string; fill_pct: string; fee?: string; ev?: string; note?: string }[];
    exit: { exit_price: string; proceeds: string; exit_fee: string; pnl: string }[];
    probability: { probability: string; ev: string; expected_roi: string }[];
  };
}

export function Analyzer({ nav, marketId, tokenId }: { nav: Nav; marketId?: string; tokenId?: string }) {
  const toast = useToast();
  const view = useAsync(() => (marketId ? call<{ detail: MarketDetail; fetch_info: { from_cache: boolean; stale: boolean; fetched_at_utc: string; expires_at_utc: string } }>('markets.get', { market_id: marketId }) : Promise.resolve(null)), [marketId]);
  const [token, setToken] = useState(tokenId ?? '');
  const [prob, setProb] = useState('0.50');
  const [stake, setStake] = useState('100');
  const [basis, setBasis] = useState<PricingBasis>('orderbook_walk');
  const [manual, setManual] = useState('');
  const [slip, setSlip] = useState('0');
  const [feeA, setFeeA] = useState('');
  const [thesis, setThesis] = useState('');
  const [assump, setAssump] = useState('');
  const [mkTrade, setMkTrade] = useState(true);
  const [res, setRes] = useState<Compute | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showF, setShowF] = useState(false);

  useEffect(() => {
    call<Record<string, string>>('settings.get').then((s) => s.default_stake && setStake(s.default_stake)).catch(() => {});
  }, []);

  useEffect(() => {
    const d = view.data?.detail;
    if (!d) return;
    const valid = d.outcomes.filter((o) => o.outcome_token_id);
    if (!valid.find((o) => o.outcome_token_id === token)) setToken(tokenId && valid.find((o) => o.outcome_token_id === tokenId) ? tokenId : valid[0]?.outcome_token_id ?? '');
    const o = valid.find((x) => x.outcome_token_id === (token || tokenId));
    if (o && !o.ask) setBasis(o.indicative_price ? 'indicative' : 'manual');
  }, [view.data]);

  const req = { market_id: marketId!, outcome_token_id: token, basis, stake, user_probability: prob, manual_price: basis === 'manual' ? manual : undefined, slippage: slip || undefined, fee_assumption: feeA || undefined };

  useEffect(() => {
    if (!marketId || !token || !view.data) return;
    const t = setTimeout(() => {
      call<Compute>('analysis.compute', req).then((r) => { setRes(r); setErr(null); }, (e) => { setErr((e as Error).message); setRes(null); });
    }, 220);
    return () => clearTimeout(t);
  }, [marketId, token, basis, stake, prob, manual, slip, feeA, view.data]);

  if (!marketId) return (<><PageHeader title="Analizador" sub="Tu probabilidad frente al precio ejecutable: costes, escenarios y valor esperado." /><Card><Empty icon="analyzer" title="Elige un mercado">Abre la ficha de un mercado y pulsa «Analizar».<div class="mt"><button class="btn primary sm" onClick={() => nav({ screen: 'markets' })}>Ir a Mercados</button></div></Empty></Card></>);
  if (view.error && !view.data) return <ErrorBox error={view.error} onRetry={view.reload} />;
  if (!view.data) return <Loading rows={8} />;
  const d = view.data.detail;
  const outcome = d.outcomes.find((o) => o.outcome_token_id === token);
  const r = res?.result;

  const save = async () => {
    try {
      await call('analysis.save', { ...req, thesis, assumptions: assump, create_trade: mkTrade });
      toast(mkTrade ? 'Análisis guardado y operación simulada propuesta' : 'Análisis guardado en el diario');
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const be = Number(r?.breakeven_probability);
  const q = Number(prob.replace(',', '.'));

  return (
    <>
      <PageHeader title="Analizador" sub={d.question}>
        <DataStamp source={d.source} captured={view.data.fetch_info.fetched_at_utc} fromCache={view.data.fetch_info.from_cache} stale={view.data.fetch_info.stale} expires={view.data.fetch_info.expires_at_utc} />
        <button class="btn sm" onClick={() => nav({ screen: 'detail', marketId })}>Ver ficha</button>
      </PageHeader>

      <div class="an-grid">
        <Card title="Hipótesis" sub="posición LONG hipotética · sin órdenes reales">
          <div class="stack">
            <Field label="Resultado a comprar">
              <Seg value={token} options={d.outcomes.filter((o) => o.outcome_token_id).map((o) => [o.outcome_token_id, `${o.outcome_label} · ask ${price(o.ask)}`] as [string, string])} onChange={setToken} />
            </Field>
            <Field label={`Tu probabilidad de «${outcome?.outcome_label ?? '—'}»`} hint={<>Precio de mercado ≈ {price(outcome?.ask ?? outcome?.indicative_price)}: es una probabilidad implícita aproximada, no la verdadera.</>}>
              <div class="row">
                <input type="range" min="0" max="1" step="0.01" value={Number(prob.replace(',', '.')) || 0} onInput={(e) => setProb((e.target as HTMLInputElement).value)} />
                <input class="input" style={{ width: 90 }} value={prob} onInput={(e) => setProb((e.target as HTMLInputElement).value)} />
              </div>
            </Field>
            <Field label="Importe hipotético (USDC, sin comisión)">
              <input class="input" value={stake} onInput={(e) => setStake((e.target as HTMLInputElement).value)} />
            </Field>
            <Field label="Base de precio" hint={basis === 'orderbook_walk' ? 'Recorre los asks del libro actual: precio medio ejecutable con la profundidad visible.' : basis === 'best_ask' ? 'Asume ejecución completa al mejor ask: no verifica profundidad.' : basis === 'indicative' ? 'Precio indicativo de Gamma: NO ejecutable.' : 'Precio que tú introduces como hipótesis.'}>
              <Seg value={basis} options={[['orderbook_walk', 'Libro'], ['best_ask', 'Mejor ask'], ['indicative', 'Indicativo'], ['manual', 'Manual']]} onChange={setBasis} />
            </Field>
            {basis === 'manual' && <Field label="Precio manual (0–1)"><input class="input" value={manual} placeholder="0.42" onInput={(e) => setManual((e.target as HTMLInputElement).value)} /></Field>}
            {basis !== 'orderbook_walk' && <Field label="Deslizamiento supuesto (puntos de precio)" hint="Se suma al precio base. Ej.: 0.01 = un centavo por participación."><input class="input" value={slip} onInput={(e) => setSlip((e.target as HTMLInputElement).value)} /></Field>}
            <Field label="Comisión" hint={d.fee.note}>
              {d.fee.status === 'verified' ? (
                <div class="row"><Badge tone="acc">verificada</Badge><span class="small">tasa {d.fee.rate} × p × (1 − p) por participación</span></div>
              ) : (
                <div class="stack" style={{ gap: 6 }}>
                  <Badge tone="warn">estado: desconocida</Badge>
                  <input class="input" value={feeA} placeholder="Tasa supuesta, p.ej. 0.05 (vacío = no incluida)" onInput={(e) => setFeeA((e.target as HTMLInputElement).value)} />
                </div>
              )}
            </Field>
            <Field label="Argumento / tesis"><textarea class="input" value={thesis} onInput={(e) => setThesis((e.target as HTMLTextAreaElement).value)} placeholder="¿Por qué crees que tu probabilidad es mejor que la del mercado?" /></Field>
            <Field label="Supuestos"><textarea class="input" rows={2} value={assump} onInput={(e) => setAssump((e.target as HTMLTextAreaElement).value)} placeholder="Qué tendría que ser cierto; qué te haría cambiar de opinión." /></Field>
            <label class="check"><input type="checkbox" checked={mkTrade} onChange={(e) => setMkTrade((e.target as HTMLInputElement).checked)} />Crear también una operación simulada (estado «propuesta»)</label>
            <button class="btn primary" disabled={!r?.shares} onClick={save}><Icon name="journal" />Guardar en el diario</button>
          </div>
        </Card>

        <div class="stack">
          {err && <Notice tone="neg"><b>No se puede calcular:</b> {err}</Notice>}
          {!r && !err && <Card><Loading rows={5} /></Card>}
          {r && (
            <>
              <div class="grid g4">
                <Card><div class="kpi"><div class="label">Precio efectivo</div><div class="value">{price(r.effective_price, 4)}</div><div class="foot">{basisLabel(r.pricing_basis)}</div></div></Card>
                <Card><div class="kpi"><div class="label">Participaciones</div><div class="value">{num(r.shares, 2)}</div><div class="foot">Pagan 1 USDC c/u si ocurre</div></div></Card>
                <Card><div class="kpi"><div class="label">Pérdida máxima</div><div class="value neg">▼ <Money v={r.max_loss} /></div><div class="foot">= coste total (incl. comisión {usd(r.fee)} · {feeLabel(r.fee_status)})</div></div></Card>
                <Card><div class="kpi"><div class="label">Ganancia neta si ocurre</div><div class={`value ${Number(r.net_win) > 0 ? 'pos' : 'neg'}`}><SignTag v={r.net_win} /> <Money v={r.net_win} sign /></div><div class="foot">ROI {pct(r.roi, 1, true)}</div></div></Card>
              </div>
              <div class="grid g2">
                <Card title="Valor esperado según TU probabilidad" sub={`q = ${pct(prob.replace(',', '.'))}`}>
                  <div class="row between">
                    <div class={`kpi`} style={{ minHeight: 0 }}><div class={`value lg ${Number(r.expected_value) > 0 ? 'pos' : Number(r.expected_value) < 0 ? 'neg' : ''}`}><SignTag v={r.expected_value} /> <Money v={r.expected_value} sign /></div><div class="small muted">ROI esperado {pct(r.expected_roi, 1, true)} · edge {pct(r.edge, 1, true)}</div></div>
                  </div>
                  <div class="mt">
                    <div class="row between tiny dim"><span>0</span><span>Prob. de equilibrio {pct(be, 1)} · tuya {pct(q, 1)}</span><span>1</span></div>
                    <div class="probbar mt" style={{ marginTop: 8 }}>
                      <div class="m" style={{ left: `${be * 100}%`, background: 'var(--text-2)' }} title="Equilibrio" />
                      <div class="m" style={{ left: `${q * 100}%`, background: 'var(--accent)' }} title="Tu probabilidad" />
                    </div>
                    <div class="legend mt"><span><i style={{ background: 'var(--text-2)' }} />equilibrio (coste/participaciones)</span><span><i style={{ background: 'var(--accent)' }} />tu probabilidad</span></div>
                  </div>
                  <div class="tiny dim mt">El VE depende por completo de tu probabilidad. No es una predicción ni una recomendación.</div>
                </Card>
                <Card title="Cotización usada" sub={`capturada ${utc(res!.captured_at_utc)}`}>
                  <dl class="kv">
                    <dt>Mejor bid / ask</dt><dd>{price(res!.quote.bid)} / {price(res!.quote.ask)}</dd>
                    <dt>Spread</dt><dd>{price(res!.quote.spread)}</dd>
                    <dt>Profundidad ask</dt><dd>{res!.quote.depth ? `${num(res!.quote.depth, 0)} participaciones` : '—'}</dd>
                    <dt>Indicativo (Gamma)</dt><dd>{price(res!.quote.indicative)}</dd>
                    <dt>Ejecutado</dt><dd>{usd(r.stake_filled)} de {usd(stake)}</dd>
                  </dl>
                  <div class="tiny dim mt">{res!.market_price_note}</div>
                </Card>
              </div>
              {r.warnings.length > 0 && (
                <div class="stack" style={{ gap: 8 }}>
                  {r.warnings.map((w, i) => <Notice key={i} tone={/PROFUNDIDAD|DESCONOCIDA|SIMULADOS|caché|≤ 0/.test(w) ? 'warn' : undefined}>{w}</Notice>)}
                </div>
              )}
              <Card title="Fórmulas y supuestos" sub={r.formula_version} right={<button class="btn sm ghost" onClick={() => setShowF(!showF)}>{showF ? 'Ocultar' : 'Mostrar'}</button>}>
                {showF ? r.formulas.map((f) => <div key={f.name} class="formula"><b>{f.name}</b><code>{f.formula}</code><span class="mono">{f.value}</span></div>) : <div class="small muted">Todas las cifras se calculan con aritmética decimal en el proceso principal. Pulsa «Mostrar» para ver cada fórmula con sus valores.</div>}
              </Card>
              {res?.scenarios && (
                <div class="grid g2">
                  <Card title="Tamaño de posición y liquidez" sub="mismo libro, distintos importes">
                    <div class="tbl-wrap">
                      <table class="tbl">
                        <thead><tr><th class="num">Importe</th><th class="num">Precio medio</th><th class="num">% ejecutado</th><th class="num">VE</th><th>Nota</th></tr></thead>
                        <tbody>{res.scenarios.size.map((s) => <tr key={s.stake}><td class="num">{usd(s.stake)}</td><td class="num">{price(s.avg_price, 4)}</td><td class="num">{num(s.fill_pct, 0)} %</td><td class="num">{usd(s.ev, true)}</td><td class="small warnc">{s.note ?? ''}</td></tr>)}</tbody>
                      </table>
                    </div>
                  </Card>
                  <Card title="Salida antes de la resolución" sub="vender todo a un precio hipotético">
                    <Bars height={170} fmt={(v) => Math.round(v).toString()} items={res.scenarios.exit.map((x) => ({ label: price(x.exit_price, 2), value: Number(x.pnl), tone: Number(x.pnl) >= 0 ? 'pos' : 'neg' }))} />
                    <div class="tiny dim">P&L en USDC tras comisión de salida; no modela la profundidad de bids.</div>
                  </Card>
                  <Card title="Sensibilidad a tu probabilidad" class="span2">
                    <div class="grid g5">
                      {res.scenarios.probability.map((p) => (
                        <div key={p.probability} class="outcome-card" style={{ gap: 4 }}>
                          <span class="tiny dim">q = {pct(p.probability, 0)}</span>
                          <b class={Number(p.ev) > 0 ? 'pos' : Number(p.ev) < 0 ? 'neg' : ''}><SignTag v={p.ev} /> {usd(p.ev, true)}</b>
                          <span class="tiny dim">ROI esp. {pct(p.expected_roi, 1, true)}</span>
                        </div>
                      ))}
                    </div>
                  </Card>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function basisLabel(b: PricingBasis) {
  return { orderbook_walk: 'Recorrido del libro (ejecutable)', best_ask: 'Mejor ask + deslizamiento', indicative: 'Indicativo (no ejecutable)', manual: 'Manual (hipótesis)' }[b];
}
function feeLabel(s: string) {
  return { verified: 'verificada', user_input: 'supuesta por ti', unknown: 'DESCONOCIDA, no incluida' }[s] ?? s;
}
