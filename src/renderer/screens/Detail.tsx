import { useEffect, useState } from 'preact/hooks';
import { call } from '../api';
import { big, num, price, STATUS_LABEL, until, utc } from '../format';
import type { Nav } from '../main';
import type { MarketDetail, OrderBook, PriceHistory } from '../../shared/contracts';
import { Badge, Card, DataStamp, Empty, ErrorBox, Field, Flags, Icon, LineChart, Loading, Notice, PageHeader, Seg, useAsync, useToast } from '../ui';

interface RulesSnap { id: string; captured_at_utc: string; text: string; resolution_source: string | null; clarifications: string; content_hash: string; source_url: string | null; source: string }
interface View {
  detail: MarketDetail; books: OrderBook[]; rules_snapshot: RulesSnap | null; rules_changed: boolean; rules_diff?: { added: string[]; removed: string[] };
  previous_snapshot_at_utc?: string; in_watchlist: boolean; notes: { id: string; body: string; created_at_utc: string; updated_at_utc: string }[];
  fetch_info: { from_cache: boolean; stale: boolean; fetched_at_utc: string; expires_at_utc: string; error?: string; book_error?: string };
}

export function Detail({ nav, marketId }: { nav: Nav; marketId?: string }) {
  const [force, setForce] = useState(0);
  const v = useAsync(() => (marketId ? call<View>('markets.get', { market_id: marketId, force: force > 0 }) : Promise.resolve(null)), [marketId, force]);
  const toast = useToast();
  const [tab, setTab] = useState<'reglas' | 'interpretacion' | 'notas' | 'ids'>('reglas');

  if (!marketId) return (<><PageHeader title="Detalle" sub="Ficha de mercado: reglas originales, cotizaciones y gráfico." /><Card><Empty icon="detail" title="Ningún mercado seleccionado">Elige uno en Mercados o en tu watchlist.<div class="mt"><button class="btn primary sm" onClick={() => nav({ screen: 'markets' })}>Ir a Mercados</button></div></Empty></Card></>);
  if (v.error && !v.data) return <ErrorBox error={v.error} onRetry={v.reload} />;
  if (!v.data) return <Loading rows={8} />;
  const { detail: d, fetch_info: fi } = v.data;

  const toggleWatch = async () => {
    const on = await call<boolean>('watch.toggle', { market_id: d.market_id, question: d.question, event_id: d.event_id || undefined });
    toast(on ? 'Añadido a la watchlist' : 'Quitado de la watchlist');
    v.reload();
  };

  return (
    <>
      <PageHeader title={d.question.length > 90 ? d.question.slice(0, 88) + '…' : d.question} sub={`${d.event_title}${d.category ? ` · ${d.category}` : ''}`}>
        <DataStamp source={d.source} captured={fi.fetched_at_utc} fromCache={fi.from_cache} stale={fi.stale} expires={fi.expires_at_utc} />
      </PageHeader>

      <div class="row wrap mb between">
        <div class="row wrap">
          <Badge tone={d.status === 'open' ? 'acc' : undefined}>{STATUS_LABEL[d.status]}</Badge>
          <span class="small muted">Cierre: {utc(d.close_at_utc)} ({until(d.close_at_utc)})</span>
          <Flags flags={d.quality_flags} />
        </div>
        <div class="row">
          <button class="btn" onClick={toggleWatch}><span class={v.data.in_watchlist ? 'acc' : ''}><Icon name={v.data.in_watchlist ? 'starFill' : 'star'} /></span>{v.data.in_watchlist ? 'En watchlist' : 'Watchlist'}</button>
          <button class="btn" onClick={() => setForce((x) => x + 1)} disabled={v.loading}>{v.loading ? <span class="spinner" /> : <Icon name="refresh" />}Actualizar</button>
          {d.url && d.source !== 'fixture-simulado' && <button class="btn" onClick={() => call('app.openExternal', { url: d.url })}><Icon name="ext" />Polymarket</button>}
        </div>
      </div>

      {fi.stale && <div class="mb"><Notice tone="neg" icon="offline"><b>Sin conexión:</b> datos de caché capturados {utc(fi.fetched_at_utc)}. No los uses para decidir sin actualizar. {fi.error}</Notice></div>}
      {v.data.rules_changed && <div class="mb"><Notice tone="neg"><b>Las reglas cambiaron</b> desde la instantánea anterior ({utc(v.data.previous_snapshot_at_utc)}). Revisa la pestaña Reglas; los análisis previos quedan marcados.</Notice></div>}
      {fi.book_error && <div class="mb"><Notice tone="warn">No se pudo obtener el libro de órdenes: {fi.book_error}. Sólo hay precios indicativos.</Notice></div>}

      <div class="grid g3 mb">
        {d.outcomes.map((o) => {
          const book = v.data!.books.find((b) => b.token_id === o.outcome_token_id);
          const spread = o.bid && o.ask ? Number(o.ask) - Number(o.bid) : null;
          return (
            <div key={o.outcome_label + o.outcome_token_id} class="outcome-card">
              <div class="row between">
                <b style={{ fontSize: 15 }}>{o.outcome_label}</b>
                <Badge title="Precio indicativo de Gamma: no ejecutable">indicativo {price(o.indicative_price)}</Badge>
              </div>
              <div class="grid g3" style={{ gap: 8 }}>
                <div><div class="tiny dim">Mejor bid</div><div class="big">{price(o.bid)}</div></div>
                <div><div class="tiny dim">Mejor ask</div><div class="big acc">{price(o.ask)}</div></div>
                <div><div class="tiny dim">Medio</div><div class="big">{price(o.mid)}</div></div>
              </div>
              <div class="row wrap small muted">
                <span>Spread {spread === null ? '—' : price(spread)}</span>·
                <span>Profundidad ask {o.available_depth ? `${big(o.available_depth)} part.` : '—'}</span>·
                <span>{book ? `${book.asks.length} niveles` : 'sin libro'}</span>
              </div>
              <div class="tiny dim mono break" title="ID de token del resultado">token {o.outcome_token_id || '— (no fiable)'}</div>
              <button class="btn primary" disabled={!o.outcome_token_id || d.status !== 'open'} onClick={() => nav({ screen: 'analyzer', marketId: d.market_id, tokenId: o.outcome_token_id })}>
                <Icon name="analyzer" />Analizar {o.outcome_label}
              </button>
            </div>
          );
        })}
        <Card title="Mercado">
          <dl class="kv">
            <dt>Volumen total</dt><dd>{d.volume ? `${big(d.volume)} USDC` : '— (no facilitado)'}</dd>
            <dt>Volumen 24 h</dt><dd>{d.volume_24h ? `${big(d.volume_24h)} USDC` : '—'}</dd>
            <dt>Liquidez</dt><dd>{d.liquidity ? `${big(d.liquidity)} USDC` : '—'}</dd>
            <dt>Comisión</dt><dd>{d.fee.status === 'verified' ? <><Badge tone="acc">verificada</Badge> tasa {d.fee.rate}</> : <Badge tone="warn">desconocida</Badge>}<div class="tiny dim">{d.fee.note}</div></dd>
            <dt>Actualizado (fuente)</dt><dd>{utc(d.updated_at_utc)}</dd>
          </dl>
          <div class="tiny dim mt">El precio es una probabilidad implícita aproximada; no equivale a la probabilidad verdadera.</div>
        </Card>
      </div>

      <PriceChart outcomes={d.outcomes} />

      <Card class="mt">
        <div class="tabs">
          {([['reglas', 'Reglas originales'], ['interpretacion', 'Interpretación'], ['notas', `Notas (${v.data.notes.length})`], ['ids', 'Identificadores y resolución']] as const).map(([k, l]) => (
            <button key={k} class={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
        {tab === 'reglas' && <RulesTab view={v.data} />}
        {tab === 'interpretacion' && <InterpretationTab view={v.data} />}
        {tab === 'notas' && <NotesTab view={v.data} reload={v.reload} />}
        {tab === 'ids' && <IdsTab view={v.data} />}
      </Card>
    </>
  );
}

function PriceChart({ outcomes }: { outcomes: MarketDetail['outcomes'] }) {
  const [interval, setInterval_] = useState<'1d' | '1w' | '1m' | 'max'>('1m');
  const withTokens = outcomes.filter((o) => o.outcome_token_id).slice(0, 2);
  const h = useAsync(() => Promise.all(withTokens.map((o) => call<PriceHistory>('markets.history', { token_id: o.outcome_token_id, interval }))), [interval, withTokens.map((o) => o.outcome_token_id).join()]);
  const colors = ['var(--accent)', '#C9D4E0'];
  return (
    <Card title="Histórico de precios" sub="cada resultado con su propio token (no se deriva NO = 1 − YES)" right={<Seg value={interval} options={[['1d', '1 día'], ['1w', '1 sem'], ['1m', '1 mes'], ['max', 'Máx']]} onChange={setInterval_} />}>
      {withTokens.length === 0 ? <Empty title="Sin tokens fiables" /> : h.error ? <ErrorBox error={h.error} onRetry={h.reload} /> : !h.data ? <Loading /> : (
        <>
          <LineChart yMin={0} yMax={1} yFmt={(x) => x.toFixed(2)} series={h.data.map((s, i) => ({ name: withTokens[i]!.outcome_label, color: colors[i]!, points: s.points.map((p) => ({ x: p.t, y: p.price })) }))} />
          <div class="tiny dim mt">Fuente: {h.data[0]?.source} · capturado {utc(h.data[0]?.captured_at_utc)} · {h.data[0]?.points.length ?? 0} puntos{h.data[0]?.note ? ` · ${h.data[0].note}` : ''}. El timestamp es el inicio de cada intervalo.</div>
        </>
      )}
    </Card>
  );
}

function RulesTab({ view }: { view: View }) {
  const s = view.rules_snapshot;
  const hist = useAsync(() => call<RulesSnap[]>('rules.history', { market_id: view.detail.market_id }), [view.detail.market_id, s?.id]);
  if (!s) return <Notice tone="warn">La fuente no facilita texto de reglas para este mercado. No se puede analizar la resolución sin él.</Notice>;
  const clar = JSON.parse(s.clarifications) as string[];
  return (
    <div class="grid" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)' }}>
      <div class="stack">
        <div class="row between">
          <span class="lbl">Texto original (instantánea {utc(s.captured_at_utc)})</span>
          <span class="tiny dim mono" title="SHA-256 del contenido">#{s.content_hash.slice(0, 12)}</span>
        </div>
        <div class="rules-text">{s.text}</div>
        {clar.length > 0 && (
          <div class="stack">
            <span class="lbl">Aclaraciones publicadas</span>
            {clar.map((c, i) => <div key={i} class="passage">{c}</div>)}
          </div>
        )}
        {view.rules_diff && (view.rules_diff.added.length > 0 || view.rules_diff.removed.length > 0) && (
          <Card title="Cambios respecto a la instantánea anterior" sub={utc(view.previous_snapshot_at_utc)}>
            {view.rules_diff.removed.map((x, i) => <div key={'r' + i} class="diff-del small">− {x}</div>)}
            {view.rules_diff.added.map((x, i) => <div key={'a' + i} class="diff-add small">+ {x}</div>)}
          </Card>
        )}
      </div>
      <div class="stack">
        <dl class="kv">
          <dt>Fuente de resolución</dt><dd>{s.resolution_source || <span class="dim">no especificada por la fuente</span>}</dd>
          <dt>URL de origen</dt><dd class="break">{s.source_url ?? '—'}</dd>
          <dt>Capturado de</dt><dd>{s.source}</dd>
        </dl>
        <span class="lbl mt">Historial de instantáneas</span>
        {hist.data?.map((h) => <div key={h.id} class="row between small"><span>{utc(h.captured_at_utc)}</span><span class="mono dim">#{h.content_hash.slice(0, 10)}</span></div>)}
        <div class="tiny dim">Se guarda una instantánea nueva sólo cuando cambia el contenido (texto, fuente o aclaraciones).</div>
      </div>
    </div>
  );
}

const EMPTY_DRAFT = { origin: 'manual' as 'manual' | 'auto', yes_condition: '', no_condition: '', exact_condition: '', primary_source: '', close_rule: '', ambiguities: '', cancellation: '', special_cases: '', passages: [] as string[] };

function InterpretationTab({ view }: { view: View }) {
  const toast = useToast();
  const s = view.rules_snapshot;
  const list = useAsync(() => call<(typeof EMPTY_DRAFT & { id: string; status: string; rules_snapshot_id: string; updated_at_utc: string })[]>('rules.interpretations', { market_id: view.detail.market_id }), [view.detail.market_id]);
  const [draft, setDraft] = useState({ ...EMPTY_DRAFT });
  const [editId, setEditId] = useState<string | undefined>();
  const [reviewed, setReviewed] = useState(false);
  const [suggest, setSuggest] = useState<{ label: string; passages: { text: string; reasons: string[] }[] } | null>(null);
  const [newPassage, setNewPassage] = useState('');

  useEffect(() => {
    const cur = list.data?.[0];
    if (cur && !editId) {
      setEditId(cur.id);
      setDraft({ origin: cur.origin, yes_condition: cur.yes_condition, no_condition: cur.no_condition, exact_condition: cur.exact_condition, primary_source: cur.primary_source, close_rule: cur.close_rule, ambiguities: cur.ambiguities, cancellation: cur.cancellation, special_cases: cur.special_cases, passages: cur.passages });
    }
  }, [list.data]);

  if (!s) return <Notice tone="warn">Sin texto de reglas: no hay nada que interpretar.</Notice>;
  const cur = list.data?.find((x) => x.id === editId);
  const save = async (confirm: boolean) => {
    try {
      const id = await call<string>('rules.save', { snapshot_id: s.id, draft, confirm, human_reviewed: reviewed, id: editId });
      setEditId(id);
      toast(confirm ? 'Interpretación confirmada' : 'Borrador guardado');
      list.reload();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const tf = (k: keyof typeof EMPTY_DRAFT, label: string, rows = 2) => (
    <Field label={label}>
      <textarea class="input" rows={rows} value={draft[k] as string} onInput={(e) => setDraft({ ...draft, [k]: (e.target as HTMLTextAreaElement).value })} />
    </Field>
  );

  return (
    <div class="grid" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}>
      <div class="stack">
        <div class="row wrap">
          {cur ? (cur.status === 'confirmada' ? <Badge tone="pos">✓ Confirmada por revisión humana</Badge> : <Badge tone="warn">Interpretación no verificada (borrador)</Badge>) : <Badge>Nueva interpretación</Badge>}
          {cur && cur.rules_snapshot_id !== s.id && <Badge tone="neg">Basada en una instantánea anterior de las reglas</Badge>}
          {draft.origin === 'auto' && <Badge tone="warn">Contiene sugerencias automáticas</Badge>}
        </div>
        <div class="grid g2">
          {tf('yes_condition', 'Resultado YES si…')}
          {tf('no_condition', 'Resultado NO si…')}
        </div>
        {tf('exact_condition', 'Condición exacta de resolución', 3)}
        <div class="grid g2">
          {tf('primary_source', 'Fuente primaria', 1)}
          {tf('close_rule', 'Cierre / plazo', 1)}
        </div>
        {tf('ambiguities', 'Ambigüedades detectadas')}
        <div class="grid g2">
          {tf('cancellation', 'Cancelación / 50-50')}
          {tf('special_cases', 'Situaciones especiales')}
        </div>
        <div class="stack">
          <span class="lbl">Pasajes literales del texto original ({draft.passages.length})</span>
          {draft.passages.map((p, i) => (
            <div key={i} class="row" style={{ alignItems: 'flex-start' }}>
              <div class="passage" style={{ flex: 1 }}>{p}</div>
              <button class="btn sm ghost" onClick={() => setDraft({ ...draft, passages: draft.passages.filter((_, j) => j !== i) })}><Icon name="x" /></button>
            </div>
          ))}
          <div class="row">
            <input class="input" placeholder="Pega un pasaje literal del texto…" value={newPassage} onInput={(e) => setNewPassage((e.target as HTMLInputElement).value)} />
            <button class="btn" disabled={!newPassage.trim()} onClick={() => { setDraft({ ...draft, passages: [...draft.passages, newPassage.trim()] }); setNewPassage(''); }}>Añadir</button>
          </div>
        </div>
        <label class="check"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed((e.target as HTMLInputElement).checked)} />He leído el texto original completo y verifico esta interpretación.</label>
        <div class="row">
          <button class="btn" onClick={() => save(false)}>Guardar borrador</button>
          <button class="btn primary" disabled={!reviewed} onClick={() => save(true)}><Icon name="check" />Confirmar</button>
        </div>
        <div class="tiny dim">La interpretación nunca sustituye al texto fuente. Al confirmar se exige revisión humana y que cada pasaje exista literalmente en el original.</div>
      </div>
      <div class="stack">
        <Card title="Sugerencia automática" sub="no es IA" right={<button class="btn sm" onClick={async () => setSuggest(await call('rules.suggest', { snapshot_id: s.id }))}>Sugerir pasajes</button>}>
          {!suggest ? <div class="small muted">Extrae frases del texto original que mencionan resolución, fuente, plazos o cancelación. Útil como punto de partida.</div> : (
            <div class="stack">
              <Notice tone="warn">{suggest.label}</Notice>
              {suggest.passages.map((p, i) => (
                <div key={i} class="stack" style={{ gap: 4 }}>
                  <div class="passage">{p.text}</div>
                  <div class="row between"><span class="tiny dim">{p.reasons.join(' · ')}</span><button class="btn sm" onClick={() => setDraft({ ...draft, origin: 'auto', passages: [...new Set([...draft.passages, p.text])] })}>Adjuntar</button></div>
                </div>
              ))}
            </div>
          )}
        </Card>
        <div class="rules-text small">{s.text}</div>
      </div>
    </div>
  );
}

function NotesTab({ view, reload }: { view: View; reload: () => void }) {
  const [body, setBody] = useState('');
  const toast = useToast();
  return (
    <div class="stack">
      <Field label="Nota privada (sólo en este equipo)">
        <textarea class="input" rows={3} value={body} onInput={(e) => setBody((e.target as HTMLTextAreaElement).value)} />
      </Field>
      <div><button class="btn primary" disabled={!body.trim()} onClick={async () => { await call('notes.save', { market_id: view.detail.market_id, body }); setBody(''); toast('Nota guardada'); reload(); }}>Guardar nota</button></div>
      {view.notes.length === 0 ? <Empty title="Sin notas" /> : view.notes.map((n) => (
        <div key={n.id} class="card flat">
          <div class="row between"><span class="tiny dim">{utc(n.created_at_utc)}</span><button class="btn sm ghost danger" onClick={async () => { await call('notes.delete', { id: n.id }); reload(); }}>Eliminar</button></div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
        </div>
      ))}
    </div>
  );
}

function IdsTab({ view }: { view: View }) {
  const d = view.detail;
  const toast = useToast();
  const [kind, setKind] = useState<'token' | '50-50' | 'cancelado'>('token');
  const [winner, setWinner] = useState(d.suggested_resolution?.winner_token_id ?? '');
  return (
    <div class="grid g2">
      <dl class="kv">
        <dt>ID de evento</dt><dd class="mono">{d.event_id || '—'}</dd>
        <dt>ID de mercado</dt><dd class="mono">{d.market_id}</dd>
        <dt>ID de condición</dt><dd class="mono break">{d.condition_id ?? '—'}</dd>
        {d.outcomes.map((o) => [<dt key={'l' + o.outcome_label}>Token «{o.outcome_label}»</dt>, <dd key={'v' + o.outcome_label} class="mono break">{o.outcome_token_id || '— no fiable'}</dd>])}
        <dt>Slug</dt><dd class="mono">{d.event_slug ?? '—'} / {d.market_slug ?? '—'}</dd>
        <dt>Etiquetas</dt><dd>{d.tags.join(', ') || '—'}</dd>
        <dt>Volumen / liquidez</dt><dd>{num(d.volume, 0)} / {num(d.liquidity, 0)}</dd>
      </dl>
      <Card title="Registrar resolución" sub="para calibración del diario">
        {d.suggested_resolution && <div class="mb"><Notice tone="acc">La fuente sugiere ganador: token <span class="mono">{d.suggested_resolution.winner_token_id.slice(0, 16)}…</span> ({d.outcomes.find((o) => o.outcome_token_id === d.suggested_resolution!.winner_token_id)?.outcome_label}). {d.suggested_resolution.basis}</Notice></div>}
        <div class="stack">
          <Seg value={kind} options={[['token', 'Ganador'], ['50-50', '50/50'], ['cancelado', 'Cancelado']]} onChange={setKind} />
          {kind === 'token' && (
            <select class="input" value={winner} onChange={(e) => setWinner((e.target as HTMLSelectElement).value)}>
              <option value="">Elige el resultado ganador…</option>
              {d.outcomes.filter((o) => o.outcome_token_id).map((o) => <option key={o.outcome_token_id} value={o.outcome_token_id}>{o.outcome_label}</option>)}
            </select>
          )}
          <button class="btn" disabled={kind === 'token' && !winner} onClick={async () => {
            try {
              await call('market.resolve', { market_id: d.market_id, kind, winner_token_id: kind === 'token' ? winner : undefined, source: d.suggested_resolution && winner === d.suggested_resolution.winner_token_id ? 'api-confirmada' : 'manual' });
              toast('Resolución registrada');
            } catch (e) { toast((e as Error).message, true); }
          }}>Registrar resolución</button>
          <div class="tiny dim">Sólo afecta a tus métricas locales. Verifica con la fuente oficial antes de registrar.</div>
        </div>
      </Card>
    </div>
  );
}
