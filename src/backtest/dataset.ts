/** Construcción de datasets temporales a partir de respuestas crudas (API pública o fixtures). */
import { normalizePriceHistory, parseJsonArray, toIsoUtc, tokenIdsOf } from '../connectors/normalize';
import Decimal from 'decimal.js';
import type { DatasetMarket } from './engine';

type Raw = Record<string, unknown>;

export function resolutionOf(m: Raw, tokens: string[]): DatasetMarket['resolution'] {
  const prices = parseJsonArray(m.outcomePrices)?.map(String);
  if (!m.closed || !prices || prices.length !== tokens.length) return { kind: 'unknown' };
  try {
    const ds = prices.map((p) => new Decimal(p));
    const ones = ds.filter((d) => d.eq(1)).length;
    const zeros = ds.filter((d) => d.eq(0)).length;
    if (ones === 1 && zeros === ds.length - 1) return { kind: 'token', winner_token_id: tokens[ds.findIndex((d) => d.eq(1))] };
    if (ds.every((d) => d.eq('0.5'))) return { kind: '50-50' };
  } catch {
    /* precios no numéricos */
  }
  return { kind: 'unknown' };
}

export function buildDatasetMarket(m: Raw, histories: Map<string, Raw>, capturedAt: string): DatasetMarket | { market_id: string; reason: string } {
  const id = String(m.id ?? '');
  const labels = parseJsonArray(m.outcomes)?.map(String);
  const tokens = tokenIdsOf(m);
  if (!labels || !tokens || labels.length !== tokens.length) return { market_id: id, reason: 'resultados/tokens no emparejables' };
  const close = toIsoUtc(m.endDate) ?? toIsoUtc(m.endDateIso);
  if (!close) return { market_id: id, reason: 'sin fecha de cierre' };
  const resolvedAt = toIsoUtc(m.closedTime) ?? toIsoUtc(m.umaEndDate) ?? close;
  const evs = Array.isArray(m.events) ? (m.events as Raw[]) : [];
  return {
    market_id: id,
    question: String(m.question ?? ''),
    category: typeof m.category === 'string' ? m.category : typeof evs[0]?.category === 'string' ? (evs[0]!.category as string) : undefined,
    close_at_utc: close,
    resolved_at_utc: resolvedAt,
    rules_captured_at_utc: capturedAt,
    outcomes: labels.map((l, i) => ({ token_id: tokens[i]!, label: l, series: normalizePriceHistory(histories.get(tokens[i]!) ?? {}).points })),
    resolution: resolutionOf(m, tokens),
  };
}
