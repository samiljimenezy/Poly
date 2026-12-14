/**
 * Normalización de respuestas públicas de Polymarket (Gamma / CLOB / data-api) al dominio de POLY.
 * Principios: nunca inventar campos; si falta un dato queda `undefined` y se añade una bandera de calidad.
 * Los resultados se emparejan por índice outcomes[i] ↔ tokenIds[i] ↔ outcomePrices[i] y se validan longitudes.
 */
import Decimal from 'decimal.js';
import type {
  BookLevel, DataSource, EventSummary, FeeInfo, MarketDetail, MarketStatus, OrderBook, OutcomeQuote, PricePoint, QualityFlag,
} from '../shared/contracts';

type Raw = Record<string, unknown>;

export function parseJsonArray(v: unknown): unknown[] | undefined {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function toDecStr(v: unknown): string | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v !== 'number' && typeof v !== 'string') return undefined;
  try {
    const d = new Decimal(v);
    if (!d.isFinite()) return undefined;
    return d.toFixed();
  } catch {
    return undefined;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : typeof v === 'number' ? String(v) : undefined;
}

function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

export function toIsoUtc(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function tokenIdsOf(m: Raw): string[] | undefined {
  const version = str(m.version);
  const pos = parseJsonArray(m.positionIds)?.map(String);
  const clob = parseJsonArray(m.clobTokenIds)?.map(String);
  if (version === 'v2') return pos ?? clob;
  return clob ?? pos;
}

function isResolvedPrices(prices: string[] | undefined): number {
  // Devuelve el índice ganador si exactamente un precio es 1 y el resto 0; -1 si no.
  if (!prices || prices.length < 2) return -1;
  let idx = -1;
  for (let i = 0; i < prices.length; i++) {
    const d = new Decimal(prices[i]!);
    if (d.eq(1)) {
      if (idx !== -1) return -1;
      idx = i;
    } else if (!d.eq(0)) return -1;
  }
  return idx;
}

export function marketStatus(m: Raw): MarketStatus {
  if (bool(m.archived)) return 'archived';
  const closed = bool(m.closed);
  if (closed) {
    const prices = parseJsonArray(m.outcomePrices)?.map(String);
    if (str(m.umaResolutionStatus) === 'resolved' || isResolvedPrices(prices) >= 0) return 'resolved';
    return 'closed';
  }
  if (bool(m.active) === true && closed === false) return 'open';
  if (bool(m.active) === true) return 'open';
  return 'unknown';
}

export function feeInfoOf(m: Raw): FeeInfo {
  const enabled = bool(m.feesEnabled);
  const sched = (m.feeSchedule && typeof m.feeSchedule === 'object' ? m.feeSchedule : undefined) as Raw | undefined;
  if (enabled === false) {
    return { status: 'verified', fees_enabled: false, rate: '0', note: 'La fuente indica feesEnabled=false: sin comisión de taker para este mercado.' };
  }
  if (enabled === true && sched) {
    const rate = toDecStr(sched.rate);
    const exponent = typeof sched.exponent === 'number' ? sched.exponent : undefined;
    const takerOnly = bool(sched.takerOnly);
    if (rate !== undefined && (exponent === undefined || exponent === 1)) {
      return {
        status: 'verified', fees_enabled: true, rate, exponent, taker_only: takerOnly,
        note: 'Fórmula documentada: comisión = participaciones × tasa × p × (1 − p), redondeo a 5 decimales; sólo taker.',
      };
    }
    return {
      status: 'unknown', fees_enabled: true, rate, exponent, taker_only: takerOnly,
      note: `feeSchedule con exponente ${exponent ?? '?'} no cubierto por la fórmula documentada: introduce la comisión manualmente.`,
    };
  }
  return { status: 'unknown', fees_enabled: enabled, note: 'La fuente no facilita comisión verificable para este mercado: introdúcela manualmente.' };
}

export function outcomesOf(m: Raw, flags: Set<QualityFlag>): OutcomeQuote[] {
  const labels = parseJsonArray(m.outcomes)?.map(String);
  const prices = parseJsonArray(m.outcomePrices)?.map((x) => toDecStr(x));
  const tokens = tokenIdsOf(m);
  if (!labels || labels.length === 0) {
    flags.add('missing_prices');
    return [];
  }
  if (!tokens || tokens.length !== labels.length) {
    flags.add('outcome_token_mismatch');
    // Sin emparejamiento fiable: no asignamos tokens ni precios.
    return labels.map((l, i) => ({ outcome_token_id: '', outcome_label: l, indicative_price: prices && prices.length === labels.length ? prices[i] : undefined }));
  }
  if (!prices || prices.length !== labels.length) flags.add('missing_prices');
  const out = labels.map((l, i) => ({
    outcome_token_id: tokens[i]!,
    outcome_label: l,
    indicative_price: prices && prices.length === labels.length ? prices[i] : undefined,
  }));
  if (prices && prices.length === labels.length && prices.every((p) => p !== undefined)) {
    const sum = prices.reduce((a, p) => a.plus(p!), new Decimal(0));
    if (sum.minus(1).abs().gt('0.05')) flags.add('price_sum_off');
  }
  return out;
}

export function tagsOf(x: Raw): string[] {
  const t = Array.isArray(x.tags) ? (x.tags as Raw[]) : [];
  return t.map((tg) => str(tg.label) ?? str(tg.slug) ?? '').filter(Boolean);
}

export function normalizeEventSummary(e: Raw): EventSummary {
  const markets = (Array.isArray(e.markets) ? (e.markets as Raw[]) : []).map((m) => {
    const flags = new Set<QualityFlag>();
    const outs = outcomesOf(m, flags);
    return {
      market_id: String(m.id ?? ''),
      question: str(m.question) ?? str(m.groupItemTitle) ?? '(sin pregunta)',
      status: marketStatus(m),
      outcomes: outs.map((o) => ({ label: o.outcome_label, token_id: o.outcome_token_id || undefined, indicative_price: o.indicative_price })),
    };
  });
  let status: MarketStatus = 'unknown';
  if (bool(e.archived)) status = 'archived';
  else if (bool(e.closed)) status = 'closed';
  else if (bool(e.active)) status = 'open';
  if (status === 'closed' && markets.length > 0 && markets.every((m) => m.status === 'resolved')) status = 'resolved';
  return {
    event_id: String(e.id ?? ''),
    title: str(e.title) ?? '(sin título)',
    slug: str(e.slug),
    category: str(e.category),
    tags: tagsOf(e),
    status,
    close_at_utc: toIsoUtc(e.endDate),
    volume: toDecStr(e.volume),
    volume_24h: toDecStr(e.volume24hr),
    liquidity: toDecStr(e.liquidity),
    markets,
  };
}

export function normalizeMarketDetail(
  m: Raw,
  ev: Raw | undefined,
  clar: Raw[] | undefined,
  capturedAt: string,
  source: DataSource,
): MarketDetail {
  const flags = new Set<QualityFlag>();
  const outcomes = outcomesOf(m, flags);
  const status = marketStatus(m);
  if (status === 'closed' || status === 'resolved' || status === 'archived') flags.add('closed');
  if (bool(m.acceptingOrders) === false) flags.add('not_accepting_orders');
  const description = str(m.description) ?? str(ev?.description);
  if (!description) flags.add('no_rules');
  const fee = feeInfoOf(m);
  if (fee.status === 'unknown') flags.add('fee_unknown');
  if (source === 'fixture-simulado') flags.add('simulated_fixture');
  const eventObj = ev ?? (Array.isArray(m.events) ? ((m.events as Raw[])[0] ?? undefined) : undefined);
  const eventSlug = str(eventObj?.slug);
  let suggested: MarketDetail['suggested_resolution'];
  if (status === 'resolved') {
    const prices = parseJsonArray(m.outcomePrices)?.map(String);
    const idx = isResolvedPrices(prices);
    const tok = outcomes[idx]?.outcome_token_id;
    if (idx >= 0 && tok) suggested = { winner_token_id: tok, basis: 'outcomePrices = 1/0 en mercado cerrado (Gamma). Confirmar manualmente.' };
  }
  return {
    event_id: String(eventObj?.id ?? ''),
    event_title: str(eventObj?.title) ?? str(m.question) ?? '',
    event_slug: eventSlug,
    market_id: String(m.id ?? ''),
    market_slug: str(m.slug),
    condition_id: str(m.conditionId),
    question: str(m.question) ?? '(sin pregunta)',
    description,
    resolution_source: str(m.resolutionSource) ?? str(eventObj?.resolutionSource),
    category: str(m.category) ?? str(eventObj?.category),
    tags: [...new Set([...tagsOf(m), ...(eventObj ? tagsOf(eventObj) : [])])],
    status,
    active: bool(m.active),
    closed: bool(m.closed),
    accepting_orders: bool(m.acceptingOrders),
    close_at_utc: toIsoUtc(m.endDate) ?? toIsoUtc(m.endDateIso),
    url: eventSlug ? `https://polymarket.com/event/${encodeURIComponent(eventSlug)}` : undefined,
    volume: toDecStr(m.volumeNum ?? m.volume),
    volume_24h: toDecStr(m.volume24hr),
    liquidity: toDecStr(m.liquidityNum ?? m.liquidity),
    spread: toDecStr(m.spread),
    outcomes,
    fee,
    clarifications: (clar ?? []).map((c) => ({ content: str(c.content) ?? '', created_at_utc: toIsoUtc(c.createdAt), state: str(c.state) })).filter((c) => c.content),
    captured_at_utc: capturedAt,
    updated_at_utc: toIsoUtc(m.updatedAt),
    source,
    quality_flags: [...flags],
    suggested_resolution: suggested,
  };
}

function normLevels(levels: unknown, side: 'bids' | 'asks'): BookLevel[] {
  const arr = Array.isArray(levels) ? (levels as Raw[]) : [];
  const out: BookLevel[] = [];
  for (const l of arr) {
    const p = toDecStr(l.price);
    const s = toDecStr(l.size);
    if (!p || !s) continue;
    const pd = new Decimal(p);
    if (pd.lte(0) || pd.gte(1) || new Decimal(s).lte(0)) continue;
    out.push({ price: p, size: s });
  }
  out.sort((a, b) => (side === 'bids' ? new Decimal(b.price).cmp(a.price) : new Decimal(a.price).cmp(b.price)));
  return out;
}

export function normalizeBook(raw: Raw, tokenId: string, capturedAt: string, source: DataSource): OrderBook {
  return {
    token_id: str(raw.asset_id) ?? tokenId,
    bids: normLevels(raw.bids, 'bids'),
    asks: normLevels(raw.asks, 'asks'),
    tick_size: toDecStr(raw.tick_size),
    min_order_size: toDecStr(raw.min_order_size),
    source_timestamp_ms: str(raw.timestamp),
    captured_at_utc: capturedAt,
    source,
  };
}

export function normalizePriceHistory(raw: Raw): { points: PricePoint[]; next_cursor?: string } {
  const data = Array.isArray(raw.data) ? (raw.data as Raw[]) : Array.isArray(raw.history) ? (raw.history as Raw[]) : [];
  const points: PricePoint[] = [];
  for (const d of data) {
    const t = Number(d.timestamp ?? d.t);
    const price = Number(d.price ?? d.p);
    const res = Number(d.resolution_seconds ?? 0);
    if (!Number.isFinite(t) || !Number.isFinite(price) || price < 0 || price > 1) continue;
    points.push({ t, price, resolution_seconds: Number.isFinite(res) && res >= 0 ? res : 0 });
  }
  points.sort((a, b) => a.t - b.t);
  const pag = (raw.pagination ?? {}) as Raw;
  return { points, next_cursor: pag.has_more ? str(pag.next_cursor) : undefined };
}

/** Aplica cotizaciones del libro (bid/ask/mid/profundidad) a un resultado. */
export function applyBook(q: OutcomeQuote, book: OrderBook | undefined): OutcomeQuote {
  if (!book) return q;
  const bid = book.bids[0]?.price;
  const ask = book.asks[0]?.price;
  const depth = book.asks.reduce((a, l) => a.plus(l.size), new Decimal(0));
  return {
    ...q,
    bid,
    ask,
    mid: bid && ask ? new Decimal(bid).plus(ask).div(2).toFixed() : undefined,
    available_depth: book.asks.length ? depth.toFixed() : '0',
  };
}
