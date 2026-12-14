import { useEffect, useState } from 'preact/hooks';
import { call } from '../api';
import { big, day, price, STATUS_LABEL, until } from '../format';
import type { Nav } from '../main';
import type { EventPage, EventSummary } from '../../shared/contracts';
import { Badge, Card, DataStamp, Empty, ErrorBox, Field, Icon, Loading, Notice, PageHeader, Seg } from '../ui';

interface Filters { q: string; status: 'open' | 'closed' | 'all'; tag_slug: string; order: 'volume24hr' | 'endDate' | 'liquidity'; end_min: string; end_max: string }
const DEFAULTS: Filters = { q: '', status: 'open', tag_slug: '', order: 'volume24hr', end_min: '', end_max: '' };
const TAGS: [string, string][] = [['', 'Todas'], ['politics', 'Política'], ['crypto', 'Cripto'], ['sports', 'Deportes'], ['economics', 'Economía'], ['finance', 'Finanzas'], ['tech', 'Tecnología'], ['culture', 'Cultura'], ['weather', 'Clima'], ['geopolitics', 'Geopolítica'], ['science', 'Ciencia']];

type PageX = EventPage & { stale?: boolean; error?: string };

export function Markets({ nav, initialQ }: { nav: Nav; initialQ?: string }) {
  const [f, setF] = useState<Filters | null>(null);
  const [items, setItems] = useState<EventSummary[]>([]);
  const [page, setPage] = useState<PageX | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  // Filtros persistentes
  useEffect(() => {
    call<Record<string, string>>('settings.get').then((s) => {
      let saved = DEFAULTS;
      try { saved = { ...DEFAULTS, ...JSON.parse(s.markets_filters ?? '{}') }; } catch { /* filtros corruptos → por defecto */ }
      setF({ ...saved, q: initialQ ?? saved.q });
    });
  }, [initialQ]);

  const load = async (filters: Filters, cursor?: string) => {
    setLoading(true);
    setError(null);
    try {
      const p = await call<PageX>('markets.search', {
        q: filters.q || undefined, status: filters.status, tag_slug: filters.tag_slug || undefined, order: filters.order, cursor, limit: 30,
        end_date_min: filters.end_min ? new Date(filters.end_min + 'T00:00:00Z').toISOString() : undefined,
        end_date_max: filters.end_max ? new Date(filters.end_max + 'T23:59:59Z').toISOString() : undefined,
      });
      setPage(p);
      setItems((prev) => (cursor ? [...prev, ...p.items] : p.items));
    } catch (e) {
      setError((e as Error).message);
      if (!cursor) setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!f) return;
    call('settings.set', { key: 'markets_filters', value: JSON.stringify(f) }).catch(() => {});
    const t = setTimeout(() => load(f), f.q ? 350 : 0);
    return () => clearTimeout(t);
  }, [f]);

  if (!f) return <Loading />;
  const set = (p: Partial<Filters>) => setF({ ...f, ...p });

  return (
    <>
      <PageHeader title="Mercados" sub="Explora eventos públicos de Polymarket. Precios indicativos: abre la ficha para ver el libro ejecutable.">
        {page && <DataStamp source={page.source} captured={page.captured_at_utc} fromCache={page.from_cache} stale={page.stale} expires={page.cache_expires_at_utc} />}
      </PageHeader>

      <Card class="mb">
        <div class="grid" style={{ gridTemplateColumns: 'minmax(200px,2fr) minmax(130px,1fr) auto minmax(140px,1fr) minmax(140px,1fr) minmax(140px,1fr)', alignItems: 'end' }}>
          <Field label="Texto">
            <input class="input" value={f.q} placeholder="p.ej. inflación, elecciones, BTC…" onInput={(e) => set({ q: (e.target as HTMLInputElement).value })} />
          </Field>
          <Field label="Categoría">
            <select class="input" value={f.tag_slug} onChange={(e) => set({ tag_slug: (e.target as HTMLSelectElement).value })}>
              {TAGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Estado">
            <Seg value={f.status} options={[['open', 'Abiertos'], ['closed', 'Cerrados'], ['all', 'Todos']]} onChange={(v) => set({ status: v })} />
          </Field>
          <Field label="Cierre desde">
            <input class="input" type="date" value={f.end_min} onChange={(e) => set({ end_min: (e.target as HTMLInputElement).value })} />
          </Field>
          <Field label="Cierre hasta">
            <input class="input" type="date" value={f.end_max} onChange={(e) => set({ end_max: (e.target as HTMLInputElement).value })} />
          </Field>
          <Field label="Orden">
            <select class="input" value={f.order} onChange={(e) => set({ order: (e.target as HTMLSelectElement).value as Filters['order'] })}>
              <option value="volume24hr">Volumen 24 h</option>
              <option value="liquidity">Liquidez</option>
              <option value="endDate">Cierre próximo</option>
            </select>
          </Field>
        </div>
        <div class="row between mt">
          <span class="small dim">Los filtros se guardan automáticamente.</span>
          <button class="btn sm ghost" onClick={() => setF({ ...DEFAULTS })}>Restablecer filtros</button>
        </div>
      </Card>

      {page?.stale && <div class="mb"><Notice tone="neg" icon="offline"><b>Sin conexión.</b> Mostrando resultados en caché capturados el {page.captured_at_utc}. {page.error}</Notice></div>}
      {error && <div class="mb"><ErrorBox error={error} onRetry={() => load(f)} /></div>}

      <Card title="Resultados" sub={`${items.length} eventos${page?.next_cursor ? ' · hay más' : ''}`}>
        {loading && items.length === 0 ? <Loading rows={8} /> : items.length === 0 ? (
          error ? <div class="small muted">No hay datos que mostrar mientras la fuente no responda.</div> : <Empty icon="search" title="Sin resultados">Prueba con otro texto, categoría o estado.</Empty>
        ) : (
          <div class="tbl-wrap tall">
            <table class="tbl">
              <thead>
                <tr><th style={{ width: 28 }} /><th>Evento / mercado</th><th>Estado</th><th class="num">YES indicativo</th><th class="num">Vol. 24 h</th><th class="num">Liquidez</th><th>Cierre</th></tr>
              </thead>
              <tbody>
                {items.map((ev) => {
                  const single = ev.markets.length === 1;
                  const isOpen = open[ev.event_id] ?? ev.markets.length <= 3;
                  const first = ev.markets[0];
                  const yes0 = first?.outcomes.find((o) => /^yes$/i.test(o.label));
                  return [
                    <tr key={ev.event_id} class="click" onClick={() => (single && first ? nav({ screen: 'detail', marketId: first.market_id }) : setOpen({ ...open, [ev.event_id]: !isOpen }))}>
                      <td class="dim">{single ? '' : <Icon name={isOpen ? 'down' : 'up'} size={14} />}</td>
                      <td>
                        <div class="q">{ev.title}</div>
                        <div class="row wrap tiny dim" style={{ marginTop: 3 }}>
                          <span>Evento #{ev.event_id}</span>
                          {ev.tags.slice(0, 3).map((t) => <span key={t}>· {t}</span>)}
                          {!single && <span>· {ev.markets.length} mercados</span>}
                        </div>
                      </td>
                      <td><Badge tone={ev.status === 'open' ? 'acc' : undefined}>{STATUS_LABEL[ev.status]}</Badge></td>
                      <td class="num">{single ? price(yes0?.indicative_price) : ''}</td>
                      <td class="num">{big(ev.volume_24h)}</td>
                      <td class="num">{big(ev.liquidity)}</td>
                      <td class="nowrap">{day(ev.close_at_utc)} <span class="dim tiny">{until(ev.close_at_utc)}</span></td>
                    </tr>,
                    ...(!single && isOpen ? ev.markets.map((m) => {
                      const yes = m.outcomes.find((o) => /^yes$/i.test(o.label));
                      return (
                        <tr key={m.market_id} class="click sub" onClick={() => nav({ screen: 'detail', marketId: m.market_id })}>
                          <td />
                          <td><span class="dim">↳</span> {m.question} <span class="tiny dim">#{m.market_id}</span></td>
                          <td><Badge tone={m.status === 'open' ? 'acc' : undefined}>{STATUS_LABEL[m.status]}</Badge></td>
                          <td class="num">{yes ? price(yes.indicative_price) : <span class="tiny dim">{m.outcomes.length} resultados</span>}</td>
                          <td /><td /><td />
                        </tr>
                      );
                    }) : []),
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
        {page?.next_cursor && (
          <div class="row mt" style={{ justifyContent: 'center' }}>
            <button class="btn" disabled={loading} onClick={() => load(f, page.next_cursor)}>{loading ? <span class="spinner" /> : null}Cargar más</button>
          </div>
        )}
      </Card>
    </>
  );
}
