/**
 * Cuenta de DINERO FICTICIO (paper trading) para Up/Down. Nunca toca dinero real ni envía órdenes.
 * - Una cuenta por fuente de datos (API real y simulado nunca se mezclan).
 * - Saldo editable por el usuario: depósito, retiro y reinicio (con libro de movimientos inmutable).
 * - Compras al libro REAL del momento (recorriendo asks) con comisión; ventas recorriendo bids;
 *   liquidación automática al resolverse la ventana (Up/Down paga 1 USDC por participación ganadora).
 * - Todo importe en decimal (strings), nunca float.
 */
import Decimal from 'decimal.js';
import { round5, ValidationError, walkAsks, walkBids, type Fill } from '../analytics/engine';
import { applyBook, normalizeBook } from '../connectors/normalize';
import { normalizeUpDownEvent, updownSlug, windowStartFor, type UpDownAsset, type UpDownInterval, type UpDownWindow } from '../connectors/updown';
import type { AccountView, OrderBook } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';
import { CRYPTO_FEE_RATE_DOCS } from './updown';

type Raw = Record<string, unknown>;
export const DEFAULT_PAPER_BALANCE = '1000';
type OpenOpts = { origin?: 'manual' | 'poly-auto'; prediction_id?: string; p_up?: number; label?: string; note?: string };

/** Cada cuánto se vuelve a consultar una ventana ya cerrada que sigue sin resolución publicada. */
export function recheckEverySec(secondsSinceEnd: number): number {
  if (secondsSinceEnd < 15 * 60) return 0; // cada paso (≈5 s)
  if (secondsSinceEnd < 2 * 3600) return 60;
  return 600;
}

export interface PaperAccount {
  source: string;
  balance: string;
  initial_balance: string;
  net_deposits: string;
  reset_at_utc: string;
  epoch: number;
  created_at_utc: string;
  updated_at_utc: string;
}

export interface PaperPosition {
  id: string;
  source: string;
  origin: 'manual' | 'poly-auto';
  prediction_id: string | null;
  slug: string;
  asset: string;
  interval: string;
  market_id: string;
  side: 'Up' | 'Down';
  token_id: string;
  window_start_utc: string;
  window_end_utc: string;
  opened_at_utc: string;
  stake: string;
  shares: string;
  avg_price: string;
  fee: string;
  fee_rate: string;
  cost: string;
  status: 'abierta' | 'ganada' | 'perdida' | 'vendida' | 'sin_resolucion';
  payout: string | null;
  pnl: string | null;
  closed_at_utc: string | null;
  p_up_at_entry: number | null;
  epoch: number;
  note: string;
}

const money = (v: Decimal.Value) => new Decimal(v).toDecimalPlaces(6).toFixed();

function parseAmount(v: unknown, name: string): Decimal {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new ValidationError(`${name}: introduce un número positivo`);
  const d = new Decimal(s);
  if (d.lte(0)) throw new ValidationError(`${name} debe ser mayor que 0`);
  if (d.gt('100000000')) throw new ValidationError(`${name}: máximo 100.000.000`);
  return d;
}

export class PaperService {
  constructor(private ctx: ServiceContext) {}

  private get source() {
    return this.ctx.provider.source;
  }

  account(): PaperAccount {
    let a = this.ctx.db.get<PaperAccount>('SELECT * FROM paper_accounts WHERE source = ?', [this.source]);
    if (!a) {
      const now = nowIso(this.ctx);
      this.ctx.db.tx(() => {
        this.ctx.db.raw.run('INSERT INTO paper_accounts(source, balance, initial_balance, net_deposits, reset_at_utc, created_at_utc, updated_at_utc) VALUES (?,?,?,?,?,?,?)', [this.source, DEFAULT_PAPER_BALANCE, DEFAULT_PAPER_BALANCE, '0', now, now, now]);
        this.ledger('apertura', DEFAULT_PAPER_BALANCE, DEFAULT_PAPER_BALANCE, null, `Cuenta ficticia creada con ${DEFAULT_PAPER_BALANCE} USDC`);
      });
      a = this.ctx.db.get<PaperAccount>('SELECT * FROM paper_accounts WHERE source = ?', [this.source])!;
    }
    return a;
  }

  private ledger(kind: string, amount: string, balanceAfter: string, ref: string | null, note: string) {
    this.ctx.db.raw.run('INSERT INTO paper_ledger(id, source, ts_utc, kind, amount, balance_after, ref_id, note) VALUES (?,?,?,?,?,?,?,?)', [this.ctx.newId(), this.source, nowIso(this.ctx), kind, amount, balanceAfter, ref, note]);
  }

