/**
 * Motor cuantitativo de POLY. Aritmética decimal (decimal.js, precisión 40).
 * Posición hipotética LONG sobre un token de resultado (comprar YES o comprar NO = comprar ese token).
 *
 * Definiciones (versión de fórmulas FORMULA_VERSION):
 *   stake        = USDC destinados a comprar participaciones (sin comisión)
 *   shares       = participaciones obtenidas (cada una paga 1 USDC si el resultado ocurre)
 *   fee          = Σ niveles: shares_i × tasa × p_i × (1 − p_i), redondeo a 5 decimales (docs Polymarket)
 *   total_cost   = stake_filled + fee                         (= pérdida máxima)
 *   net_win      = shares − total_cost                        (si el resultado ocurre)
 *   EV           = q × shares − total_cost                    (q = probabilidad propia)
 *   ROI          = net_win / total_cost ; ROI esperado = EV / total_cost
 *   breakeven    = total_cost / shares ; edge = q − breakeven
 */
import Decimal from 'decimal.js';
import type { AnalysisResult, BookLevel, FeeInfo, PricingBasis } from '../shared/contracts';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { D as Dec };

export const FORMULA_VERSION = 'poly-formulas-1.0.0';
export const MONEY_DP = 6;

export class ValidationError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'ValidationError';
  }
}

export function parseDec(v: unknown, name: string): Decimal {
  if (typeof v !== 'string' && typeof v !== 'number') throw new ValidationError(`${name}: valor requerido`);
  const s = String(v).trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new ValidationError(`${name}: "${v}" no es un número decimal válido`);
  return new D(s);
}

export function parseProbability(v: unknown, name = 'Probabilidad'): Decimal {
  const d = parseDec(v, name);
  if (d.lt(0) || d.gt(1)) throw new ValidationError(`${name} debe estar entre 0 y 1 (recibido ${d.toFixed()})`);
  return d;
}

export function parsePrice(v: unknown, name = 'Precio'): Decimal {
  const d = parseDec(v, name);
  if (d.lte(0) || d.gte(1)) throw new ValidationError(`${name} debe estar estrictamente entre 0 y 1 (recibido ${d.toFixed()})`);
  return d;
}

export function parsePositive(v: unknown, name: string, max = '1000000000'): Decimal {
  const d = parseDec(v, name);
  if (d.lte(0)) throw new ValidationError(`${name} debe ser mayor que 0`);
  if (d.gt(max)) throw new ValidationError(`${name} excede el máximo permitido (${max})`);
  return d;
}

export function round5(d: Decimal): Decimal {
  return d.toDecimalPlaces(5, Decimal.ROUND_HALF_UP);
}

/** Comisión de taker documentada por Polymarket para C participaciones a precio p. */
export function takerFee(shares: Decimal.Value, price: Decimal.Value, rate: Decimal.Value): Decimal {
  const p = new D(price);
  return new D(shares).mul(rate).mul(p).mul(new D(1).minus(p));
}

export interface Fill {
  shares: Decimal;
  stake_filled: Decimal;
  fee_raw: Decimal;
  avg_price: Decimal;
  levels_used: number;
  filled_fully: boolean;
  unfilled_stake: Decimal;
  worst_price: Decimal;
}

/** Recorre los asks (de mejor a peor) gastando `stake` USDC. No asume ejecución al último precio. */
export function walkAsks(asks: BookLevel[], stake: Decimal, rate: Decimal): Fill {
  let remaining = new D(stake);
  let shares = new D(0);
  let fee = new D(0);
  let levels = 0;
  let worst = new D(0);
  const sorted = [...asks].sort((a, b) => new D(a.price).cmp(b.price));
  for (const lvl of sorted) {
    if (remaining.lte(0)) break;
    const p = new D(lvl.price);
    const size = new D(lvl.size);
    if (p.lte(0) || p.gte(1) || size.lte(0)) continue;
    const levelCost = p.mul(size);
    const take = remaining.gte(levelCost) ? size : remaining.div(p);
    shares = shares.plus(take);
    fee = fee.plus(takerFee(take, p, rate));
    remaining = remaining.minus(take.mul(p));
    levels++;
    worst = p;
  }
  if (remaining.lt('1e-12')) remaining = new D(0);
  const filled = new D(stake).minus(remaining);
  return {
    shares,
    stake_filled: filled,
    fee_raw: fee,
    avg_price: shares.gt(0) ? filled.div(shares) : new D(0),
    levels_used: levels,
    filled_fully: remaining.isZero(),
    unfilled_stake: remaining,
    worst_price: worst,
  };
}

