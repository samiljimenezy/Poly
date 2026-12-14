/**
 * Diario de hipótesis y paper trading (dominio puro, sin E/S).
 * Estados: propuesta → simulada → (cerrada | resuelta). Nunca representa operaciones reales.
 */
import Decimal from 'decimal.js';
import { Dec, ValidationError, parsePrice, round5, takerFee } from '../analytics/engine';
import type { TradeState } from '../shared/contracts';

export const TRADE_TRANSITIONS: Record<TradeState, TradeState[]> = {
  propuesta: ['simulada'],
  simulada: ['cerrada', 'resuelta'],
  cerrada: [],
  resuelta: [],
};

export function assertTransition(from: TradeState, to: TradeState) {
  if (!TRADE_TRANSITIONS[from].includes(to)) throw new ValidationError(`Transición no permitida: ${from} → ${to}`);
}

export type Resolution = 'gana' | 'pierde' | '50-50' | 'cancelado';

/** Pago por participación según resolución. Cancelado: se asume devolución del coste (documentado como supuesto). */
export function payoutPerShare(r: Resolution): Decimal | 'refund' {
  if (r === 'gana') return new Dec(1);
  if (r === 'pierde') return new Dec(0);
  if (r === '50-50') return new Dec('0.5');
  return 'refund';
}

export function settleResolution(shares: string, entryCost: string, r: Resolution): { payout: string; pnl: string } {
  const pps = payoutPerShare(r);
  const cost = new Dec(entryCost);
  const payout = pps === 'refund' ? cost : new Dec(shares).mul(pps);
  return { payout: payout.toDecimalPlaces(6).toFixed(), pnl: payout.minus(cost).toDecimalPlaces(6).toFixed() };
}

export function settleExit(shares: string, entryCost: string, exitPrice: string, feeRate: string): { exit_fee: string; payout: string; pnl: string } {
  const px = parsePrice(exitPrice, 'Precio de salida');
  const fee = round5(takerFee(shares, px, feeRate));
  const payout = new Dec(shares).mul(px).minus(fee);
  return { exit_fee: fee.toFixed(), payout: payout.toDecimalPlaces(6).toFixed(), pnl: payout.minus(entryCost).toDecimalPlaces(6).toFixed() };
}

export interface CalibrationPoint {
  forecast: number; // probabilidad propia
  market: number | null; // precio efectivo en el momento del análisis (referencia)
  outcome: number; // 1, 0 ó 0.5
}

export interface CalibrationBucket {
  from: number;
  to: number;
  n: number;
  mean_forecast: number;
  observed: number;
}

export interface CalibrationReport {
  n: number;
  brier_user: number | null;
  brier_market: number | null;
  n_market: number;
  buckets: CalibrationBucket[];
  warning?: string;
}

export function calibration(points: CalibrationPoint[], nBuckets = 5): CalibrationReport {
  const n = points.length;
  if (n === 0) return { n: 0, brier_user: null, brier_market: null, n_market: 0, buckets: [], warning: 'Sin análisis resueltos todavía.' };
  const brier = (xs: { f: number; o: number }[]) => xs.reduce((a, x) => a + (x.f - x.o) ** 2, 0) / xs.length;
  const withMarket = points.filter((p) => p.market !== null);
  const buckets: CalibrationBucket[] = [];
  for (let i = 0; i < nBuckets; i++) {
    const from = i / nBuckets;
    const to = (i + 1) / nBuckets;
    const inB = points.filter((p) => p.forecast >= from && (i === nBuckets - 1 ? p.forecast <= to : p.forecast < to));
    buckets.push({
      from, to, n: inB.length,
      mean_forecast: inB.length ? inB.reduce((a, p) => a + p.forecast, 0) / inB.length : NaN,
      observed: inB.length ? inB.reduce((a, p) => a + p.outcome, 0) / inB.length : NaN,
    });
  }
  return {
    n,
    brier_user: brier(points.map((p) => ({ f: p.forecast, o: p.outcome }))),
    brier_market: withMarket.length ? brier(withMarket.map((p) => ({ f: p.market!, o: p.outcome }))) : null,
    n_market: withMarket.length,
    buckets,
    warning: n < 30 ? `Muestra pequeña (N=${n}): la calibración no es concluyente.` : undefined,
  };
}