  private setBalance(b: Decimal, extra: Partial<Record<'initial_balance' | 'net_deposits' | 'reset_at_utc', string>> = {}) {
    const sets = ['balance = ?', 'updated_at_utc = ?', ...Object.keys(extra).map((k) => `${k} = ?`)];
    this.ctx.db.raw.run(`UPDATE paper_accounts SET ${sets.join(', ')} WHERE source = ?`, [money(b), nowIso(this.ctx), ...Object.values(extra), this.source]);
  }

  deposit(amount: string) {
    const a = this.account();
    const d = parseAmount(amount, 'Importe');
    const nb = new Decimal(a.balance).plus(d);
    this.ctx.db.tx(() => {
      this.setBalance(nb, { net_deposits: money(new Decimal(a.net_deposits).plus(d)) });
      this.ledger('deposito', money(d), money(nb), null, 'Fondos ficticios añadidos');
    });
    return this.account();
  }

  withdraw(amount: string) {
    const a = this.account();
    const d = parseAmount(amount, 'Importe');
    if (d.gt(a.balance)) throw new ValidationError(`Saldo insuficiente: tienes ${new Decimal(a.balance).toFixed(2)} USDC ficticios`);
    const nb = new Decimal(a.balance).minus(d);
    this.ctx.db.tx(() => {
      this.setBalance(nb, { net_deposits: money(new Decimal(a.net_deposits).minus(d)) });
      this.ledger('retiro', money(d.neg()), money(nb), null, 'Fondos ficticios retirados');
    });
    return this.account();
  }

