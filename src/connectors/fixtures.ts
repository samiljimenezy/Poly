/**
 * Proveedor de datos SIMULADOS (fixtures deterministas). Todos los eventos son ficticios.
 * Se usa en: modo demostración, pruebas y cuando el usuario lo activa sin conexión.
 * La UI siempre muestra la etiqueta "DATOS SIMULADOS" cuando este proveedor está activo.
 */
import { hashString, mulberry32 } from '../shared/rng';
import type { ClosedMarketFilter, EventFilter, MarketProvider } from './polymarket';
import { decodeId, simBook, simEvent, simKlines, simPrice, simTokenHistory, simTrades } from './fixtures-updown';
import { parseUpDownSlug, UPDOWN_INTERVALS, type UpDownAsset } from './updown';

type Raw = Record<string, unknown>;

const BASE_NOW = Date.parse('2026-12-13T12:00:00Z');
const DAY = 86400;

interface FxMarket {
  id: string;
  question: string;
  yes: number;
  category: string;
  endDays: number;
  feesEnabled: boolean | null;
  rate?: number;
  depth: number;
  description: string;
  resolutionSource?: string;
}

interface FxEvent {
  id: string;
  title: string;
  slug: string;
  category: string;
  tagSlug: string;
  markets: FxMarket[];
}

const RULES = (q: string, src: string) =>
  `[SIMULADO] Este mercado resolverá a "Yes" si ${q.replace(/^¿|\?$/g, '').toLowerCase()} según ${src} antes de la fecha de cierre indicada. ` +
  `En caso contrario resolverá a "No". Si la fuente primaria no publica el dato antes de 7 días tras el cierre, el mercado podrá resolverse 50/50. ` +
  `Las revisiones posteriores de la fuente no se tendrán en cuenta. Texto ficticio generado para pruebas.`;

const EVENTS: FxEvent[] = [
  {
    id: '900001', title: '[SIMULADO] Inflación de Norvia en enero', slug: 'sim-inflacion-norvia-enero', category: 'Economics', tagSlug: 'economics',
    markets: [
      { id: '800101', question: '¿Superará la inflación interanual de Norvia el 3,0% en enero?', yes: 0.42, category: 'Economics', endDays: 40, feesEnabled: true, rate: 0.05, depth: 900, description: '', resolutionSource: 'Instituto Estadístico de Norvia (ficticio)' },
      { id: '800102', question: '¿Superará la inflación interanual de Norvia el 3,5% en enero?', yes: 0.18, category: 'Economics', endDays: 40, feesEnabled: true, rate: 0.05, depth: 400, description: '', resolutionSource: 'Instituto Estadístico de Norvia (ficticio)' },
    ],
  },
  {
    id: '900002', title: '[SIMULADO] Precio de la moneda ZETA a fin de año', slug: 'sim-zeta-fin-de-ano', category: 'Crypto', tagSlug: 'crypto',
    markets: [
      { id: '800201', question: '¿Cerrará ZETA por encima de 1.000 el 31 de diciembre?', yes: 0.63, category: 'Crypto', endDays: 18, feesEnabled: true, rate: 0.07, depth: 2500, description: '', resolutionSource: 'Índice de referencia ZETA (ficticio)' },
    ],
  },
  {
    id: '900003', title: '[SIMULADO] Final de la Liga Austral', slug: 'sim-final-liga-austral', category: 'Sports', tagSlug: 'sports',
    markets: [
      { id: '800301', question: '¿Ganará el Club Meridiano la final de la Liga Austral?', yes: 0.55, category: 'Sports', endDays: 9, feesEnabled: true, rate: 0.05, depth: 1800, description: '', resolutionSource: 'Federación Austral (ficticia)' },
    ],
  },
  {
    id: '900004', title: '[SIMULADO] Elección municipal de Puerto Lira', slug: 'sim-eleccion-puerto-lira', category: 'Politics', tagSlug: 'politics',
    markets: [
      { id: '800401', question: '¿Ganará la candidata Ríos la alcaldía de Puerto Lira?', yes: 0.71, category: 'Politics', endDays: 60, feesEnabled: true, rate: 0.04, depth: 600, description: '' },
      { id: '800402', question: '¿Superará la participación el 60% en Puerto Lira?', yes: 0.35, category: 'Politics', endDays: 60, feesEnabled: null, depth: 120, description: '' },
    ],
  },
  {
    id: '900005', title: '[SIMULADO] Lanzamiento del satélite Orbe-3', slug: 'sim-lanzamiento-orbe-3', category: 'Tech', tagSlug: 'tech',
    markets: [
      { id: '800501', question: '¿Se lanzará Orbe-3 antes del 31 de enero?', yes: 0.88, category: 'Tech', endDays: 49, feesEnabled: false, depth: 3000, description: '', resolutionSource: 'Agencia Espacial de Norvia (ficticia)' },
    ],
  },
  {
    id: '900006', title: '[SIMULADO] Ola de calor en Valsur', slug: 'sim-ola-calor-valsur', category: 'Weather', tagSlug: 'weather',
    markets: [
      { id: '800601', question: '¿Registrará Valsur más de 40°C en enero?', yes: 0.07, category: 'Weather', endDays: 50, feesEnabled: true, rate: 0.05, depth: 250, description: '', resolutionSource: 'Servicio Meteorológico de Valsur (ficticio)' },
    ],
  },
];

