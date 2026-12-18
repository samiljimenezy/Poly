/**
 * Modo de medición: registra, con REGLAS CONGELADAS, lo que se podía comprar de verdad en instantes fijos antes del cierre.
 * No compra nada (ni con dinero ficticio). Cada medición («corrida») guarda su configuración y la versión del modelo;
 * cambiar cualquier cosa exige empezar otra, para no mezclar reglas distintas en los mismos resultados.
 */
import { freshOf } from '../connectors/shared';
import Decimal from 'decimal.js';
import { agitation, summarize, type MeasureRow, type MeasureSummary } from '../analytics/measure';
import { round5, walkAsks } from '../analytics/engine';
import { UPDOWN_MODEL_VERSION, type ModelOutput } from '../analytics/updownModel';
import { normalizeBook } from '../connectors/normalize';
import { normalizeUpDownEvent, UPDOWN_INTERVALS, windowStartFor, updownSlug, type Kline, type UpDownAsset, type UpDownInterval, type UpDownWindow } from '../connectors/updown';
import type { OrderBook } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';

type Raw = Record<string, unknown>;

/** Instantes medidos (s antes del cierre). */
export const CHECKPOINTS = [120, 60, 45, 30, 20] as const;
/** Una revisión vale para su instante si llega como mucho estos segundos tarde. */
const LATE_TOLERANCE = 10;
/** Ventanas distintas antes de dar un veredicto (~7 días de ventanas de 5 min). */
export const TARGET_WINDOWS = 2000;
/** Mínimos de la regla para concluir: con casi todo aciertos, pocas pérdidas no dejan estimar el riesgo. */
const MIN_TRADES = 100;
const MIN_LOSSES = 10;
const PRIMARY = 60;

export interface MeasureConfig {
  pairs: string[];
  checkpoints: number[];
  stake: string;
  delay_ms: number;
  min_prob: number;
  min_edge: number;
  /** Instante del veredicto, elegido antes de empezar. Los demás son exploratorios: escoger el mejor a posteriori premia al azar. */
  primary: number;
}

export interface MeasureRun {
  id: string;
  source: string;
  started_at_utc: string;
  ended_at_utc: string | null;
  end_reason: string | null;
  model_version: string;
  config: MeasureConfig;
}

export interface MeasureReport {
  run: MeasureRun;
  checkpoint: number;
  summary: MeasureSummary;
  /** Revisiones guardadas / esperadas en ese instante desde el inicio. */
  captured: number;
  expected: number;
  pending: number;
  avg_latency_ms: number | null;
  target_windows: number;
  verdict: { conclusive: boolean; text: string };
}

/** Lo que aporta una evaluación del piloto (compartida para no descargar dos veces). */
export interface Evaluation {
  now: number;
  latency_ms: number;
  w: UpDownWindow;
  bookUp?: OrderBook;
  bookDown?: OrderBook;
  klines: Kline[];
  output: ModelOutput;
  p: { fee_rate: number; sigma?: number; basis_bps?: number };
  tokens: { up: string; down: string };
}

/** Coste por participación (precio medio + comisión) de comprar TODO el importe; null si el libro no alcanza. */
export function unitCost(book: OrderBook | undefined, stake: string, feeRate: number): string | null {
  if (!book?.asks.length) return null;
  const fill = walkAsks(book.asks, new Decimal(stake), new Decimal(feeRate));
  if (!fill.filled_fully || fill.shares.lte(0)) return null;
  return fill.stake_filled.plus(round5(fill.fee_raw)).div(fill.shares).toDecimalPlaces(6).toFixed();
}

/** Probabilidad de Up según el libro: punto medio o, si un lado se quedó sin ofertas, el mejor precio del otro. */
export function bookProbUp(book: OrderBook | undefined): number | null {
  const bid = book?.bids[0]?.price;
  const ask = book?.asks[0]?.price;
  if (bid && ask) return (Number(bid) + Number(ask)) / 2;
  return bid ? Number(bid) : ask ? Number(ask) : null;
}

