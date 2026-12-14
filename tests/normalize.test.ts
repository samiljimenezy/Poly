import { describe, expect, it } from 'vitest';
import { applyBook, feeInfoOf, marketStatus, normalizeBook, normalizeEventSummary, normalizeMarketDetail, normalizePriceHistory } from '../src/connectors/normalize';
import gammaMarket from './fixtures/gamma-market.json';
import gammaEvents from './fixtures/gamma-events-keyset.json';
import clobBook from './fixtures/clob-book.json';
import priceHistory from './fixtures/prices-history.json';

const NOW = '2026-12-13T12:00:00.000Z';

describe('normalización Gamma → dominio', () => {
  it('vincula evento → mercado → resultado/token sin intercambiar YES/NO', () => {
    const d = normalizeMarketDetail(gammaMarket as never, undefined, [], NOW, 'gamma-api');
    expect(d.event_id).toBe('5001');
    expect(d.market_id).toBe('6001');
    expect(d.condition_id).toBe('0xcond6001');
    // El fixture lista ["No","Yes"] en ese orden: el emparejamiento es por índice, no por suposición.
    const yes = d.outcomes.find((o) => o.outcome_label === 'Yes')!;
    const no = d.outcomes.find((o) => o.outcome_label === 'No')!;
    expect(yes.outcome_token_id).toBe('TOKEN_YES_6001');
    expect(no.outcome_token_id).toBe('TOKEN_NO_6001');
    expect(yes.indicative_price).toBe('0.37');
    expect(no.indicative_price).toBe('0.63');
    expect(d.fee.status).toBe('verified');
    expect(d.fee.rate).toBe('0.04');
    expect(d.url).toBe('https://polymarket.com/event/ejemplo-ficticio');
    expect(d.quality_flags).not.toContain('outcome_token_mismatch');
  });

  it('marca desajuste de tokens y no empareja precios con tokens', () => {
    const m = { ...gammaMarket, clobTokenIds: JSON.stringify(['SOLO_UNO']) };
    const d = normalizeMarketDetail(m as never, undefined, [], NOW, 'gamma-api');
    expect(d.quality_flags).toContain('outcome_token_mismatch');
    expect(d.outcomes.every((o) => o.outcome_token_id === '')).toBe(true);
  });

  it('versión v2 usa positionIds', () => {
    const m = { ...gammaMarket, version: 'v2', clobTokenIds: null, positionIds: ['P_NO', 'P_YES'] };
    const d = normalizeMarketDetail(m as never, undefined, [], NOW, 'gamma-api');
    expect(d.outcomes.find((o) => o.outcome_label === 'Yes')!.outcome_token_id).toBe('P_YES');
  });

  it('campos ausentes quedan indefinidos con banderas, nunca 0', () => {
    const d = normalizeMarketDetail({ id: 7, question: 'x', conditionId: 'c' } as never, undefined, [], NOW, 'gamma-api');
    expect(d.volume).toBeUndefined();
    expect(d.close_at_utc).toBeUndefined();
    expect(d.quality_flags).toEqual(expect.arrayContaining(['missing_prices', 'no_rules', 'fee_unknown']));
  });

  it('comisión: feesEnabled=false verificado a 0; exponente no documentado → desconocida', () => {
    expect(feeInfoOf({ feesEnabled: false }).status).toBe('verified');
    expect(feeInfoOf({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 2 } }).status).toBe('unknown');
    expect(feeInfoOf({}).status).toBe('unknown');
  });

  it('estado: cerrado con precios 1/0 → resuelto; sugiere ganador con confirmación', () => {
    const m = { ...gammaMarket, closed: true, active: false, outcomePrices: JSON.stringify(['0', '1']) };
    expect(marketStatus(m as never)).toBe('resolved');
    const d = normalizeMarketDetail(m as never, undefined, [], NOW, 'gamma-api');
    expect(d.suggested_resolution?.winner_token_id).toBe('TOKEN_YES_6001');
    expect(d.quality_flags).toContain('closed');
  });

  it('lista de eventos keyset', () => {
    const items = (gammaEvents.events as never[]).map(normalizeEventSummary);
    expect(items).toHaveLength(2);
    expect(items[0]!.markets[0]!.outcomes[0]!.token_id).toBe('TOKEN_YES_6001');
    expect(gammaEvents.next_cursor).toBe('CURSOR_2');
  });
});

describe('libro y precios', () => {
  it('ordena el libro (bids desc, asks asc) aunque la API los entregue al revés', () => {
    const b = normalizeBook(clobBook as never, 'TOKEN_YES_6001', NOW, 'clob');
    expect(b.bids[0]!.price).toBe('0.36');
    expect(b.asks[0]!.price).toBe('0.38');
    const q = applyBook({ outcome_token_id: 'TOKEN_YES_6001', outcome_label: 'Yes' }, b);
    expect(q.bid).toBe('0.36');
    expect(q.ask).toBe('0.38');
    expect(q.mid).toBe('0.37');
    expect(q.available_depth).toBe('1050');
  });

  it('descarta niveles inválidos', () => {
    const b = normalizeBook({ bids: [{ price: '1.5', size: '10' }, { price: '0.2', size: '0' }], asks: [{ price: 'x', size: '1' }] } as never, 't', NOW, 'clob');
    expect(b.bids).toHaveLength(0);
    expect(b.asks).toHaveLength(0);
  });

  it('histórico de precios: ordena, valida y conserva duración de bucket', () => {
    const h = normalizePriceHistory(priceHistory as never);
    expect(h.points).toHaveLength(3);
    expect(h.points[0]!.t).toBeLessThan(h.points[1]!.t);
    expect(h.points[0]!.resolution_seconds).toBe(3600);
    expect(h.next_cursor).toBeUndefined();
  });
});