for (const e of EVENTS) for (const m of e.markets) m.description = RULES(m.question, m.resolutionSource ?? 'la fuente oficial designada');

function tokenFor(marketId: string, idx: number) {
  return `${hashString(`tok-${marketId}-${idx}`)}${hashString(`x-${marketId}-${idx}`)}`;
}

function rawMarket(m: FxMarket, ev: FxEvent, closed = false, resolvedYes?: boolean): Raw {
  const yes = closed && resolvedYes !== undefined ? (resolvedYes ? 1 : 0) : m.yes;
  const end = new Date((BASE_NOW / 1000 + m.endDays * DAY) * 1000).toISOString();
  return {
    id: m.id,
    question: m.question,
    conditionId: `0xsim${hashString(m.id).toString(16)}`,
    slug: m.id + '-sim',
    description: m.description,
    resolutionSource: m.resolutionSource ?? '',
    endDate: end,
    category: m.category,
    outcomes: JSON.stringify(['Yes', 'No']),
    outcomePrices: JSON.stringify([String(yes), String(+(1 - yes).toFixed(4))]),
    clobTokenIds: JSON.stringify([tokenFor(m.id, 0), tokenFor(m.id, 1)]),
    version: 'v1',
    active: !closed,
    closed,
    archived: false,
    acceptingOrders: !closed,
    volumeNum: Math.round(m.depth * 37.5),
    volume24hr: Math.round(m.depth * 2.1),
    liquidityNum: m.depth * 3,
    spread: 0.02,
    feesEnabled: m.feesEnabled === null ? undefined : m.feesEnabled,
    feeSchedule: m.feesEnabled ? { rate: m.rate, exponent: 1, takerOnly: true, rebateRate: 0 } : undefined,
    umaResolutionStatus: closed ? 'resolved' : undefined,
    updatedAt: new Date(BASE_NOW - 3600_000).toISOString(),
    events: [{ id: ev.id, title: ev.title, slug: ev.slug, category: ev.category }],
    tags: [{ label: ev.category, slug: ev.tagSlug }],
  };
}

function rawEvent(ev: FxEvent): Raw {
  return {
    id: ev.id, title: ev.title, slug: ev.slug, category: ev.category, active: true, closed: false, archived: false,
    endDate: new Date(BASE_NOW + Math.max(...ev.markets.map((m) => m.endDays)) * DAY * 1000).toISOString(),
    volume: ev.markets.reduce((a, m) => a + m.depth * 37.5, 0),
    volume24hr: ev.markets.reduce((a, m) => a + m.depth * 2.1, 0),
    liquidity: ev.markets.reduce((a, m) => a + m.depth * 3, 0),
    tags: [{ label: ev.category, slug: ev.tagSlug }],
    markets: ev.markets.map((m) => rawMarket(m, ev)),
  };
}

function bookFor(tokenId: string, mid: number, depth: number): Raw {
  const rnd = mulberry32(hashString(tokenId));
  const bids: Raw[] = [];
  const asks: Raw[] = [];
  const bestBid = Math.max(0.01, Math.round((mid - 0.01) * 100) / 100);
  const bestAsk = Math.min(0.99, Math.round((mid + 0.01) * 100) / 100);
  for (let i = 0; i < 6; i++) {
    const bp = +(bestBid - i * 0.01).toFixed(2);
    const ap = +(bestAsk + i * 0.01).toFixed(2);
    const sz = (n: number) => String(Math.round((depth / 6) * (0.5 + rnd()) * (1 + n * 0.3)));
    if (bp > 0) bids.push({ price: bp.toFixed(2), size: sz(i) });
    if (ap < 1) asks.push({ price: ap.toFixed(2), size: sz(i) });
  }
  // Formato CLOB documentado: bids ascendentes, asks descendentes (mejor nivel al final).
  return { asset_id: tokenId, market: 'sim', timestamp: String(BASE_NOW), bids: bids.reverse(), asks: asks.reverse(), tick_size: '0.01', min_order_size: '5', neg_risk: false };
}