export interface SellFill {
  shares_sold: Decimal;
  gross: Decimal;
  fee: Decimal;
  proceeds: Decimal;
  avg_price: Decimal;
  filled_fully: boolean;
}

/** Vende `shares` recorriendo los bids (de mejor a peor) con comisión de taker. */
export function walkBids(bids: BookLevel[], shares: Decimal, rate: Decimal): SellFill {
  let remaining = new D(shares);
  let gross = new D(0);
  let fee = new D(0);
  const sorted = [...bids].sort((a, b) => new D(b.price).cmp(a.price));
  for (const lvl of sorted) {
    if (remaining.lte(0)) break;
    const p = new D(lvl.price);
    const size = new D(lvl.size);
    if (p.lte(0) || p.gte(1) || size.lte(0)) continue;
    const take = D.min(size, remaining);
    gross = gross.plus(take.mul(p));
    fee = fee.plus(takerFee(take, p, rate));
    remaining = remaining.minus(take);
  }
  const sold = new D(shares).minus(remaining);
  const f = round5(fee);
  return { shares_sold: sold, gross, fee: f, proceeds: gross.minus(f), avg_price: sold.gt(0) ? gross.div(sold) : new D(0), filled_fully: remaining.lte('1e-12') };
}

export function flatFill(price: Decimal, stake: Decimal, rate: Decimal): Fill {
  const shares = stake.div(price);
  return {
    shares, stake_filled: stake, fee_raw: takerFee(shares, price, rate), avg_price: price,
    levels_used: 1, filled_fully: true, unfilled_stake: new D(0), worst_price: price,
  };
}

export interface QuoteInput {
  ask?: string;
  bid?: string;
  mid?: string;
  last?: string;
  indicative?: string;
}

export interface AnalysisParams {
  basis: PricingBasis;
  stake: string;
  user_probability: string;
  quote: QuoteInput;
  asks?: BookLevel[];
  manual_price?: string;
  slippage?: string;
  fee: Pick<FeeInfo, 'status' | 'rate'>;
  fee_assumption?: string;
  input_id?: string;
}

const fx = (d: Decimal, dp = MONEY_DP) => d.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP).toFixed();

export function resolveFeeRate(fee: Pick<FeeInfo, 'status' | 'rate'>, assumption?: string): { rate: Decimal; status: AnalysisResult['fee_status']; warning?: string } {
  if (fee.status === 'verified' && fee.rate !== undefined) return { rate: parseDec(fee.rate, 'Tasa de comisión'), status: 'verified' };
  if (assumption !== undefined && assumption !== '') {
    const r = parseDec(assumption, 'Comisión supuesta');
    if (r.lt(0) || r.gt('0.25')) throw new ValidationError('Comisión supuesta: tasa fuera de rango [0, 0.25]');
    return { rate: r, status: 'user_input', warning: `Comisión introducida por el usuario (tasa ${r.toFixed()}); no verificada con la fuente.` };
  }
  return { rate: new D(0), status: 'unknown', warning: 'Comisión DESCONOCIDA: los resultados NO incluyen comisión. Introduce una tasa supuesta para incluirla.' };
}

