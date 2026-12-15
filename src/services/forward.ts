/**
 * Prueba hacia delante (forward test) automática de las predicciones Up/Down de POLY.
 * Mientras la app está abierta, en cada ventana de los pares activados:
 *   1) a `seconds_before_close` del cierre calcula la predicción con los datos disponibles EN ESE MOMENTO
 *      y la guarda (una sola vez por ventana y fuente, inmutable);
 *   2) tras el cierre consulta la resolución y califica: acierto de dirección, Brier del modelo y del mercado,
 *      y P&L simulado si se hubiera seguido la recomendación (compra al libro real + comisión).
 * No ejecuta órdenes reales. Por construcción no puede usar información futura.
 */
import Decimal from 'decimal.js';
import { round5, walkAsks } from '../analytics/engine';
import { calibration } from '../domain/journal';
import { normalizeBook, applyBook } from '../connectors/normalize';
import { normalizeUpDownEvent, UPDOWN_INTERVALS, updownSlug, windowStartFor, type UpDownAsset, type UpDownInterval, type UpDownWindow } from '../connectors/updown';
import { UPDOWN_MODEL_VERSION } from '../analytics/updownModel';
import { computePrediction, loadTwapReference } from './updown';
import { PaperService } from './paper';
import type { MeasureService } from './measure';
import { nowIso, type ServiceContext } from './context';

type Raw = Record<string, unknown>;

export interface AutoConfig {
  enabled: boolean;
  pairs: string[]; // 'btc:15m'
  seconds_before_close: Record<UpDownInterval, number>;
  stake: string;
  min_edge: string;
  /** Operar automáticamente con DINERO FICTICIO cuando POLY recomienda comprar. */
  auto_trade: boolean;
  stake_mode: 'fixed' | 'percent';
  /** % del saldo ficticio por operación (si stake_mode = percent). */
  stake_percent: number;
  /** edge: sólo si la recomendación es comprar (ventaja ≥ mínimo). direction: sigue el lado más probable. */
  /** late: vigila el tramo final y compra una vez si probabilidad Y ventaja alcanzan el mínimo. */
  trade_mode: 'edge' | 'direction' | 'late';
  /** Modo direction: no comprar por encima de este precio. */
  max_entry_price: number;
  /** Modo direction: confianza mínima |P−0,5|×2 (0,1 ⇒ P ≥ 55 %). */
  min_confidence: number;
  /** Modo late: vigila desde late_from_seconds hasta late_to_seconds antes del cierre. */
  late_from_seconds: number;
  late_to_seconds: number;
  /** Modo late: probabilidad mínima del lado comprado (0,5–0,99). */
  late_min_prob: number;
  /** Frenos (todos los modos). Pérdida máxima del piloto por día UTC, en USDC; '0' = sin límite. */
  max_daily_loss: string;
  /** Pérdidas seguidas que pausan el piloto hasta el día siguiente (UTC) o hasta reanudar; 0 = sin límite. */
  max_loss_streak: number;
}

export interface BrakeStatus {
  paused: boolean;
  reason: string;
  /** P&L cerrado del piloto desde las 00:00 UTC (o desde la última reanudación). */
  pnl: string;
  open_cost: string;
  loss_streak: number;
}

export const DEFAULT_AUTO: AutoConfig = {
  enabled: true,
  pairs: ['btc:15m', 'btc:5m'],
  seconds_before_close: { '5m': 60, '15m': 120 },
  stake: '10',
  min_edge: '0.03',
  // 0.8.0: el piloto antiguo multipar queda apagado por defecto; lo sustituye el piloto de prueba (services/pilot.ts).
  auto_trade: false,
  stake_mode: 'fixed',
  stake_percent: 2,
  trade_mode: 'late',
  max_entry_price: 0.8,
  min_confidence: 0.1,
  late_from_seconds: 60,
  late_to_seconds: 15,
  late_min_prob: 0.9,
  max_daily_loss: '50',
  max_loss_streak: 4,
};