function history(tokenId: string, endPrice: number, days: number, bucket: number, endTs: number): Raw[] {
  const rnd = mulberry32(hashString('h' + tokenId));
  const n = Math.max(2, Math.floor((days * DAY) / bucket));
  const pts: number[] = [endPrice];
  for (let i = 1; i < n; i++) {
    const prev = pts[i - 1]!;
    pts.push(Math.min(0.98, Math.max(0.02, prev + (rnd() - 0.5) * 0.04)));
  }
  pts.reverse();
  const start = endTs - (n - 1) * bucket;
  return pts.map((p, i) => ({ timestamp: start + i * bucket, price: +p.toFixed(4), resolution_seconds: bucket }));
}

/** Mercados cerrados y resueltos ficticios para backtesting de demostración. */
function closedUniverse(): { m: FxMarket; ev: FxEvent; resolvedYes: boolean; closeTs: number }[] {
  const rnd = mulberry32(20261213);
  const cats = ['Economics', 'Crypto', 'Sports', 'Politics', 'Tech', 'Weather'];
  const out: { m: FxMarket; ev: FxEvent; resolvedYes: boolean; closeTs: number }[] = [];
  for (let i = 0; i < 48; i++) {
    const cat = cats[i % cats.length]!;
    const p = 0.08 + rnd() * 0.84;
    const resolvedYes = rnd() < p; // probabilidad "verdadera" = precio final simulado → mercado calibrado
    const closeTs = Math.floor(BASE_NOW / 1000) - (10 + i * 4) * DAY;
    const m: FxMarket = { id: String(700000 + i), question: `[SIMULADO] Mercado histórico ficticio #${i + 1} (${cat})`, yes: +p.toFixed(3), category: cat, endDays: 0, feesEnabled: true, rate: 0.05, depth: 500, description: '' };
    m.description = RULES(m.question, 'una fuente ficticia');
    const ev: FxEvent = { id: String(910000 + i), title: m.question, slug: `sim-hist-${i}`, category: cat, tagSlug: cat.toLowerCase(), markets: [m] };
    out.push({ m, ev, resolvedYes, closeTs });
  }
  return out;
}

export class FixtureProvider implements MarketProvider {
  readonly source = 'fixture-simulado' as const;
  /** Reloj inyectable para pruebas deterministas. */
  constructor(private clock: () => number = () => Math.floor(Date.now() / 1000)) {}

  nowSec() {
    return this.clock();
  }

  async getEventBySlug(slug: string) {
    const p = parseUpDownSlug(slug);
    if (!p) return null;
    if (p.start > this.clock() + 3 * UPDOWN_INTERVALS[p.interval]) return null; // aún no publicado
    return simEvent(p.asset, p.interval, p.start, this.clock());
  }

  async getPriceHistoryRange(tokenId: string, startSec: number, endSec: number, bucketSeconds: number) {
    return { data: simTokenHistory(tokenId, startSec, endSec, bucketSeconds, this.clock()), pagination: { has_more: false, next_cursor: null } };
  }

  async getReferenceKlines(asset: UpDownAsset, startSec: number, endSec: number) {
    return simKlines(asset, startSec, endSec, this.clock());
  }

  async getTrades(conditionId: string, limit: number) {
    return simTrades(conditionId, this.clock(), limit);
  }

  async getReferenceSeconds(asset: UpDownAsset, startSec: number, endSec: number) {
    const out: { t: number; price: number }[] = [];
    for (let t = startSec; t < Math.min(endSec, this.clock()); t++) out.push({ t, price: simPrice(asset, t) });
    return out;
  }

  async listEvents(f: EventFilter) {
    let evs = EVENTS.slice();
    if (f.q) {
      const q = f.q.toLowerCase();
      evs = evs.filter((e) => e.title.toLowerCase().includes(q) || e.markets.some((m) => m.question.toLowerCase().includes(q)));
    }
    if (f.tag_slug) evs = evs.filter((e) => e.tagSlug === f.tag_slug);
    if (f.status === 'closed') evs = [];
    const order = f.order ?? 'volume24hr';
    const raws = evs.map(rawEvent);
    raws.sort((a, b) => (order === 'endDate' ? String(a.endDate).localeCompare(String(b.endDate)) : Number(b[order === 'liquidity' ? 'liquidity' : 'volume24hr']) - Number(a[order === 'liquidity' ? 'liquidity' : 'volume24hr'])));
    const start = f.cursor ? Number(f.cursor) : 0;
    const limit = f.limit ?? 30;
    const page = raws.slice(start, start + limit);
    return { events: page, next_cursor: start + limit < raws.length ? String(start + limit) : undefined };
  }

