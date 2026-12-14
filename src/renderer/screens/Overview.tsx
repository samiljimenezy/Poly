import { call } from '../api';
import { ago, day, num, pct, price, usd, utc } from '../format';
import type { Nav } from '../main';
import { AccountCard } from './UpDown';
import { Badge, Card, Empty, ErrorBox, Gauge, Icon, Loading, Notice, PageHeader, SignTag, Spark, useAsync, Money } from '../ui';

interface Summary {
  watchlist: { market_id: string; question: string; added_at_utc: string; pinned: number }[];
  recent_analyses: { id: string; market_id: string; question: string; outcome_label: string; user_probability: string; effective_price: string | null; created_at_utc: string; result: { expected_value?: string; fee_status: string }; rules_changed_since: boolean; data_source: string; resolution: string | null }[];
  counts: Record<string, number>;
  metrics: {
    analyses: number; period: { from: string | null; to: string | null }; trades_by_state: Record<string, number>;
    settled: { n: number; pnl: string; roi: number | null; hit_rate: number | null };
    calibration: { n: number; brier_user: number | null; brier_market: number | null; n_market: number };
  };
  data_status: { source: string; last_ok_utc: string | null; last_error: string | null; last_error_utc: string | null; cache: { entries: number; expired: number; bytes: number } };
}