/** Cálculo principal. Lanza ValidationError ante entradas inválidas; devuelve avisos para limitaciones. */
export function computeAnalysis(p: AnalysisParams): AnalysisResult {
  const warnings: string[] = [];
  const stake = parsePositive(p.stake, 'Importe hipotético');
  const q = parseProbability(p.user_probability, 'Probabilidad propia');
  const slip = p.slippage !== undefined && p.slippage !== '' ? parseDec(p.slippage, 'Deslizamiento') : new D(0);
  if (slip.lt(0) || slip.gt('0.5')) throw new ValidationError('Deslizamiento debe estar entre 0 y 0.5 puntos de precio');
  const feeR = resolveFeeRate(p.fee, p.fee_assumption);
  if (feeR.warning) warnings.push(feeR.warning);

  let fill: Fill;
  let priceLabel = '';
  switch (p.basis) {
    case 'orderbook_walk': {
      if (!p.asks || p.asks.length === 0) throw new ValidationError('No hay libro de órdenes (asks) disponible: usa otra base de precio y decláralo.');
      fill = walkAsks(p.asks, stake, feeR.rate);
      priceLabel = `precio medio ejecutable recorriendo ${fill.levels_used} nivel(es) del libro`;
      if (!fill.filled_fully) warnings.push(`PROFUNDIDAD INSUFICIENTE: sólo se podrían ejecutar ${fx(fill.stake_filled, 2)} de ${fx(stake, 2)} USDC con el libro actual. Los resultados se calculan sobre la parte ejecutable.`);
      if (slip.gt(0)) warnings.push('El deslizamiento supuesto no se aplica al recorrido del libro (el libro ya modela el impacto).');
      break;
    }
    case 'best_ask': {
      if (!p.quote.ask) throw new ValidationError('No hay mejor oferta de venta (ask) disponible.');
      const price = parsePrice(new D(p.quote.ask).plus(slip).toFixed(), 'Mejor ask + deslizamiento');
      fill = flatFill(price, stake, feeR.rate);
      priceLabel = 'mejor ask + deslizamiento supuesto (sin verificar profundidad)';
      warnings.push('Se asume ejecución completa al mejor ask: no se ha verificado la profundidad disponible.');
      break;
    }
    case 'indicative': {
      const base = p.quote.indicative ?? p.quote.mid ?? p.quote.last;
      if (!base) throw new ValidationError('No hay precio indicativo disponible.');
      const price = parsePrice(new D(base).plus(slip).toFixed(), 'Precio indicativo + deslizamiento');
      fill = flatFill(price, stake, feeR.rate);
      priceLabel = 'precio indicativo (NO ejecutable) + deslizamiento';
      warnings.push('Precio INDICATIVO: no es una oferta ejecutable. El coste real puede ser mayor.');
      break;
    }
    case 'manual': {
      const price = parsePrice(new D(parseDec(p.manual_price ?? '', 'Precio manual')).plus(slip).toFixed(), 'Precio manual + deslizamiento');
      fill = flatFill(price, stake, feeR.rate);
      priceLabel = 'precio introducido manualmente + deslizamiento';
      warnings.push('Precio manual: hipótesis del usuario, no cotización de la fuente.');
      break;
    }
    default:
      throw new ValidationError('Base de precio desconocida');
  }

  if (fill.shares.lte(0)) {
    return { input_id: p.input_id ?? '', pricing_basis: p.basis, fee_status: feeR.status, warnings: [...warnings, 'No se obtuvieron participaciones.'], formulas: [], formula_version: FORMULA_VERSION };
  }
  if (fill.avg_price.gte('0.97')) warnings.push('Precio extremo (≥ 0,97): ganancia potencial muy pequeña frente a la pérdida máxima.');
  if (fill.avg_price.lte('0.03')) warnings.push('Precio extremo (≤ 0,03): resultado poco probable según el mercado; alta varianza.');

  const fee = round5(fill.fee_raw);
  const totalCost = fill.stake_filled.plus(fee);
  const netWin = fill.shares.minus(totalCost);
  const ev = q.mul(fill.shares).minus(totalCost);
  const roi = netWin.div(totalCost);
  const eroi = ev.div(totalCost);
  const breakeven = totalCost.div(fill.shares);
  const edge = q.minus(breakeven);
  if (netWin.lte(0)) warnings.push('Incluso si el resultado ocurre, la ganancia neta es ≤ 0 con estos costes.');

  return {
    input_id: p.input_id ?? '',
    pricing_basis: p.basis,
    effective_price: fx(fill.avg_price, 8),
    shares: fx(fill.shares),
    stake_filled: fx(fill.stake_filled),
    fee: fx(fee),
    fee_status: feeR.status,
    total_cost: fx(totalCost),
    max_loss: fx(totalCost),
    net_win: fx(netWin),
    expected_value: fx(ev),
    roi: fx(roi, 8),
    expected_roi: fx(eroi, 8),
    breakeven_probability: fx(breakeven, 8),
    edge: fx(edge, 8),
    warnings,
    formulas: [
      { name: 'Precio efectivo', formula: `stake_ejecutado / participaciones — ${priceLabel}`, value: fx(fill.avg_price, 6) },
      { name: 'Participaciones', formula: 'Σ niveles: min(tamaño, restante / precio)  ó  stake / precio', value: fx(fill.shares, 4) },
      { name: 'Comisión', formula: `Σ participaciones × tasa(${feeR.rate.toFixed()}) × p × (1 − p), redondeo 5 dec. [${feeR.status}]`, value: fx(fee, 5) },
      { name: 'Coste total = pérdida máxima', formula: 'stake_ejecutado + comisión', value: fx(totalCost, 2) },
      { name: 'Ganancia neta si ocurre', formula: 'participaciones × 1 − coste total', value: fx(netWin, 2) },
      { name: 'Valor esperado', formula: `q(${q.toFixed()}) × participaciones − coste total`, value: fx(ev, 2) },
      { name: 'Probabilidad de equilibrio', formula: 'coste total / participaciones', value: fx(breakeven, 4) },
    ],
    formula_version: FORMULA_VERSION,
  };
}