  private find(marketId: string) {
    for (const ev of EVENTS) for (const m of ev.markets) if (m.id === marketId) return { m, ev, closed: false as boolean, resolvedYes: undefined as boolean | undefined };
    for (const c of closedUniverse()) if (c.m.id === marketId) return { m: c.m, ev: c.ev, closed: true, resolvedYes: c.resolvedYes };
    return undefined;
  }

  async getMarket(marketId: string) {
    const ud = decodeId(marketId);
    if (ud && !ud.side) {
      const ev = simEvent(ud.asset, ud.interval, ud.start, this.clock());
      return (ev.markets as Record<string, unknown>[])[0]!;
    }
    const f = this.find(marketId);
    if (!f) throw new Error(`Mercado simulado ${marketId} no existe`);
    return rawMarket(f.m, f.ev, f.closed, f.resolvedYes);
  }

  async getEvent(eventId: string) {
    const ev = EVENTS.find((e) => e.id === eventId);
    if (!ev) throw new Error(`Evento simulado ${eventId} no existe`);
    return rawEvent(ev);
  }

  async getClarifications(marketId: string) {
    if (marketId === '800101') {
      return [{ id: 1, marketId: 800101, content: '[SIMULADO] Aclaración: se usará la cifra preliminar publicada, no la revisada.', state: 'success', createdAt: '2026-12-01T10:00:00Z' }];
    }
    return [];
  }

  async getBooks(tokenIds: string[]) {
    const out: Raw[] = [];
    for (const t of tokenIds) {
      const b = simBook(t, this.clock());
      if (b) out.push(b);
    }
    for (const ev of EVENTS) for (const m of ev.markets) {
      [0, 1].forEach((i) => {
        const tok = tokenFor(m.id, i);
        if (tokenIds.includes(tok)) out.push(bookFor(tok, i === 0 ? m.yes : 1 - m.yes, m.depth));
      });
    }
    return out;
  }

  async getPriceHistory(tokenId: string, interval: string) {
    const ud = decodeId(tokenId);
    if (ud?.side) {
      const now = this.clock();
      const span = { '1d': 86400, '1w': 604800, '1m': 2592000, max: 2592000 }[interval] ?? 86400;
      return { data: simTokenHistory(tokenId, now - span, now, 60, now), pagination: { has_more: false, next_cursor: null } };
    }
    for (const ev of EVENTS) for (const m of ev.markets) {
      for (const i of [0, 1]) {
        if (tokenFor(m.id, i) === tokenId) {
          const days = interval === '1d' ? 1 : interval === '1w' ? 7 : interval === '1m' ? 30 : 90;
          const bucket = interval === '1d' ? 900 : interval === '1w' ? 3600 : interval === '1m' ? 14400 : 43200;
          const yesHist = history(tokenFor(m.id, 0), m.yes, days, bucket, Math.floor(BASE_NOW / 1000));
          const data = i === 0 ? yesHist : yesHist.map((p) => ({ ...p, price: +(1 - Number(p.price)).toFixed(4) }));
          return { data, pagination: { has_more: false, next_cursor: null } };
        }
      }
    }
    for (const c of closedUniverse()) {
      for (const i of [0, 1]) {
        if (tokenFor(c.m.id, i) === tokenId) {
          // Serie de 30 días que termina en el cierre; el precio "final" antes del cierre es c.m.yes.
          const yesHist = history(tokenFor(c.m.id, 0), c.m.yes, 30, 43200, c.closeTs - 43200);
          const data = i === 0 ? yesHist : yesHist.map((p) => ({ ...p, price: +(1 - Number(p.price)).toFixed(4) }));
          return { data, pagination: { has_more: false, next_cursor: null } };
        }
      }
    }
    return { data: [], pagination: { has_more: false, next_cursor: null } };
  }

  async listClosedMarkets(f: ClosedMarketFilter) {
    return closedUniverse().slice(0, f.limit).map((c) => {
      const r = rawMarket(c.m, c.ev, true, c.resolvedYes);
      r.endDate = new Date(c.closeTs * 1000).toISOString();
      r.closedTime = new Date((c.closeTs + 3 * 3600) * 1000).toISOString();
      return r;
    });
  }
}
