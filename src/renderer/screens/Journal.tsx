import { useState } from 'preact/hooks';
import { call } from '../api';
import { day, num, pct, price, usd, utc } from '../format';
import type { Nav } from '../main';
import { Badge, Bars, Card, Empty, ErrorBox, Field, Icon, Loading, Modal, Notice, PageHeader, Reliability, SignTag, useAsync, useToast, Money } from '../ui';

interface Trade { id: string; analysis_id: string; market_id: string; question: string; outcome_label: string; state: string; entry_price: string | null; shares: string | null; entry_cost: string | null; exit_price: string | null; resolution: string | null; pnl: string | null; user_probability: string; created_at_utc: string; updated_at_utc: string }
interface Metrics {
  analyses: number; period: { from: string | null; to: string | null }; trades_by_state: Record<string, number>;
  settled: { n: number; pnl: string; cost: string; roi: number | null; hit_rate: number | null };
  distribution: { from: number; to: number; n: number }[];
  calibration: { n: number; brier_user: number | null; brier_market: number | null; n_market: number; buckets: { from: number; to: number; n: number; mean_forecast: number; observed: number }[]; warning?: string };
}
interface AnalysisRow { id: string; market_id: string; question: string; outcome_label: string; user_probability: string; effective_price: string | null; stake: string; created_at_utc: string; data_source: string; thesis: string; rules_changed_since: boolean; resolution: string | null; result: { expected_value?: string; max_loss?: string; fee_status: string } }

const STATE_TONE: Record<string, 'acc' | 'warn' | 'pos' | undefined> = { propuesta: undefined, simulada: 'acc', cerrada: 'warn', resuelta: 'pos' };