export class MeasureService {
  /** Sustituible en pruebas. */
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));
  private delayed = new Set<Promise<void>>();
  private lastResolve = 0;

  constructor(private ctx: ServiceContext) {}

  private parse(r: Record<string, unknown>): MeasureRun {
    const { config, ...rest } = r;
    return { ...(rest as unknown as Omit<MeasureRun, 'config'>), config: JSON.parse(String(config)) as MeasureConfig };
  }

  runs(): MeasureRun[] {
    return this.ctx.db.all<Record<string, unknown>>('SELECT * FROM measure_runs WHERE source = ? ORDER BY started_at_utc DESC, rowid DESC', [this.ctx.provider.source]).map((r) => this.parse(r));
  }

  active(): MeasureRun | null {
    const r = this.ctx.db.get<Record<string, unknown>>('SELECT * FROM measure_runs WHERE source = ? AND ended_at_utc IS NULL', [this.ctx.provider.source]);
    if (!r) return null;
    const run = this.parse(r);
    if (run.model_version === UPDOWN_MODEL_VERSION) return run;
    this.end(run.id, `el modelo cambió a ${UPDOWN_MODEL_VERSION}`);
    return null;
  }

  start(a: { pairs: string[]; min_prob: number; min_edge: number; stake: string }): MeasureRun {
    if (this.active()) throw new Error('Ya hay una medición en marcha: detenla antes de empezar otra.');
    if (!a.pairs.length) throw new Error('Elige al menos un par.');
    const config: MeasureConfig = { pairs: [...new Set(a.pairs)], checkpoints: [...CHECKPOINTS], stake: a.stake, delay_ms: 1500, min_prob: a.min_prob, min_edge: a.min_edge, primary: PRIMARY };
    this.ctx.db.run('INSERT INTO measure_runs(id, source, started_at_utc, model_version, config) VALUES (?,?,?,?,?)', [this.ctx.newId(), this.ctx.provider.source, nowIso(this.ctx), UPDOWN_MODEL_VERSION, JSON.stringify(config)]);
    return this.active()!;
  }

  stop(): void {
    const r = this.active();
    if (r) this.end(r.id, 'detenida por el usuario');
  }

  private end(id: string, reason: string) {
    this.ctx.db.run('UPDATE measure_runs SET ended_at_utc = ?, end_reason = ? WHERE id = ?', [nowIso(this.ctx), reason, id]);
  }

  /** Instante que toca medir ahora para el par, si aún no está guardado. */
  due(run: MeasureRun, asset: UpDownAsset, interval: UpDownInterval, now: number): { slug: string; start: number; checkpoint: number } | null {
    if (!run.config.pairs.includes(`${asset}:${interval}`)) return null;
    const start = windowStartFor(now, interval);
    const left = start + UPDOWN_INTERVALS[interval] - now;
    // El más cercano al cierre que ya se haya alcanzado, para que dos instantes no compartan la misma revisión.
    const checkpoint = run.config.checkpoints.filter((c) => left <= c && left > c - LATE_TOLERANCE).sort((a, b) => a - b)[0];
    if (checkpoint === undefined) return null;
    const slug = updownSlug(asset, interval, start);
    return this.ctx.db.get('SELECT 1 FROM measure_checks WHERE run_id = ? AND slug = ? AND checkpoint = ?', [run.id, slug, checkpoint]) ? null : { slug, start, checkpoint };
  }

  /** Guarda la revisión y, tras la demora, vuelve a mirar el libro sin bloquear al piloto. */
  record(run: MeasureRun, checkpoint: number, e: Evaluation): boolean {
    const left = e.w.end_sec - this.ctx.provider.nowSec();
    if (left <= 5) return false;
    const closes = e.klines.filter((k) => k.t + 60 <= e.now).map((k) => k.close);
    const top = (b: OrderBook | undefined, s: 'bids' | 'asks') => [b?.[s][0]?.price ?? null, b?.[s][0]?.size ?? null];
    const id = this.ctx.newId();
    const { stake, delay_ms } = run.config;
    const fee = e.p.fee_rate;
    this.ctx.db.run(
      `INSERT INTO measure_checks(id, run_id, slug, asset, interval, window_end_utc, checkpoint, seconds_left, checked_at_utc, latency_ms,
        p_up, market_p_up, expected_move_bps, move_bps, basis_bps, agitation, fee_rate,
        up_bid, up_bid_size, up_ask, up_ask_size, down_bid, down_bid_size, down_ask, down_ask_size, up_cost, down_cost, delayed_status, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pendiente','pendiente')`,
      [id, run.id, e.w.slug, e.w.asset, e.w.interval, e.w.end_utc, checkpoint, left, nowIso(this.ctx), e.latency_ms,
        e.output.p_up, bookProbUp(e.bookUp), e.output.expected_move_bps, e.output.move_bps, e.p.basis_bps ?? null, agitation(closes), String(fee),
        ...top(e.bookUp, 'bids'), ...top(e.bookUp, 'asks'), ...top(e.bookDown, 'bids'), ...top(e.bookDown, 'asks'),
        unitCost(e.bookUp, stake, fee), unitCost(e.bookDown, stake, fee)],
    );
    const provider = freshOf(this.ctx.provider); // la lectura tras la demora debe ser nueva, no reutilizada
    const job = (async () => {
      try {
        await this.sleep(delay_ms);
        const at = nowIso(this.ctx);
        const raw = (await provider.getBooks([e.tokens.up, e.tokens.down])) as Raw[];
        if (provider.nowSec() >= e.w.end_sec) throw new Error('la ventana ya cerró');
        const books = raw.map((b) => normalizeBook(b, String(b.asset_id ?? ''), at, 'clob'));
        const up = books.find((b) => b.token_id === e.tokens.up);
        const down = books.find((b) => b.token_id === e.tokens.down);
        if (!up || !down) throw new Error('libro incompleto');
        this.ctx.db.run("UPDATE measure_checks SET delayed_status = 'ok', up_cost_delayed = ?, down_cost_delayed = ? WHERE id = ?", [unitCost(up, stake, fee), unitCost(down, stake, fee), id]);
      } catch (err) {
        this.ctx.log('warn', `medición: libro tras la demora no disponible en ${e.w.slug}: ${(err as Error).message}`);
        this.ctx.db.run("UPDATE measure_checks SET delayed_status = 'fallo' WHERE id = ?", [id]);
      }
    })().catch(() => { /* base cerrada al salir: la revisión queda sin segunda lectura */ });
    this.delayed.add(job);
    void job.finally(() => this.delayed.delete(job));
    return true;
  }

  /** Espera las segundas lecturas pendientes (pruebas y cierre). */
  async flush() {
    await Promise.all([...this.delayed]);
  }

  /** Anota el resultado de las ventanas cerradas. */
  async resolve(errors: string[]): Promise<number> {
    const now = this.ctx.provider.nowSec();
    // Cada 15 s como mucho: no debe quitar turno a las revisiones.
    if (Math.abs(now - this.lastResolve) < 15) return 0;
    this.lastResolve = now;
    const pend = this.ctx.db.all<{ slug: string; window_end_utc: string }>(
      `SELECT DISTINCT c.slug, c.window_end_utc FROM measure_checks c JOIN measure_runs r ON r.id = c.run_id
        WHERE c.status = 'pendiente' AND r.source = ? AND c.window_end_utc <= ? ORDER BY c.window_end_utc LIMIT 8`,
      [this.ctx.provider.source, new Date((now - 30) * 1000).toISOString()]);
    let n = 0;
    await Promise.all(pend.map(async (p) => {
      try {
        const ev = await this.ctx.provider.getEventBySlug(p.slug);
        const winner = ev ? normalizeUpDownEvent(ev as Raw, p.slug, now)?.winner : undefined;
        if (winner) {
          this.ctx.db.run("UPDATE measure_checks SET status = 'resuelta', winner = ? WHERE slug = ? AND status = 'pendiente'", [winner, p.slug]);
          n++;
        } else if (now > Date.parse(p.window_end_utc) / 1000 + 3 * 3600) {
          this.ctx.db.run("UPDATE measure_checks SET status = 'sin_resolucion' WHERE slug = ? AND status = 'pendiente'", [p.slug]);
        }
      } catch (e) {
        errors.push(`medición ${p.slug}: ${(e as Error).message}`);
      }
    }));
    return n;
  }

  report(checkpoint: number, runId?: string): MeasureReport | null {
    const all = this.runs();
    const run = runId ? all.find((r) => r.id === runId) : all[0];
    if (!run) return null;
    const raw = this.ctx.db.all<Record<string, string | number | null>>('SELECT * FROM measure_checks WHERE run_id = ? AND checkpoint = ? ORDER BY window_end_utc, slug', [run.id, checkpoint]);
    const n = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
    const rows: MeasureRow[] = raw.filter((r) => r.status === 'resuelta').map((r) => ({
      window_end_utc: String(r.window_end_utc), asset: String(r.asset), interval: String(r.interval), p_up: Number(r.p_up), market_p_up: n(r.market_p_up),
      up_cost: n(r.up_cost), down_cost: n(r.down_cost), up_cost_delayed: n(r.up_cost_delayed), down_cost_delayed: n(r.down_cost_delayed),
      delayed_ok: r.delayed_status === 'ok', agitation: n(r.agitation), winner: r.winner as 'Up' | 'Down',
    }));
    const summary = summarize(rows, run.config);
    // Incluye el instante recién pasado al empezar, que aún se puede medir dentro de la tolerancia.
    const from = Date.parse(run.started_at_utc) / 1000 - LATE_TOLERANCE;
    const to = run.ended_at_utc ? Date.parse(run.ended_at_utc) / 1000 : this.ctx.provider.nowSec();
    const expected = run.config.pairs.reduce((a, p) => {
      const len = UPDOWN_INTERVALS[p.split(':')[1] as UpDownInterval];
      return a + Math.max(0, Math.floor((to + checkpoint) / len) - Math.floor((from + checkpoint) / len));
    }, 0);
    const rule = summary.rules[0]!.outcome;
    const losses = Math.round(rule.n * (1 - (rule.hit_rate ?? 1)));
    const primary = checkpoint === run.config.primary;
    const enough = summary.windows >= TARGET_WINDOWS;
    const conclusive = primary && enough && rule.roi_ci !== null && rule.n >= MIN_TRADES && losses >= MIN_LOSSES;
    const text = !primary
      ? `Sólo orientativo: el veredicto se da a ${run.config.primary} s, elegido antes de empezar. Quedarse con el mejor instante a posteriori haría pasar el azar por ventaja.`
      : enough && !conclusive
      ? `No se puede concluir: la regla sólo compró ${rule.n} veces y perdió ${losses}. Hacen falta al menos ${MIN_TRADES} compras y ${MIN_LOSSES} pérdidas para estimar el riesgo.`
      : !conclusive
      ? `Todavía no se puede concluir nada: ${summary.windows} de ${TARGET_WINDOWS} ventanas distintas.`
      : rule.roi! - rule.roi_ci! > 0 ? 'La regla ganó más de lo que explica el azar en esta medición. Antes de confiar, hay que repetirlo en un período nuevo con las mismas reglas.'
      : rule.roi! + rule.roi_ci! < 0 ? 'La regla pierde dinero con estos datos.'
      : 'No hay ventaja demostrada: el resultado es compatible con el azar.';
    const lat = raw.map((r) => Number(r.latency_ms));
    return {
      run, checkpoint, summary, captured: raw.length, expected, pending: raw.filter((r) => r.status === 'pendiente').length,
      avg_latency_ms: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null, target_windows: TARGET_WINDOWS, verdict: { conclusive, text },
    };
  }
}