  /** Empieza de cero con un saldo nuevo. Exige no tener posiciones abiertas. */
  reset(amount: string) {
    this.account();
    const d = parseAmount(amount, 'Saldo inicial');
    const open = Number(this.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM paper_positions WHERE source = ? AND status = 'abierta'", [this.source])?.n ?? 0);
    if (open > 0) throw new ValidationError(`Tienes ${open} posición(es) abierta(s): véndelas o espera a que se resuelvan antes de reiniciar.`);
    const now = nowIso(this.ctx);
    this.ctx.db.tx(() => {
      this.setBalance(d, { initial_balance: money(d), net_deposits: '0', reset_at_utc: now });
      this.ctx.db.raw.run('UPDATE paper_accounts SET epoch = epoch + 1 WHERE source = ?', [this.source]);
      this.ledger('reinicio', money(d), money(d), null, `Cuenta reiniciada con ${d.toFixed(2)} USDC ficticios (el historial anterior se conserva)`);
    });
    return this.account();
  }

  /** Ventana actual + libro fresco (sin caché) del activo/intervalo. */
  private async currentWindow(asset: UpDownAsset, interval: UpDownInterval): Promise<{ w: UpDownWindow; books: OrderBook[]; now: number }> {
    const now = this.ctx.provider.nowSec();
    const start = windowStartFor(now, interval);
    const slug = updownSlug(asset, interval, start);
    const ev = await this.ctx.provider.getEventBySlug(slug);
    const w = ev ? normalizeUpDownEvent(ev as Raw, slug, now) : null;
    if (!w || !w.up_token_id || !w.down_token_id) throw new ValidationError('La ventana actual no está disponible en la fuente.');
    if (w.status !== 'abierta' || now >= w.end_sec - 5) throw new ValidationError('La ventana está cerrando o cerrada: espera a la siguiente.');
    const raw = await this.ctx.provider.getBooks([w.up_token_id, w.down_token_id]);
    const books = (raw as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), nowIso(this.ctx), this.source === 'fixture-simulado' ? 'fixture-simulado' : 'clob'));
    return { w, books, now };
  }

  feeRate(w: UpDownWindow) {
    return w.fee.status === 'verified' && w.fee.rate !== undefined ? w.fee.rate : String(CRYPTO_FEE_RATE_DOCS);
  }

  /** Compra manual con dinero ficticio al libro actual. `amount` = USDC para participaciones (sin comisión). */
  async buy(asset: UpDownAsset, interval: UpDownInterval, side: 'Up' | 'Down', amount: string, opts: { origin?: 'manual' | 'poly-auto'; prediction_id?: string; p_up?: number } = {}) {
    const stake = parseAmount(amount, 'Importe');
    const { w, books } = await this.currentWindow(asset, interval);
    const token = side === 'Up' ? w.up_token_id! : w.down_token_id!;
    const book = books.find((b) => b.token_id === token);
    if (!book?.asks.length) throw new ValidationError(`No hay ofertas de venta (asks) para ${side}: no se puede comprar ahora.`);
    const rate = this.feeRate(w);
    const fill = walkAsks(book.asks, stake, new Decimal(rate));
    return this.open(w, side, token, stake, fill, rate, opts);
  }

  /** Registra una posición desde un llenado ya calculado (lo usa el forward test). */
  open(w: UpDownWindow, side: 'Up' | 'Down', token: string, stake: Decimal, fill: Fill, rate: string, opts: OpenOpts = {}): PaperPosition {
    let id = '';
    this.account(); // crea la cuenta si falta, fuera de la transacción (sql.js no admite transacciones anidadas)
    this.ctx.db.tx(() => { id = this.openNoTx(w, side, token, stake, fill, rate, opts); });
    return this.ctx.db.get<PaperPosition>('SELECT * FROM paper_positions WHERE id = ?', [id])!;
  }

  /** Igual que `open` pero dentro de una transacción ya abierta por quien llama (el piloto guarda su decisión en la misma). Devuelve el id. */
  openNoTx(w: UpDownWindow, side: 'Up' | 'Down', token: string, stake: Decimal, fill: Fill, rate: string, opts: OpenOpts = {}): string {
    if (fill.shares.lte(0)) throw new ValidationError('No se obtuvo ninguna participación con el libro actual.');
    const fee = round5(fill.fee_raw);
    const cost = fill.stake_filled.plus(fee);
    const a = this.account();
    if (cost.gt(a.balance)) throw new ValidationError(`Saldo ficticio insuficiente: necesitas ${cost.toFixed(2)} USDC y tienes ${new Decimal(a.balance).toFixed(2)}.`);
    const id = this.ctx.newId();
    const nb = new Decimal(a.balance).minus(cost);
    const note = opts.note ?? (fill.filled_fully ? '' : `Profundidad insuficiente: se ejecutaron ${fill.stake_filled.toFixed(2)} de ${stake.toFixed(2)} USDC.`);
    const origin = opts.origin ?? 'manual';
    this.ctx.db.raw.run(
      `INSERT INTO paper_positions(id, source, origin, prediction_id, slug, asset, interval, market_id, side, token_id, window_start_utc, window_end_utc, opened_at_utc,
        stake, shares, avg_price, fee, fee_rate, cost, status, p_up_at_entry, epoch, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'abierta',?,?,?)`,
      [id, this.source, origin, opts.prediction_id ?? null, w.slug, w.asset, w.interval, w.market_id, side, token, w.start_utc, w.end_utc, nowIso(this.ctx),
        money(fill.stake_filled), money(fill.shares), fill.avg_price.toDecimalPlaces(6).toFixed(), fee.toFixed(), rate, money(cost), opts.p_up ?? null, a.epoch, note],
    );
    this.setBalance(nb);
    this.ledger('compra', money(cost.neg()), money(nb), id, `${opts.label ?? (origin === 'poly-auto' ? 'POLY' : 'Manual')}: ${w.asset.toUpperCase()} ${w.interval} ${side} · ${fill.shares.toFixed(2)} part. a ${fill.avg_price.toFixed(4)}`);
    return id;
  }

  /** Vende una posición abierta recorriendo los bids actuales. */
  async sell(positionId: string) {
    const p = this.ctx.db.get<PaperPosition>('SELECT * FROM paper_positions WHERE id = ? AND source = ?', [positionId, this.source]);
    if (!p) throw new ValidationError('Posición no encontrada.');
    if (p.status !== 'abierta') throw new ValidationError('La posición ya está cerrada.');
    const now = this.ctx.provider.nowSec();
    if (now >= Date.parse(p.window_end_utc) / 1000 - 5) throw new ValidationError('La ventana está cerrando: la posición se liquidará con la resolución.');
    const raw = await this.ctx.provider.getBooks([p.token_id]);
    const book = (raw as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), nowIso(this.ctx), 'clob')).find((b) => b.token_id === p.token_id);
    if (!book?.bids.length) throw new ValidationError('No hay compradores (bids) ahora mismo: no se puede vender.');
    const s = walkBids(book.bids, new Decimal(p.shares), new Decimal(p.fee_rate));
    if (!s.filled_fully) throw new ValidationError(`Los bids sólo absorben ${s.shares_sold.toFixed(2)} de ${new Decimal(p.shares).toFixed(2)} participaciones: venta parcial no soportada, espera o vende más tarde.`);
    const a = this.account();
    const nb = new Decimal(a.balance).plus(s.proceeds);
    const pnl = s.proceeds.minus(p.cost);
    this.ctx.db.tx(() => {
      this.ctx.db.raw.run("UPDATE paper_positions SET status = 'vendida', payout = ?, pnl = ?, closed_at_utc = ?, note = ? WHERE id = ?", [money(s.proceeds), money(pnl), nowIso(this.ctx), `Vendida a ${s.avg_price.toFixed(4)} (comisión ${s.fee.toFixed(5)})`, p.id]);
      this.setBalance(nb);
      this.ledger('venta', money(s.proceeds), money(nb), p.id, `Venta ${p.asset.toUpperCase()} ${p.interval} ${p.side}: P&L ${pnl.toFixed(2)}`);
    });
    return this.ctx.db.get<PaperPosition>('SELECT * FROM paper_positions WHERE id = ?', [p.id])!;
  }

  private lastCheck = new Map<string, number>();

  /**
   * Liquida posiciones cuya ventana ya tiene resolución OFICIAL publicada (outcomePrices 1/0 en la fuente).
   * Sin resolución la posición sigue abierta (el dinero sigue comprometido) y se vuelve a consultar con espera creciente:
   * nunca se inventa un resultado ni se devuelve el coste por supuesto (las ≤0.7.0 lo hacían a las 3 h; esas filas
   * antiguas `sin_resolucion` también se vuelven a comprobar y se corrigen si la fuente ya resolvió).
   * Devuelve las posiciones liquidadas. Seguro de llamar a menudo.
   */
  async settle(errors: string[] = []): Promise<number> {
    const now = this.ctx.provider.nowSec();
    const candidates = this.ctx.db.all<PaperPosition>(
      "SELECT * FROM paper_positions WHERE source = ? AND status IN ('abierta','sin_resolucion') AND window_end_utc <= ? ORDER BY window_end_utc",
      [this.source, new Date((now - 30) * 1000).toISOString()]);
    const due = candidates.filter((p) => {
      const end = Date.parse(p.window_end_utc) / 1000;
      const every = p.status === 'sin_resolucion' ? 600 : recheckEverySec(now - end);
      return now - (this.lastCheck.get(p.id) ?? 0) >= every;
    }).slice(0, 30);
    let n = 0;
    const bySlug = new Map<string, UpDownWindow | null>();
    for (const p of due) {
      this.lastCheck.set(p.id, now);
      try {
        if (!bySlug.has(p.slug)) {
          const ev = await this.ctx.provider.getEventBySlug(p.slug);
          bySlug.set(p.slug, ev ? normalizeUpDownEvent(ev as Raw, p.slug, now) : null);
        }
        const w = bySlug.get(p.slug);
        if (!w?.winner) continue;
        const won = w.winner === p.side;
        const payout = won ? new Decimal(p.shares) : new Decimal(0);
        const pnl = payout.minus(p.cost);
        const a = this.account();
        if (p.status === 'abierta') {
          const nb = new Decimal(a.balance).plus(payout);
          this.ctx.db.tx(() => {
            this.ctx.db.raw.run('UPDATE paper_positions SET status = ?, payout = ?, pnl = ?, closed_at_utc = ? WHERE id = ?', [won ? 'ganada' : 'perdida', money(payout), money(pnl), nowIso(this.ctx), p.id]);
            this.setBalance(nb);
            this.ledger('cobro', money(payout), money(nb), p.id, `${p.asset.toUpperCase()} ${p.interval} ${p.side}: ${won ? 'ganada' : 'perdida'} (resultado oficial ${w.winner}) · P&L ${pnl.toFixed(2)}`);
          });
        } else {
          // Fila antigua: se devolvió el coste por supuesto. Ahora hay resultado oficial: se corrige saldo y registro.
          const delta = payout.minus(p.cost);
          const nb = new Decimal(a.balance).plus(delta);
          this.ctx.db.tx(() => {
            this.ctx.db.raw.run('UPDATE paper_positions SET status = ?, payout = ?, pnl = ?, note = ? WHERE id = ?', [won ? 'ganada' : 'perdida', money(payout), money(pnl), `${p.note ? p.note + ' · ' : ''}Corregida: antes se había devuelto el coste por supuesto; resultado oficial ${w.winner}.`, p.id]);
            this.setBalance(nb);
            this.ledger('cobro', money(delta), money(nb), p.id, `Corrección ${p.asset.toUpperCase()} ${p.interval} ${p.side}: resultado oficial ${w.winner} (antes «coste devuelto por supuesto») · ajuste ${delta.toFixed(2)}`);
          });
        }
        n++;
      } catch (e) {
        errors.push(`liquidar ${p.slug}: ${(e as Error).message}`);
      }
    }
    return n;
  }

  /** Último instante (s) en que se consultó la resolución de una posición, si se hizo en esta sesión. */
  lastCheckSec(positionId: string): number | undefined {
    return this.lastCheck.get(positionId);
  }

  /** Fuerza volver a consultar en el próximo paso las posiciones sin resolución (botón «Volver a verificar»). */
  recheckNow() {
    this.lastCheck.clear();
  }

  positions(opts: { status?: 'abiertas' | 'cerradas'; limit?: number; pair?: string } = {}): PaperPosition[] {
    const where = ['source = ?'];
    const params: (string | number)[] = [this.source];
    if (opts.status === 'abiertas') where.push("status = 'abierta'");
    if (opts.status === 'cerradas') where.push("status <> 'abierta'");
    if (opts.pair) {
      const [a, i] = opts.pair.split(':');
      where.push('asset = ? AND interval = ?');
      params.push(a!, i!);
    }
    params.push(opts.limit ?? 50);
    return this.ctx.db.all<PaperPosition>(`SELECT * FROM paper_positions WHERE ${where.join(' AND ')} ORDER BY opened_at_utc DESC LIMIT ?`, params);
  }

  movements(limit = 50) {
    return this.ctx.db.all('SELECT * FROM paper_ledger WHERE source = ? ORDER BY ts_utc DESC, rowid DESC LIMIT ?', [this.source, limit]);
  }

  /** Resumen de la cuenta desde el último reinicio. */
  summary() {
    const a = this.account();
    const since = a.reset_at_utc;
    const closed = this.ctx.db.all<PaperPosition>("SELECT * FROM paper_positions WHERE source = ? AND status <> 'abierta' AND epoch = ? ORDER BY closed_at_utc, rowid", [this.source, a.epoch]);
    const open = this.ctx.db.all<PaperPosition>("SELECT * FROM paper_positions WHERE source = ? AND status = 'abierta'", [this.source]);
    const openCost = open.reduce((s, p) => s.plus(p.cost), new Decimal(0));
    const equity = new Decimal(a.balance).plus(openCost);
    const base = new Decimal(a.initial_balance).plus(a.net_deposits);
    const realized = closed.reduce((s, p) => s.plus(p.pnl ?? 0), new Decimal(0));
    let cum = new Decimal(0);
    let peak = new Decimal(0);
    let mdd = new Decimal(0);
    const curve = closed.map((p) => {
      cum = cum.plus(p.pnl ?? 0);
      if (cum.gt(peak)) peak = cum;
      if (peak.minus(cum).gt(mdd)) mdd = peak.minus(cum);
      return { t: p.closed_at_utc!, pnl: Number(cum.toFixed(2)) };
    });
    const by = (origin: string) => {
      const xs = closed.filter((p) => p.origin === origin);
      const pnl = xs.reduce((s, p) => s.plus(p.pnl ?? 0), new Decimal(0));
      const cost = xs.reduce((s, p) => s.plus(p.cost), new Decimal(0));
      return { n: xs.length, wins: xs.filter((p) => Number(p.pnl) > 0).length, pnl: pnl.toFixed(2), roi: cost.gt(0) ? Number(pnl.div(cost).toFixed(6)) : null };
    };
    // `equity` aquí es saldo + coste de lo abierto (base de coste, NO valor de mercado). Para valor estimado usar view().
    const decided = closed.filter((p) => p.status !== 'sin_resolucion');
    return {
      source: a.source,
      account: a,
      balance: new Decimal(a.balance).toFixed(2),
      open_positions: open.length,
      open_cost: openCost.toFixed(2),
      equity: equity.toFixed(2),
      base: base.toFixed(2),
      total_pnl: equity.minus(base).toFixed(2),
      total_return: base.gt(0) ? Number(equity.minus(base).div(base).toFixed(6)) : null,
      realized_pnl: realized.toFixed(2),
      closed: decided.length,
      wins: decided.filter((p) => Number(p.pnl) > 0).length,
      win_rate: decided.length ? decided.filter((p) => Number(p.pnl) > 0).length / decided.length : null,
      max_drawdown: mdd.toFixed(2),
      manual: by('manual'),
      poly: by('poly-auto'),
      curve,
      since_utc: since,
    };
  }

  /**
   * Cuenta desglosada. Valora una posición abierta sólo si su ventana sigue abierta y los bids actuales absorben TODAS
   * sus participaciones (venta simulada con comisión). Si no, queda «sin valorar»: nunca se usa 0 ni el coste como valor.
   */
  async view(): Promise<AccountView> {
    const a = this.account();
    const now = this.ctx.provider.nowSec();
    const closed = this.ctx.db.all<PaperPosition>("SELECT * FROM paper_positions WHERE source = ? AND status <> 'abierta' AND epoch = ?", [this.source, a.epoch]);
    const open = this.ctx.db.all<PaperPosition>("SELECT * FROM paper_positions WHERE source = ? AND status = 'abierta'", [this.source]);
    const live = open.filter((p) => now < Date.parse(p.window_end_utc) / 1000 - 5);
    let books: OrderBook[] = [];
    if (live.length) {
      try {
        const raw = await this.ctx.provider.getBooks([...new Set(live.map((p) => p.token_id))]);
        books = (raw as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), nowIso(this.ctx), this.source === 'fixture-simulado' ? 'fixture-simulado' : 'clob'));
      } catch { books = []; }
    }
    let committed = new Decimal(0);
    let value = new Decimal(0);
    let valuedCost = new Decimal(0);
    let unvaluedCost = new Decimal(0);
    let valued = 0;
    for (const p of open) {
      committed = committed.plus(p.cost);
      const book = live.includes(p) ? books.find((b) => b.token_id === p.token_id) : undefined;
      const sale = book?.bids.length ? walkBids(book.bids, new Decimal(p.shares), new Decimal(p.fee_rate)) : null;
      if (sale?.filled_fully) {
        value = value.plus(sale.proceeds);
        valuedCost = valuedCost.plus(p.cost);
        valued++;
      } else {
        unvaluedCost = unvaluedCost.plus(p.cost);
      }
    }
    const real = closed.filter((p) => p.status === 'ganada' || p.status === 'perdida' || p.status === 'vendida');
    const realized = real.reduce((s2, p) => s2.plus(p.pnl ?? 0), new Decimal(0));
    // Cada componente se redondea al céntimo y el total es la suma de lo mostrado (así cuadra a la vista).
    const unrealized = valued ? value.toDecimalPlaces(2).minus(valuedCost.toDecimalPlaces(2)) : null;
    const total = realized.toDecimalPlaces(2).plus(unrealized ?? 0);
    const contributed = new Decimal(a.initial_balance).plus(a.net_deposits);
    return {
      source: a.source,
      data_mode: a.source === 'fixture-simulado' ? 'simulado' : 'real',
      since_utc: a.reset_at_utc,
      contributed: contributed.toFixed(2),
      available: new Decimal(a.balance).toFixed(2),
      committed: committed.toFixed(2),
      open_positions: open.length,
      estimated_value: valued ? value.toFixed(2) : null,
      valued_positions: valued,
      unvalued_positions: open.length - valued,
      unvalued_cost: unvaluedCost.toFixed(2),
      realized_pnl: realized.toFixed(2),
      unrealized_pnl: unrealized ? unrealized.toFixed(2) : null,
      total_pnl: total.toFixed(2),
      total_return: contributed.gt(0) ? total.div(contributed).toDecimalPlaces(6).toFixed() : null,
      includes_estimate: open.length > 0,
      closed: real.length,
      wins: real.filter((p) => new Decimal(p.pnl ?? 0).gt(0)).length,
      losses: real.filter((p) => new Decimal(p.pnl ?? 0).lt(0)).length,
      legacy_assumed: closed.filter((p) => p.status === 'sin_resolucion').length,
      valued_at_utc: nowIso(this.ctx),
    };
  }

  /** Valor de mercado actual de posiciones abiertas de una ventana (al mejor bid). */
  markToMarket(positions: PaperPosition[], books: OrderBook[]) {
    return positions.map((p) => {
      const b = books.find((x) => x.token_id === p.token_id);
      const q = applyBook({ outcome_token_id: p.token_id, outcome_label: p.side }, b);
      const bid = q.bid ? new Decimal(q.bid) : null;
      const value = bid ? bid.mul(p.shares) : null;
      return { ...p, mark_bid: q.bid ?? null, mark_value: value ? value.toFixed(2) : null, unrealized_pnl: value ? value.minus(p.cost).toFixed(2) : null };
    });
  }
}