export function Journal({ nav }: { nav: Nav }) {
  const toast = useToast();
  const m = useAsync(() => call<Metrics>('journal.metrics'), []);
  const t = useAsync(() => call<Trade[]>('trades.list'), []);
  const a = useAsync(() => call<AnalysisRow[]>('analysis.list'), []);
  const [closing, setClosing] = useState<Trade | null>(null);
  const [resolving, setResolving] = useState<Trade | null>(null);
  const [exitPx, setExitPx] = useState('');
  const [feeRate, setFeeRate] = useState('0');
  type Sug = { trade_id: string; market_id: string; question: string; outcome_label: string; resolution: 'gana' | 'pierde'; winner_token_id: string; basis: string };
  const [sug, setSug] = useState<{ suggestions: Sug[]; pending: { trade_id: string; question: string; reason: string }[] } | null>(null);
  const [sugBusy, setSugBusy] = useState(false);
  const findRes = async () => {
    setSugBusy(true);
    try { setSug(await call('trades.suggestResolutions')); } catch (e) { toast((e as Error).message, true); } finally { setSugBusy(false); }
  };
  const reload = () => { m.reload(); t.reload(); a.reload(); };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); reload(); } catch (e) { toast((e as Error).message, true); }
  };
  const exp = async (kind: string) => {
    try { const p = await call<string | null>('data.export', { kind }); if (p) toast(`Exportado: ${p}`); } catch (e) { toast((e as Error).message, true); }
  };

  if (m.error && !m.data) return <ErrorBox error={m.error} onRetry={reload} />;
  if (!m.data) return <Loading rows={6} />;
  const md = m.data;
  const period = md.period.from ? `${day(md.period.from)} – ${day(md.period.to)}` : 'sin registros';

  return (
    <>
      <PageHeader title="Diario" sub="Hipótesis, operaciones simuladas y resultados. Nada de lo registrado es una operación real.">
        <button class="btn sm" onClick={() => exp('csv-analyses')}><Icon name="download" />CSV análisis</button>
        <button class="btn sm" onClick={() => exp('csv-trades')}><Icon name="download" />CSV operaciones</button>
        <button class="btn sm" onClick={() => exp('json')}><Icon name="download" />JSON completo</button>
      </PageHeader>

      <div class="grid g4 mb">
        <Card><div class="kpi"><div class="label">Análisis registrados</div><div class="value">{md.analyses}</div><div class="foot">Período: {period}</div></div></Card>
        <Card><div class="kpi"><div class="label">P&L simulado <Badge>N={md.settled.n}</Badge></div><div class={`value ${Number(md.settled.pnl) > 0 ? 'pos' : Number(md.settled.pnl) < 0 ? 'neg' : ''}`}><SignTag v={md.settled.pnl} /> <Money v={md.settled.pnl} sign /></div><div class="foot">sobre {usd(md.settled.cost)} de coste · {period}</div></div></Card>
        <Card><div class="kpi"><div class="label">ROI simulado <Badge>N={md.settled.n}</Badge></div><div class="value">{md.settled.roi === null ? '—' : pct(md.settled.roi, 1, true)}</div><div class="foot">Acierto {md.settled.hit_rate === null ? '—' : pct(md.settled.hit_rate, 0)}</div></div></Card>
        <Card><div class="kpi"><div class="label">Brier tuyo vs mercado <Badge>N={md.calibration.n}</Badge></div><div class="value">{md.calibration.brier_user === null ? '—' : num(md.calibration.brier_user, 3)} <span class="small muted">vs {md.calibration.brier_market === null ? '—' : num(md.calibration.brier_market, 3)}</span></div><div class="foot">Menor es mejor · mercado = precio efectivo al analizar (N={md.calibration.n_market})</div></div></Card>
      </div>
      {md.settled.n > 0 && md.settled.n < 30 && <div class="mb"><Notice tone="warn">Muestra pequeña (N={md.settled.n}). Ninguna métrica permite concluir que exista ventaja.</Notice></div>}

      <div class="grid g3 mb">
        <Card title="Operaciones simuladas" class="span2" sub={`${t.data?.length ?? 0} en total`} right={<button class="btn sm" disabled={sugBusy} onClick={findRes}>{sugBusy ? <span class="spinner" /> : <Icon name="refresh" />}Buscar resoluciones</button>}>
          {!t.data ? <Loading /> : t.data.length === 0 ? <Empty icon="journal" title="Sin operaciones simuladas">Guarda un análisis marcando «Crear operación simulada».</Empty> : (
            <div class="tbl-wrap">
              <table class="tbl">
                <thead><tr><th>Mercado</th><th>Resultado</th><th>Estado</th><th class="num">Entrada</th><th class="num">Part.</th><th class="num">Coste</th><th class="num">P&L</th><th /></tr></thead>
                <tbody>
                  {t.data.map((x) => (
                    <tr key={x.id}>
                      <td class="q"><a onClick={() => nav({ screen: 'detail', marketId: x.market_id })}>{x.question}</a><div class="tiny dim">{utc(x.updated_at_utc)}</div></td>
                      <td><Badge>{x.outcome_label}</Badge></td>
                      <td><Badge tone={STATE_TONE[x.state]}>{x.state}{x.resolution ? ` · ${x.resolution}` : ''}</Badge></td>
                      <td class="num">{price(x.entry_price, 4)}</td>
                      <td class="num">{num(x.shares, 2)}</td>
                      <td class="num">{usd(x.entry_cost)}</td>
                      <td class="num">{x.pnl === null ? '—' : <><SignTag v={x.pnl} /> {usd(x.pnl, true)}</>}</td>
                      <td class="nowrap">
                        {x.state === 'propuesta' && <button class="btn sm" onClick={() => act(() => call('trades.simulate', { id: x.id }), 'Entrada simulada registrada')}>Simular entrada</button>}
                        {x.state === 'simulada' && <><button class="btn sm" onClick={() => { setClosing(x); setExitPx(''); }}>Cerrar</button> <button class="btn sm" onClick={() => setResolving(x)}>Resolver</button></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div class="stack">
          <Card title="Calibración" sub={`N=${md.calibration.n}`}>
            {md.calibration.n === 0 ? <Empty title="Sin mercados resueltos">Registra resoluciones para medir tu calibración.</Empty> : <Reliability buckets={md.calibration.buckets} />}
            {md.calibration.warning && <div class="tiny warnc mt">{md.calibration.warning}</div>}
          </Card>
          <Card title="Distribución de P&L" sub={`N=${md.settled.n}`}>
            <Bars height={130} items={md.distribution.map((b) => ({ label: b.to === Infinity ? `>${b.from}` : b.from === -Infinity ? `<${b.to}` : `${b.from}`, value: b.n, tone: b.to <= 0 ? 'neg' : b.from >= 0 ? 'pos' : undefined }))} />
          </Card>
        </div>
      </div>

      <Card title="Análisis" sub="instantáneas inmutables con reglas y cotización">
        {!a.data ? <Loading /> : a.data.length === 0 ? <Empty icon="analyzer" title="Sin análisis" /> : (
          <div class="tbl-wrap">
            <table class="tbl">
              <thead><tr><th>Fecha (UTC)</th><th>Mercado</th><th>Resultado</th><th class="num">Tu prob.</th><th class="num">Precio ef.</th><th class="num">Importe</th><th class="num">VE</th><th>Estado</th></tr></thead>
              <tbody>
                {a.data.map((x) => (
                  <tr key={x.id} class="click" onClick={() => nav({ screen: 'detail', marketId: x.market_id })} title={x.thesis}>
                    <td class="nowrap dim">{utc(x.created_at_utc)}</td>
                    <td class="q">{x.question}</td>
                    <td><Badge>{x.outcome_label}</Badge></td>
                    <td class="num">{pct(x.user_probability)}</td>
                    <td class="num">{price(x.effective_price, 4)}</td>
                    <td class="num">{usd(x.stake)}</td>
                    <td class="num"><SignTag v={x.result.expected_value} /> {usd(x.result.expected_value, true)}</td>
                    <td><div class="row wrap">
                      {x.data_source === 'fixture-simulado' && <Badge tone="warn">Simulado</Badge>}
                      {x.rules_changed_since && <Badge tone="neg">▲ Reglas cambiaron</Badge>}
                      {x.resolution && <Badge tone={x.resolution === 'ocurrió' ? 'pos' : 'neg'}>{x.resolution}</Badge>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {sug && (
        <Modal title="Resoluciones encontradas en la fuente" onClose={() => setSug(null)}>
          <div class="stack">
            {sug.suggestions.length === 0 ? <div class="small muted">Ninguna operación simulada abierta tiene resolución publicada todavía.</div> : (
              <>
                <Notice>Propuesta según outcomePrices 1/0 del mercado cerrado. Revisa y confirma.</Notice>
                {sug.suggestions.map((x) => (
                  <div key={x.trade_id} class="row between small">
                    <span style={{ flex: 1 }}>{x.question} · «{x.outcome_label}»</span>
                    <Badge tone={x.resolution === 'gana' ? 'pos' : 'neg'}>{x.resolution === 'gana' ? '▲ ocurrió' : '▼ no ocurrió'}</Badge>
                  </div>
                ))}
              </>
            )}
            {sug.pending.length > 0 && <div class="tiny dim">{sug.pending.length} pendiente(s): {[...new Set(sug.pending.map((p) => p.reason))].join(', ')}</div>}
            <div class="row">
              <button class="btn" onClick={() => setSug(null)}>Cerrar</button>
              {sug.suggestions.length > 0 && <button class="btn primary" onClick={() => act(async () => { await call('trades.applyResolutions', { items: sug.suggestions.map((x) => ({ trade_id: x.trade_id, market_id: x.market_id, winner_token_id: x.winner_token_id, resolution: x.resolution })) }); setSug(null); }, 'Resoluciones aplicadas')}>Confirmar {sug.suggestions.length}</button>}
            </div>
          </div>
        </Modal>
      )}
      {closing && (
        <Modal title="Cerrar operación simulada" onClose={() => setClosing(null)}>
          <div class="stack">
            <div class="small muted">{closing.question} · {closing.outcome_label} · {num(closing.shares, 2)} participaciones · coste {usd(closing.entry_cost)}</div>
            <Field label="Precio de salida (0–1)" hint="Usa el mejor bid real del momento; no el último precio negociado."><input class="input" value={exitPx} onInput={(e) => setExitPx((e.target as HTMLInputElement).value)} placeholder="0.55" /></Field>
            <Field label="Tasa de comisión de salida" hint="Usa la tasa verificada del mercado o tu supuesto."><input class="input" value={feeRate} onInput={(e) => setFeeRate((e.target as HTMLInputElement).value)} /></Field>
            <div class="row"><button class="btn" onClick={() => setClosing(null)}>Cancelar</button><button class="btn primary" onClick={() => act(async () => { await call('trades.close', { id: closing.id, exit_price: exitPx, fee_rate: feeRate }); setClosing(null); }, 'Operación cerrada (simulada)')}>Cerrar</button></div>
          </div>
        </Modal>
      )}
      {resolving && (
        <Modal title="Registrar resolución" onClose={() => setResolving(null)}>
          <div class="stack">
            <div class="small muted">{resolving.question} · posición en «{resolving.outcome_label}»</div>
            <Notice>Verifica la resolución en la fuente oficial. «Cancelado» asume devolución del coste (supuesto documentado).</Notice>
            <div class="grid g2">
              {(['gana', 'pierde', '50-50', 'cancelado'] as const).map((r) => (
                <button key={r} class="btn" onClick={() => act(async () => { await call('trades.resolve', { id: resolving.id, resolution: r }); setResolving(null); }, 'Resolución registrada')}>{r === 'gana' ? `▲ «${resolving.outcome_label}» ocurrió` : r === 'pierde' ? `▼ «${resolving.outcome_label}» no ocurrió` : r}</button>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