const BRAKES_RESET_KEY = 'autopilot_brakes_reset';
const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`;
const sideLabel = (s: 'up' | 'down') => (s === 'up' ? 'Up' : 'Down');

/** Segundos antes del cierre en que se registra la predicción. En modo late, nunca después de empezar a vigilar. */
export function decisionSeconds(cfg: AutoConfig, interval: UpDownInterval): number {
  const base = cfg.seconds_before_close[interval] ?? 60;
  const s = cfg.auto_trade && cfg.trade_mode === 'late' ? Math.max(base, cfg.late_from_seconds) : base;
  return Math.min(Math.max(s, 10), UPDOWN_INTERVALS[interval] - 10);
}

export interface PredictionRow {
  id: string;
  slug: string;
  source: string;
  asset: string;
  interval: string;
  market_id: string;
  window_start_utc: string;
  window_end_utc: string;
  decided_at_utc: string;
  p_up: number;
  market_p_up: number | null;
  action: 'up' | 'down' | 'none';
  ev_per_share: number | null;
  entry_price: string | null;
  shares: string | null;
  cost: string | null;
  status: 'pendiente' | 'resuelta' | 'sin_resolucion';
  winner: 'Up' | 'Down' | null;
  pnl: string | null;
  price_to_beat: number;
  price_used: number;
  ptb_source: string;
  up_ask: string | null;
  down_ask: string | null;
  fee_rate: string;
}

type Evaluate = (slug: string, start: number, now: number) => ReturnType<ForwardTester['evaluate']>;

export class ForwardTester {
  private busy = false;
  /** Ventanas con price to beat ya publicado: tokens, comisión y price to beat no cambian. */
  private windows = new Map<string, UpDownWindow>();
  public lastTick: { at_utc: string; recorded: number; resolved: number; errors: string[] } | null = null;

  constructor(private ctx: ServiceContext, private paper: PaperService, private measure: MeasureService) {}

  config(): AutoConfig {
    const r = this.ctx.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'autopredict'");
    if (!r) return DEFAULT_AUTO;
    try {
      return { ...DEFAULT_AUTO, ...JSON.parse(r.value) };
    } catch {
      return DEFAULT_AUTO;
    }
  }

  setConfig(c: AutoConfig) {
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', ['autopredict', JSON.stringify(c)]);
    return c;
  }

  /** Estado de los frenos del piloto: pérdida del día y racha de pérdidas (sólo operaciones del piloto). */
  brakes(cfg = this.config()): BrakeStatus {
    const source = this.ctx.provider.source;
    const midnight = `${nowIso(this.ctx).slice(0, 10)}T00:00:00.000Z`;
    const reset = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [BRAKES_RESET_KEY])?.value ?? '';
    const since = reset > midnight ? reset : midnight;
    const epoch = this.paper.account().epoch;
    const closed = this.ctx.db.all<{ pnl: string | null }>(
      "SELECT pnl FROM paper_positions WHERE source = ? AND origin = 'poly-auto' AND epoch = ? AND status IN ('ganada','perdida','vendida') AND closed_at_utc > ? ORDER BY closed_at_utc, rowid", [source, epoch, since]);
    const open = this.ctx.db.all<{ cost: string }>("SELECT cost FROM paper_positions WHERE source = ? AND origin = 'poly-auto' AND status = 'abierta'", [source]);
    const pnl = closed.reduce((a, p) => a.plus(p.pnl ?? 0), new Decimal(0));
    const openCost = open.reduce((a, p) => a.plus(p.cost), new Decimal(0));
    let streak = 0;
    for (const p of closed) streak = Number(p.pnl) < 0 ? streak + 1 : 0;
    const limit = new Decimal(cfg.max_daily_loss);
    let reason = '';
    if (limit.gt(0) && pnl.neg().gte(limit)) reason = `pérdida del día ${pnl.neg().toFixed(2)} USDC ≥ límite ${limit.toFixed(2)}`;
    else if (cfg.max_loss_streak > 0 && streak >= cfg.max_loss_streak) reason = `${streak} pérdidas seguidas (límite ${cfg.max_loss_streak})`;
    return { paused: reason !== '', reason, pnl: pnl.toFixed(2), open_cost: openCost.toFixed(2), loss_streak: streak };
  }

  /** Reanuda el piloto a petición del usuario: los frenos vuelven a contar desde ahora. */
  resumeBrakes(): BrakeStatus {
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [BRAKES_RESET_KEY, nowIso(this.ctx)]);
    return this.brakes();
  }

  /** Un paso del programador. Seguro de llamar a menudo (idempotente). */
  async tick(): Promise<{ recorded: number; resolved: number; traded: number; measured: number; errors: string[] }> {
    if (this.busy) return { recorded: 0, resolved: 0, traded: 0, measured: 0, errors: [] };
    this.busy = true;
    const errors: string[] = [];
    let recorded = 0;
    let resolved = 0;
    let traded = 0;
    let measured = 0;
    try {
      const cfg = this.config();
      // Primero se liquida: los frenos deben conocer las pérdidas ya resueltas antes de decidir.
      resolved += await this.paper.settle(errors);
      const run = this.measure.active();
      const pairs = [...new Set([...(cfg.enabled ? cfg.pairs : []), ...(run?.config.pairs ?? [])])];
      if (pairs.length) {
        // En paralelo: en el último minuto, revisar los pares uno tras otro llegaba tarde. La compra en sí es síncrona,
        // así que los frenos y el saldo ven siempre las posiciones abiertas por los demás pares.
        await Promise.all(pairs.map(async (pair) => {
          const [asset, interval] = pair.split(':') as [UpDownAsset, UpDownInterval];
          if (!UPDOWN_INTERVALS[interval]) return;
          try {
            // Piloto y medición comparten la misma evaluación: una sola descarga por par y paso.
            let shared: ReturnType<ForwardTester['evaluate']> | undefined;
            const ev: Evaluate = (slug, start, now) => (shared ??= this.evaluate(slug, asset, start, now, cfg));
            const due = run && this.measure.due(run, asset, interval, this.ctx.provider.nowSec());
            if (run && due) {
              const e = await ev(due.slug, due.start, this.ctx.provider.nowSec());
              if (this.measure.record(run, due.checkpoint, e)) measured++;
            }
            if (!cfg.enabled || !cfg.pairs.includes(pair)) return;
            if (await this.maybeRecord(asset, interval, this.ctx.provider.nowSec(), cfg, ev)) recorded++;
            if (cfg.auto_trade && cfg.trade_mode === 'late' && (await this.maybeLateTrade(asset, interval, cfg, ev))) traded++;
          } catch (e) {
            errors.push(`${pair}: ${(e as Error).message}`);
          }
        }));
      }
      resolved += await this.resolvePending(this.ctx.provider.nowSec(), errors);
      measured += await this.measure.resolve(errors);
    } finally {
      this.busy = false;
    }
    this.lastTick = { at_utc: nowIso(this.ctx), recorded, resolved, errors };
    if (errors.length) this.ctx.log('warn', `forward-test: ${errors.join(' | ')}`);
    return { recorded, resolved, traded, measured, errors };
  }

  /** Para otros servicios (piloto de prueba): misma evaluación y misma caché de ventanas que el marcador. */
  evaluateWindow(slug: string, asset: UpDownAsset, start: number, now: number) {
    return this.evaluate(slug, asset, start, now, this.config());
  }

  /** Ventana, libros y predicción con lo disponible en `now`. */
  private async evaluate(slug: string, asset: UpDownAsset, start: number, now: number, cfg: AutoConfig) {
    const t0 = Date.now();
    const source = this.ctx.provider.source;
    const key = `${source}|${slug}`;
    let w = this.windows.get(key) ?? null;
    if (!w) {
      const ev = await this.ctx.provider.getEventBySlug(slug);
      if (!ev) throw new Error(`ventana ${slug} no publicada`);
      w = normalizeUpDownEvent(ev as Raw, slug, now);
      if (w?.price_to_beat !== undefined && w.up_token_id && w.down_token_id) {
        if (this.windows.size >= 32) this.windows.delete(this.windows.keys().next().value!);
        this.windows.set(key, w);
      }
    }
    if (!w || !w.up_token_id || !w.down_token_id) throw new Error(`tokens no identificables en ${slug}`);
    const [rawBooks, klines, twap] = await Promise.all([
      this.ctx.provider.getBooks([w.up_token_id, w.down_token_id]),
      this.ctx.provider.getReferenceKlines(asset, start - 3660, now),
      loadTwapReference(this.ctx.provider, w, now),
    ]);
    const books = (rawBooks as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), nowIso(this.ctx), source === 'fixture-simulado' ? 'fixture-simulado' : 'clob'));
    const bookUp = books.find((b) => b.token_id === w.up_token_id);
    const bookDown = books.find((b) => b.token_id === w.down_token_id);
    const up = applyBook({ outcome_token_id: w.up_token_id, outcome_label: 'Up', indicative_price: w.up_indicative }, bookUp);
    const down = applyBook({ outcome_token_id: w.down_token_id, outcome_label: 'Down', indicative_price: w.down_indicative }, bookDown);
    const p = computePrediction(w, up, down, klines, now, Number(cfg.min_edge), source === 'fixture-simulado', twap);
    if (!p.ok || !p.output || !p.recommendation) throw new Error(`sin predicción para ${slug}: ${p.error}`);
    return { now, latency_ms: Date.now() - t0, w, bookUp, bookDown, up, down, klines, p, output: p.output, recommendation: p.recommendation, tokens: { up: w.up_token_id, down: w.down_token_id } };
  }

  /**
   * Compra con dinero ficticio al libro recorrido. Aplica los frenos. Con `minEdge` exige además que el libro cubra
   * todo el importe y que P − coste real por participación (precio medio + comisión) ≥ minEdge.
   */
  private openAuto(e: Awaited<ReturnType<ForwardTester['evaluate']>>, side: 'up' | 'down', cfg: AutoConfig, predId: string | undefined, minEdge?: Decimal): string {
    const brakes = this.brakes(cfg);
    if (brakes.paused) throw new Error(`piloto en pausa: ${brakes.reason}`);
    const book = side === 'up' ? e.bookUp : e.bookDown;
    const bal = new Decimal(this.paper.account().balance);
    const stake = cfg.stake_mode === 'percent' ? bal.mul(Math.min(Math.max(cfg.stake_percent, 0.1), 100)).div(100).toDecimalPlaces(2, Decimal.ROUND_DOWN) : new Decimal(cfg.stake);
    if (stake.lt('1')) throw new Error('importe por operación < 1 USDC');
    if (!book?.asks.length) throw new Error(`nadie vende ${sideLabel(side)} ahora mismo (libro sin ofertas de venta)`);
    const fill = walkAsks(book.asks, stake, new Decimal(e.p.fee_rate));
    const cost = fill.stake_filled.plus(round5(fill.fee_raw));
    if (minEdge) {
      if (!fill.filled_fully) throw new Error(`poca liquidez: el libro sólo cubre ${fill.stake_filled.toFixed(2)} de ${stake.toFixed(2)} USDC`);
      const prob = side === 'up' ? e.output.p_up : e.output.p_down;
      const unit = cost.div(fill.shares);
      if (new Decimal(prob).minus(unit).lt(minEdge)) throw new Error(`${sideLabel(side)} ${pct(prob)} pero cuesta ${unit.toFixed(3)} con comisión: ventaja menor que ${minEdge.mul(100).toFixed(1)} ¢`);
    }
    const limit = new Decimal(cfg.max_daily_loss);
    // Peor caso: se pierden todas las posiciones abiertas y ésta. Así el límite no se puede rebasar.
    const worst = new Decimal(brakes.pnl).neg().plus(brakes.open_cost).plus(cost);
    if (limit.gt(0) && worst.gt(limit)) throw new Error(`freno diario: si perdiera, la pérdida del día llegaría a ${worst.toFixed(2)} USDC (límite ${limit.toFixed(2)})`);
    const pos = this.paper.open(e.w, side === 'up' ? 'Up' : 'Down', e.tokens[side], stake, fill, String(e.p.fee_rate), { origin: 'poly-auto', prediction_id: predId, p_up: e.output.p_up });
    return `operó ${sideLabel(side)}: ${Number(pos.shares).toFixed(2)} part. a ${Number(pos.avg_price).toFixed(3)} · coste ${Number(pos.cost).toFixed(2)} USDC`;
  }

  /** Modo «último minuto»: en cada paso del tramo final reevalúa y compra UNA vez si se cumplen todas las condiciones. */
  private async maybeLateTrade(asset: UpDownAsset, interval: UpDownInterval, cfg: AutoConfig, evaluate: Evaluate): Promise<boolean> {
    const now = this.ctx.provider.nowSec();
    const start = windowStartFor(now, interval);
    const end = start + UPDOWN_INTERVALS[interval];
    if (now < end - cfg.late_from_seconds || now > end - cfg.late_to_seconds) return false;
    const slug = updownSlug(asset, interval, start);
    const source = this.ctx.provider.source;
    if (this.ctx.db.get("SELECT 1 FROM paper_positions WHERE slug = ? AND source = ? AND origin = 'poly-auto'", [slug, source])) return false;
    const e = await evaluate(slug, start, now);
    const side = e.output.p_up >= 0.5 ? 'up' : 'down';
    const prob = Math.max(e.output.p_up, e.output.p_down);
    const row = this.ctx.db.get<{ id: string; inputs: string }>('SELECT id, inputs FROM updown_predictions WHERE slug = ? AND source = ?', [slug, source]);
    let note: string;
    let traded = false;
    try {
      // La descarga tarda: no comprar si mientras tanto se salió del tramo permitido.
      if (this.ctx.provider.nowSec() > end - cfg.late_to_seconds) throw new Error('los datos llegaron tarde');
      if (prob < cfg.late_min_prob) throw new Error(`${sideLabel(side)} ${pct(prob)} < mínimo ${pct(cfg.late_min_prob)}`);
      note = `${this.openAuto(e, side, cfg, row?.id, new Decimal(cfg.min_edge))} · a ${end - now} s del cierre con ${pct(prob)}`;
      traded = true;
    } catch (err) {
      note = `no operó (última revisión a ${end - now} s): ${(err as Error).message}`;
    }
    // Sólo cambia la nota del piloto; la predicción registrada es inmutable.
    if (row) this.ctx.db.run('UPDATE updown_predictions SET inputs = ? WHERE id = ?', [JSON.stringify({ ...JSON.parse(row.inputs), paper: note }), row.id]);
    return traded;
  }

  private async maybeRecord(asset: UpDownAsset, interval: UpDownInterval, now: number, cfg: AutoConfig, evaluate: Evaluate): Promise<boolean> {
    const len = UPDOWN_INTERVALS[interval];
    const start = windowStartFor(now, interval);
    const end = start + len;
    const decisionAt = end - decisionSeconds(cfg, interval);
    // Se decide en [decisión, cierre − 5 s). Si la app se abrió tarde se registra igual, con su hora real.
    if (now < decisionAt || now >= end - 5) return false;
    const slug = updownSlug(asset, interval, start);
    const source = this.ctx.provider.source;
    if (this.ctx.db.get('SELECT 1 FROM updown_predictions WHERE slug = ? AND source = ?', [slug, source])) return false;

    const e = await evaluate(slug, start, now);
    const { w, bookUp, bookDown, up, down, klines, p } = e;

    // Si se recomienda operar: simular la compra recorriendo el libro real del lado elegido.
    let entry: string | null = null;
    let shares: string | null = null;
    let cost: string | null = null;
    const action = e.recommendation.action;
    if (action !== 'none') {
      const book = action === 'up' ? bookUp : bookDown;
      if (book?.asks.length) {
        const fill = walkAsks(book.asks, new Decimal(cfg.stake), new Decimal(p.fee_rate));
        if (fill.shares.gt(0)) {
          const fee = round5(fill.fee_raw);
          entry = fill.avg_price.toDecimalPlaces(6).toFixed();
          shares = fill.shares.toDecimalPlaces(6).toFixed();
          cost = fill.stake_filled.plus(fee).toDecimalPlaces(6).toFixed();
        }
      }
    }
    const o = e.output;
    const predId = this.ctx.newId();
    // Operación automática con dinero ficticio (independiente del marcador, que usa importe fijo).
    let autoNote = '';
    // Decisión del piloto automático según el modo elegido.
    let autoSide: 'up' | 'down' | 'none' = 'none';
    if (cfg.auto_trade) {
      if (cfg.trade_mode === 'late') {
        autoNote = `vigilando de ${cfg.late_from_seconds} a ${cfg.late_to_seconds} s del cierre`;
      } else if (cfg.trade_mode === 'direction') {
        const side = o.p_up >= 0.5 ? 'up' : 'down';
        const ask = Number(side === 'up' ? up.ask : down.ask);
        if (o.confidence < cfg.min_confidence) autoNote = `no operó: confianza ${(o.confidence * 100).toFixed(0)} % < mínimo ${(cfg.min_confidence * 100).toFixed(0)} %`;
        else if (!(ask > 0)) autoNote = 'no operó: sin precio de venta (ask)';
        else if (ask > cfg.max_entry_price) autoNote = `no operó: ${side === 'up' ? 'Up' : 'Down'} cuesta ${ask.toFixed(2)} > máximo ${cfg.max_entry_price.toFixed(2)}`;
        else autoSide = side;
      } else {
        autoSide = action;
        if (action === 'none') autoNote = `no operó: ${e.recommendation.reason}`;
      }
    } else {
      autoNote = 'piloto automático apagado';
    }
    if (autoSide !== 'none') {
      try {
        autoNote = this.openAuto(e, autoSide, cfg, predId);
      } catch (err) {
        autoNote = `no operó: ${(err as Error).message}`;
      }
    }
    this.ctx.db.run(
      `INSERT INTO updown_predictions(id, slug, source, asset, interval, market_id, window_start_utc, window_end_utc, decided_at_utc, seconds_before_close, model_version,
        price_to_beat, ptb_source, price_used, price_time_utc, sigma, p_up, market_p_up, up_ask, down_ask, fee_rate, fee_status, action, ev_per_share, min_edge,
        stake, entry_price, shares, cost, status, inputs)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pendiente',?)`,
      [
        predId, slug, source, asset, interval, w.market_id, w.start_utc, w.end_utc, new Date(now * 1000).toISOString(), end - now, o.model_version,
        (p.ptb_source === 'binance-proxy' ? klines.find((k) => k.t === start)?.open : w.price_to_beat) ?? 0, p.ptb_source ?? 'ausente', p.price_used!, new Date(p.price_time_sec! * 1000).toISOString(), p.sigma!,
        o.p_up, p.market_p_up ?? null, up.ask ?? null, down.ask ?? null, String(p.fee_rate), p.fee_status, action, e.recommendation.best_ev, cfg.min_edge,
        cfg.stake, entry, shares, cost,
        JSON.stringify({ z: o.z, move_bps: o.move_bps, effective_seconds: o.effective_seconds, expected_move_bps: o.expected_move_bps, vol_returns: p.vol_returns, reason: e.recommendation.reason, up_bid: up.bid, down_bid: down.bid, paper: autoNote }),
      ],
    );
    return true;
  }

  private async resolvePending(now: number, errors: string[]): Promise<number> {
    const pend = this.ctx.db.all<{ id: string; slug: string; window_end_utc: string; action: string; shares: string | null; cost: string | null }>(
      "SELECT id, slug, window_end_utc, action, shares, cost FROM updown_predictions WHERE status = 'pendiente' AND source = ? ORDER BY window_end_utc LIMIT 20",
      [this.ctx.provider.source],
    );
    let n = 0;
    for (const p of pend) {
      const end = Date.parse(p.window_end_utc) / 1000;
      if (now < end + 30) continue;
      try {
        const ev = await this.ctx.provider.getEventBySlug(p.slug);
        const w = ev ? normalizeUpDownEvent(ev as Raw, p.slug, now) : null;
        if (w?.winner) {
          let pnl: string | null = null;
          if (p.action !== 'none' && p.shares && p.cost) {
            const won = (p.action === 'up' && w.winner === 'Up') || (p.action === 'down' && w.winner === 'Down');
            pnl = (won ? new Decimal(p.shares).minus(p.cost) : new Decimal(p.cost).neg()).toDecimalPlaces(6).toFixed();
          }
          this.ctx.db.run("UPDATE updown_predictions SET status = 'resuelta', winner = ?, pnl = ?, resolved_at_utc = ? WHERE id = ?", [w.winner, pnl, nowIso(this.ctx), p.id]);
          n++;
        } else if (now > end + 3 * 3600) {
          this.ctx.db.run("UPDATE updown_predictions SET status = 'sin_resolucion', resolved_at_utc = ? WHERE id = ?", [nowIso(this.ctx), p.id]);
        }
      } catch (e) {
        errors.push(`resolver ${p.slug}: ${(e as Error).message}`);
      }
    }
    return n;
  }

  /** Registro del piloto automático: cada decisión con su resultado en la cuenta ficticia. */
  activity(limit = 30) {
    const rows = this.ctx.db.all<Record<string, unknown>>(
      `SELECT p.id, p.asset, p.interval, p.window_start_utc, p.window_end_utc, p.decided_at_utc, p.p_up, p.action, p.status, p.winner, p.inputs,
              pp.side AS paper_side, pp.cost AS paper_cost, pp.status AS paper_status, pp.pnl AS paper_pnl
         FROM updown_predictions p LEFT JOIN paper_positions pp ON pp.prediction_id = p.id
        WHERE p.source = ? ORDER BY p.decided_at_utc DESC LIMIT ?`, [this.ctx.provider.source, limit]);
    return rows.map((r) => {
      let note = '';
      try { note = String((JSON.parse(String(r.inputs)) as { paper?: string }).paper ?? ''); } catch { /* sin nota */ }
      const { inputs: _i, ...rest } = r;
      return { ...rest, note };
    });
  }

  /** Próximas decisiones del piloto (por par activado). */
  schedule() {
    const cfg = this.config();
    const now = this.ctx.provider.nowSec();
    return cfg.pairs.map((pair) => {
      const [asset, interval] = pair.split(':') as [UpDownAsset, UpDownInterval];
      const len = UPDOWN_INTERVALS[interval] ?? 900;
      const start = windowStartFor(now, interval);
      let at = start + len - decisionSeconds(cfg, interval);
      if (now >= at) at += len;
      return { pair, asset, interval, next_decision_sec: at, now_sec: now };
    });
  }

  list(limit = 60): PredictionRow[] {
    return this.ctx.db.all<PredictionRow>('SELECT * FROM updown_predictions WHERE source = ? ORDER BY window_end_utc DESC LIMIT ?', [this.ctx.provider.source, limit]);
  }

  /** Marcador del forward test (sólo la fuente activa y el modelo actual; nunca mezcla simulado con real ni versiones del modelo). */
  stats(pair?: string) {
    const params: (string | number)[] = [this.ctx.provider.source, UPDOWN_MODEL_VERSION];
    let where = "source = ? AND model_version = ? AND status = 'resuelta'";
    if (pair) {
      const [a, i] = pair.split(':');
      where += ' AND asset = ? AND interval = ?';
      params.push(a!, i!);
    }
    const rows = this.ctx.db.all<PredictionRow>(`SELECT * FROM updown_predictions WHERE ${where} ORDER BY window_end_utc`, params);
    const pending = Number(this.ctx.db.get<{ n: number }>("SELECT COUNT(*) n FROM updown_predictions WHERE source = ? AND status = 'pendiente'", [this.ctx.provider.source])?.n ?? 0);
    const outcome = (r: PredictionRow) => (r.winner === 'Up' ? 1 : 0);
    const n = rows.length;
    const brier = (f: (r: PredictionRow) => number | null) => {
      const xs = rows.map((r) => [f(r), outcome(r)] as const).filter(([p]) => p !== null) as [number, number][];
      return xs.length ? { value: xs.reduce((a, [p, o]) => a + (p - o) ** 2, 0) / xs.length, n: xs.length } : { value: null, n: 0 };
    };
    const traded = rows.filter((r) => r.action !== 'none' && r.pnl !== null);
    const pnl = traded.reduce((a, r) => a.plus(r.pnl!), new Decimal(0));
    const cost = traded.reduce((a, r) => a.plus(r.cost ?? 0), new Decimal(0));
    let cum = new Decimal(0);
    let peak = new Decimal(0);
    let mdd = new Decimal(0);
    const equity = traded.map((r) => {
      cum = cum.plus(r.pnl!);
      if (cum.gt(peak)) peak = cum;
      if (peak.minus(cum).gt(mdd)) mdd = peak.minus(cum);
      return { t: r.window_end_utc, cum: Number(cum.toFixed(2)) };
    });
    const bm = brier((r) => r.p_up);
    const bk = brier((r) => r.market_p_up);
    return {
      source: this.ctx.provider.source,
      pending,
      n,
      period: { from: rows[0]?.window_start_utc ?? null, to: rows[n - 1]?.window_end_utc ?? null },
      direction_accuracy: n ? rows.filter((r) => (r.p_up >= 0.5 ? 'Up' : 'Down') === r.winner).length / n : null,
      market_direction_accuracy: (() => {
        const xs = rows.filter((r) => r.market_p_up !== null);
        return xs.length ? xs.filter((r) => (r.market_p_up! >= 0.5 ? 'Up' : 'Down') === r.winner).length / xs.length : null;
      })(),
      brier_model: bm.value,
      brier_market: bk.value,
      brier_market_n: bk.n,
      calibration: calibration(rows.map((r) => ({ forecast: r.p_up, market: r.market_p_up, outcome: outcome(r) })), 5),
      trades: {
        n: traded.length,
        wins: traded.filter((r) => Number(r.pnl) > 0).length,
        pnl: pnl.toDecimalPlaces(2).toFixed(),
        cost: cost.toDecimalPlaces(2).toFixed(),
        roi: cost.gt(0) ? Number(pnl.div(cost).toFixed(6)) : null,
        max_drawdown: mdd.toDecimalPlaces(2).toFixed(),
        no_trade: rows.filter((r) => r.action === 'none').length,
      },
      equity,
      warning: n < 100 ? `Muestra pequeña (N=${n}): todavía no se puede concluir si el modelo supera al mercado.` : undefined,
    };
  }
}