export function Overview({ nav }: { nav: Nav }) {
  const s = useAsync(() => call<Summary>('dashboard.summary'), []);
  const trades = useAsync(() => call<{ pnl: string | null; state: string; updated_at_utc: string }[]>('trades.list'), []);
  if (s.error && !s.data) return <ErrorBox error={s.error} onRetry={s.reload} />;
  if (!s.data) return <Loading rows={6} />;
  const d = s.data;
  const m = d.metrics;
  const settledPnls = (trades.data ?? []).filter((t) => t.pnl !== null).reverse();
  let cum = 0;
  const curve = [0, ...settledPnls.map((t) => (cum += Number(t.pnl)))];
  const period = m.period.from ? `${day(m.period.from)} – ${day(m.period.to)}` : 'sin registros';
  const ds = d.data_status;
  const sim = ds.source === 'fixture-simulado';

  return (
    <>
      <PageHeader title="Resumen" sub="Tu watchlist, análisis recientes y el estado de los datos.">
        <button class="btn" onClick={s.reload}><Icon name="refresh" />Actualizar</button>
      </PageHeader>

      <div class="grid mb" style={{ gridTemplateColumns: 'minmax(320px, 1fr) minmax(0, 2fr)' }}>
        <AccountCard />
        <Card title="Up/Down" sub="donde POLY predice y opera con dinero ficticio">
          <div class="stack">
            <div class="small muted">Abre Up/Down para ver la predicción de la ventana actual, comprar Up o Down con dinero ficticio o dejar que POLY opere solo. Tus ganancias aparecen en la cuenta ficticia.</div>
            <div><button class="btn primary" onClick={() => nav({ screen: 'updown' })}><Icon name="updown" />Ir a Up/Down</button></div>
          </div>
        </Card>
      </div>

      <div class="grid g4 mb">
        <Card>
          <div class="kpi">
            <div class="label">P&L simulado (Diario) <Badge>N={m.settled.n}</Badge></div>
            <div class={`value lg ${Number(m.settled.pnl) > 0 ? 'pos' : Number(m.settled.pnl) < 0 ? 'neg' : ''}`}><SignTag v={m.settled.pnl} /> <Money v={m.settled.pnl} sign /></div>
            <Spark values={curve} />
            <div class="foot">Operaciones simuladas cerradas/resueltas · {period}. No es rendimiento real.</div>
          </div>
        </Card>
        <Card>
          <div class="kpi">
            <div class="label">Acierto simulado <Badge>N={m.settled.n}</Badge></div>
            <Gauge value={m.settled.hit_rate} label={m.settled.hit_rate === null ? '—' : pct(m.settled.hit_rate, 0)} sub={m.settled.roi === null ? 'ROI —' : `ROI ${pct(m.settled.roi, 1, true)}`} />
            <div class="foot">Proporción de operaciones con P&L &gt; 0.</div>
          </div>
        </Card>
        <Card>
          <div class="kpi">
            <div class="label">Calibración (Brier) <Badge>N={m.calibration.n}</Badge></div>
            <div class="value">{m.calibration.brier_user === null ? '—' : num(m.calibration.brier_user, 3)}</div>
            <div class="mini">
              <div><span>Tuyo</span><b>{m.calibration.brier_user === null ? '—' : num(m.calibration.brier_user, 3)}</b></div>
              <div><span>Mercado (N={m.calibration.n_market})</span><b>{m.calibration.brier_market === null ? '—' : num(m.calibration.brier_market, 3)}</b></div>
            </div>
            <div class="foot">Menor es mejor. Requiere mercados resueltos registrados.</div>
          </div>
        </Card>
        <Card>
          <div class="kpi">
            <div class="label">Diario</div>
            <div class="value">{m.analyses} <span class="small muted">análisis</span></div>
            <div class="mini">
              <div><span>Propuestas</span><b>{m.trades_by_state.propuesta ?? 0}</b></div>
              <div><span>Simuladas</span><b>{m.trades_by_state.simulada ?? 0}</b></div>
              <div><span>Cerradas</span><b>{m.trades_by_state.cerrada ?? 0}</b></div>
              <div><span>Resueltas</span><b>{m.trades_by_state.resuelta ?? 0}</b></div>
            </div>
          </div>
        </Card>
      </div>

      <div class="grid g3">
        <Card class="span2" title="Análisis recientes" right={<button class="btn sm ghost" onClick={() => nav({ screen: 'journal' })}>Ver diario →</button>}>
          {d.recent_analyses.length === 0 ? (
            <Empty icon="analyzer" title="Aún no hay análisis">Abre un mercado, introduce tu probabilidad y guarda el análisis en el diario.<div class="mt"><button class="btn primary sm" onClick={() => nav({ screen: 'markets' })}>Explorar mercados</button></div></Empty>
          ) : (
            <div class="tbl-wrap">
              <table class="tbl">
                <thead><tr><th>Fecha</th><th>Mercado</th><th>Resultado</th><th class="num">Tu prob.</th><th class="num">Precio efectivo</th><th class="num">Valor esperado</th><th>Estado</th></tr></thead>
                <tbody>
                  {d.recent_analyses.map((a) => (
                    <tr key={a.id} class="click" onClick={() => nav({ screen: 'detail', marketId: a.market_id })}>
                      <td class="nowrap dim">{utc(a.created_at_utc)}</td>
                      <td class="q">{a.question}</td>
                      <td><Badge>{a.outcome_label}</Badge></td>
                      <td class="num">{pct(a.user_probability)}</td>
                      <td class="num">{price(a.effective_price)}</td>
                      <td class="num"><SignTag v={a.result.expected_value} /> {usd(a.result.expected_value, true)}</td>
                      <td>
                        <div class="row wrap">
                          {a.data_source === 'fixture-simulado' && <Badge tone="warn">Simulado</Badge>}
                          {a.rules_changed_since && <Badge tone="neg">▲ Reglas cambiaron</Badge>}
                          {a.resolution && <Badge tone={a.resolution === 'ocurrió' ? 'pos' : 'neg'}>{a.resolution}</Badge>}
                          {a.result.fee_status === 'unknown' && <Badge tone="warn">Comisión ?</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div class="stack">
          <Card title="Estado de los datos">
            <dl class="kv">
              <dt>Fuente</dt><dd>{sim ? <Badge tone="warn">Simulado (fixtures)</Badge> : <Badge tone="acc">gamma-api · clob · data-api</Badge>}</dd>
              <dt>Última respuesta OK</dt><dd>{ds.last_ok_utc ? `${utc(ds.last_ok_utc)} (${ago(ds.last_ok_utc)})` : '—'}</dd>
              <dt>Último error</dt><dd>{ds.last_error ? <span class="neg">▼ {ds.last_error.slice(0, 120)}</span> : <span class="dim">ninguno en esta sesión</span>}</dd>
              <dt>Caché</dt><dd>{ds.cache.entries} entradas · {ds.cache.expired} vencidas · {num(ds.cache.bytes / 1024, 0)} KB</dd>
            </dl>
            {sim && <div class="mt"><Notice tone="warn">Modo demostración activo. Desactívalo en Ajustes para usar la API pública de Polymarket.</Notice></div>}
          </Card>
          <Card title="Watchlist" sub={`${d.watchlist.length} mercados`}>
            {d.watchlist.length === 0 ? (
              <Empty icon="star" title="Watchlist vacía">Marca mercados con ★ desde su ficha.</Empty>
            ) : (
              <div class="stack" style={{ gap: 6 }}>
                {d.watchlist.map((w) => (
                  <div key={w.market_id} class="row" style={{ gap: 4 }}>
                    <button class="btn ghost" style={{ flex: 1, justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', textAlign: 'left', whiteSpace: 'normal' }} onClick={() => nav({ screen: 'detail', marketId: w.market_id })}>
                      <span class="acc"><Icon name="starFill" size={14} /></span>
                      <span style={{ flex: 1 }}>{w.question}</span>
                      <span class="tiny dim">#{w.market_id}</span>
                    </button>
                    <button class={`btn sm ${w.pinned ? 'primary' : 'ghost'}`} title={w.pinned ? 'Desfijar' : 'Fijar arriba'} aria-pressed={!!w.pinned}
                      onClick={async () => { await call('watch.pin', { market_id: w.market_id, pinned: !w.pinned }); s.reload(); }}>{w.pinned ? 'Fijado' : 'Fijar'}</button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