export interface SizeRow { stake: string; avg_price?: string; shares?: string; fill_pct: string; fee?: string; ev?: string; note?: string }

/** Simulación de tamaño: cómo cambian precio medio y EV al aumentar el importe (impacto de liquidez). */
export function sizeSweep(params: Omit<AnalysisParams, 'stake'>, stakes: string[]): SizeRow[] {
  return stakes.map((s) => {
    try {
      const r = computeAnalysis({ ...params, stake: s });
      const filled = new D(r.stake_filled ?? '0');
      return {
        stake: s, avg_price: r.effective_price, shares: r.shares, fill_pct: fx(filled.div(s).mul(100), 2), fee: r.fee, ev: r.expected_value,
        note: r.warnings.some((w) => w.startsWith('PROFUNDIDAD')) ? 'libro insuficiente' : undefined,
      };
    } catch (e) {
      return { stake: s, fill_pct: '0', note: (e as Error).message };
    }
  });
}

export interface ExitRow { exit_price: string; proceeds: string; exit_fee: string; pnl: string }

/** Escenarios de salida antes de la resolución vendiendo a un precio hipotético X (sin modelar libro de bids). */
export function exitScenarios(shares: string, totalCost: string, rate: string, prices: string[]): ExitRow[] {
  const sh = new D(shares);
  const tc = new D(totalCost);
  return prices.map((x) => {
    const px = new D(x);
    const f = round5(takerFee(sh, px, rate));
    const proceeds = sh.mul(px).minus(f);
    return { exit_price: px.toFixed(), proceeds: fx(proceeds, 2), exit_fee: fx(f, 5), pnl: fx(proceeds.minus(tc), 2) };
  });
}

export interface ProbRow { probability: string; ev: string; expected_roi: string }

export function probabilitySensitivity(shares: string, totalCost: string, center: string, deltas = ['-0.10', '-0.05', '0', '0.05', '0.10']): ProbRow[] {
  const sh = new D(shares);
  const tc = new D(totalCost);
  const c = new D(center);
  const rows: ProbRow[] = [];
  for (const d of deltas) {
    const q = D.min(1, D.max(0, c.plus(d)));
    const ev = q.mul(sh).minus(tc);
    rows.push({ probability: q.toFixed(), ev: fx(ev, 2), expected_roi: fx(ev.div(tc), 6) });
  }
  return rows;
}

/** Spread relativo y advertencias de libro. */
export function bookDiagnostics(bid?: string, ask?: string): { spread?: string; warnings: string[] } {
  const w: string[] = [];
  if (!bid || !ask) {
    if (!ask) w.push('Sin ofertas de venta (asks): no se puede comprar a precio ejecutable.');
    if (!bid) w.push('Sin ofertas de compra (bids): salida anticipada no ejecutable.');
    return { warnings: w };
  }
  const s = new D(ask).minus(bid);
  if (s.lt(0)) w.push('Libro cruzado (bid > ask): dato inconsistente.');
  if (s.gte('0.05')) w.push(`Spread amplio (${s.toFixed()}): el precio medio puede ser poco representativo.`);
  return { spread: s.toFixed(), warnings: w };
}
