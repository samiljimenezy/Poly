/**
 * Laboratorio (0.11.0): ¿algún modelo predice las ventanas Up/Down de 5 min mejor que el modelo actual?
 *
 * 1. Descarga historia pública de Binance (velas de 1 s del contado; opcional 1 min de futuros), día por día,
 *    verifica cada archivo y guarda SOLO las filas de aprendizaje (no las velas crudas). Reanudable.
 * 2. Prueba «hacia delante» (walk-forward): entrena con días anteriores y evalúa con días posteriores que el modelo
 *    no vio. Nunca al revés. Cada señal usa sólo datos anteriores a su instante (features.ts).
 * 3. Compara: modelo base (paseo aleatorio, el de POLY hasta 0.10.0), modelo que aprende (regresión logística),
 *    azar e «impulso». Simula compras con comisión a precios SUPUESTOS (no hay libro histórico de Polymarket):
 *    al abrir la ventana, 50 ¢; después, el precio justo del modelo base. Todo marcado como aproximado.
 *
 * Diferencia de fuente: Polymarket resuelve con Chainlink; aquí el resultado se reconstruye con Binance.
 * Coinciden casi siempre; las ventanas que cierran a menos de 1 pb se cuentan aparte («al filo»).
 */
import { ALL_FEATURES, CHECKPOINTS, computeFeatures, FEATURE_LABEL, joinSeries, priceAt, windowOutcome, WINDOW_SECONDS, type FeatureName, type Series } from '../analytics/features';
import { brierGain, fitIsotonic, fitLogistic, predictLogistic, score, simulateTrades, type LogisticModel } from '../analytics/lab';
import { dayOf, dayStartSec, type HistAsset, type HistorySource, type KlineDay } from '../connectors/binanceHistory';
import type { LabCheckpointResult, LabConfig, LabJob, LabRunSummary, LabStatus, LabAsset, LiveSignalRow } from '../shared/contracts';
import { ValidationError } from '../analytics/engine';
import type { LabDayRows, LabStore, PmWindow } from '../storage/labStore';
import { normalizeUpDownEvent, updownSlug } from '../connectors/updown';
import { normalizePriceHistory } from '../connectors/normalize';
import { logit } from '../analytics/features';
import { nowIso, type ServiceContext } from './context';
import { CRYPTO_FEE_RATE_DOCS } from './updown';

export const LAB_ASSETS: LabAsset[] = ['btc', 'eth', 'sol'];
export const LAB_MIN_DAYS = 14;
export const LAB_MAX_DAYS = 365;
export const LAB_DEFAULT: LabConfig = { assets: ['btc'], days: 90, futures: true, pm_days: 7 };
export const LAB_MAX_PM_DAYS = 30;
/** Aproximado: un día de velas de 1 s comprimido ronda 2–3 MB por moneda; 1 min de futuros, ~0,1 MB. */
export const LAB_ESTIMATE_MB = { spot: 2.5, futures: 0.1 };
export const LAB_MODEL_KIND = 'lab-logistic';
export const LAB_MIN_EDGE = 0.03;
/** Ventanas que cierran a menos de esto (pb) se marcan «al filo»: Binance y Chainlink pueden discrepar. */
export const EDGE_CASE_BPS = 1;

const yieldNow = () => new Promise<void>((r) => setImmediate(r));
const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 1e5) / 1e5 : null);

export interface StoredLabModel {
  version: 1;
  features_all: string[];
  /** Un modelo por momento (segundos antes del cierre). */
  checkpoints: Record<string, LogisticModel>;
  /** 0.18.0: combinación con el precio de Polymarket por momento: σ(a + b·logit(POLY) + c·logit(mercado)). */
  stack?: Record<string, number[]>;
  /** Calibración isotónica por momento, ajustada con las predicciones FUERA de muestra de la prueba hacia delante. */
  calibration?: Record<string, { x: number[]; y: number[] }>;
  /** Filas en vivo (resultado oficial) usadas además de la historia. */
  live_rows?: number;
  trained_from: string;
  trained_to: string;
  assets: LabAsset[];
}

function idleJob(): LabJob {
  return { state: 'inactivo', done: 0, total: 0, current: null, bytes_downloaded: 0, skipped: [], message: '', started_at_utc: null, finished_at_utc: null, config: null };
}

export class LabService {
  private job: LabJob = idleJob();
  private cancelFlag = false;
  private running: Promise<void> | null = null;

  constructor(
    private ctx: ServiceContext,
    private store: LabStore,
    private source: () => HistorySource,
    private onProgress: (done: number, total: number) => void = () => {},
    /** Filas grabadas en vivo con resultado (0.13.0): se aprenden junto con la historia. */
    private liveRows: () => LiveSignalRow[] = () => [],
  ) {}

  /** Agrupa las filas en vivo (con resultado) como días del Laboratorio. */
  private liveAsDays(assets: LabAsset[]): LabDayRows[] {
    const by = new Map<string, LabDayRows>();
    for (const r of this.liveRows()) {
      if (r.y === null || !assets.includes(r.asset)) continue;
      const day = new Date(r.start * 1000).toISOString().slice(0, 10);
      const k = `${r.asset}|${day}`;
      let d = by.get(k);
      if (!d) by.set(k, (d = { v: 1, asset: r.asset, day, simulated: this.simulated, features: [...ALL_FEATURES], has_peers: true, has_futures: true, start: [], left: [], p: [], y: [], move: [], x: [] }));
      d.start.push(r.start); d.left.push(r.left); d.p.push(r.p_base); d.y.push(r.y); d.move.push(r.move_bps ?? 0); d.x.push(r.x);
      (d as LabDayRows & { m?: (number | null)[] }).m = [...((d as LabDayRows & { m?: (number | null)[] }).m ?? []), r.market_p_up];
    }
    return [...by.values()];
  }

  private get simulated() {
    return this.source().simulated;
  }
  private get dataMode(): 'simulado' | 'real' {
    return this.simulated ? 'simulado' : 'real';
  }

  validate(c: LabConfig): LabConfig {
    const assets = [...new Set(c.assets)].filter((a) => LAB_ASSETS.includes(a));
    if (!assets.length) throw new ValidationError('Elige al menos una moneda.');
    if (!Number.isInteger(c.days) || c.days < LAB_MIN_DAYS || c.days > LAB_MAX_DAYS) throw new ValidationError(`Los días deben estar entre ${LAB_MIN_DAYS} y ${LAB_MAX_DAYS}: con menos no hay tramos suficientes para entrenar y probar.`);
    const pm = c.pm_days ?? LAB_DEFAULT.pm_days!;
    if (!Number.isInteger(pm) || pm < 0 || pm > LAB_MAX_PM_DAYS) throw new ValidationError(`Los días con precios de Polymarket deben estar entre 0 y ${LAB_MAX_PM_DAYS}.`);
    return { assets: LAB_ASSETS.filter((a) => assets.includes(a)), days: c.days, futures: !!c.futures, pm_days: Math.min(pm, c.days) };
  }

  status(): LabStatus {
    const stored = LAB_ASSETS.map((asset) => {
      const days = this.store.days(this.simulated, asset);
      return { asset, days: days.length, first_day: days[0] ?? null, last_day: days[days.length - 1] ?? null, rows: days.length * (WINDOW_SECONDS === 300 ? 288 * CHECKPOINTS.length : 0), with_futures: 0 };
    });
    return { data_mode: this.dataMode, job: { ...this.job, skipped: this.job.skipped.slice(-50) }, stored, store_bytes: this.store.bytes(), estimate_mb_per_day: LAB_ESTIMATE_MB, last_run: this.runs(1)[0] ?? null };
  }

  /** Empieza (o reanuda) la descarga y el análisis en segundo plano. */
  start(cfg: LabConfig): LabStatus {
    if (this.running) throw new ValidationError('El Laboratorio ya está trabajando. Espera o cancela.');
    const c = this.validate(cfg);
    this.cancelFlag = false;
    this.job = { ...idleJob(), state: 'descargando', config: c, started_at_utc: nowIso(this.ctx), message: 'Preparando…' };
    this.running = this.runJob(c)
      .catch((e) => {
        this.job.state = 'error';
        this.job.message = (e as Error).message;
        this.ctx.log('warn', `laboratorio: ${(e as Error).message}`);
      })
      .finally(() => {
        this.job.finished_at_utc = nowIso(this.ctx);
        this.running = null;
      });
    return this.status();
  }

  cancel() {
    if (this.running) this.cancelFlag = true;
    return this.status();
  }

  /** Espera a que termine el trabajo en curso (pruebas). */
  async idle() {
    while (this.running) await this.running;
  }

  /** Días completos (UTC) pedidos: de `days` atrás hasta ayer. */
  requestedDays(days: number): string[] {
    const today = dayStartSec(dayOf(this.ctx.provider.nowSec()));
    const out: string[] = [];
    for (let i = days; i >= 1; i--) out.push(dayOf(today - i * 86400));
    return out;
  }

  private async runJob(c: LabConfig) {
    const dates = this.requestedDays(c.days);
    this.job.total = dates.length * c.assets.length;
    const src = this.source();
    const prevSpot = new Map<HistAsset, KlineDay>();
    const prevFut = new Map<HistAsset, KlineDay>();
    const load = async (asset: HistAsset, market: 'spot' | 'futures', day: string) => {
      this.job.current = `${asset.toUpperCase()} ${day}${market === 'futures' ? ' (futuros)' : ''}`;
      const d = await src.fetchDay(asset, market, day);
      if (d) this.job.bytes_downloaded += d.bytes;
      return d;
    };
    for (const day of dates) {
      if (this.cancelFlag) { this.job.state = 'cancelado'; this.job.message = 'Cancelado. Lo ya procesado se conserva; al volver a empezar sigue donde quedó.'; return; }
      const prevDay = dayOf(dayStartSec(day) - 86400);
      const todo = c.assets.filter((a) => {
        const r = this.store.read(this.simulated, a, day);
        return !r || (c.futures && !r.has_futures) || (c.assets.length > 1 && !r.has_peers);
      });
      if (!todo.length) {
        this.job.done += c.assets.length;
        this.job.message = `${day}: ya estaba procesado`;
        this.onProgress(this.job.done, this.job.total);
        continue;
      }
      // Todas las monedas del día (para las señales cruzadas) y el día anterior (continuidad de 1 h de volatilidad y del promedio de apertura).
      const spot = new Map<HistAsset, Series>();
      const fut = new Map<HistAsset, Series | null>();
      for (const a of c.assets) {
        if (prevSpot.get(a)?.day !== prevDay) {
          const p = await load(a, 'spot', prevDay).catch(() => null);
          if (p) prevSpot.set(a, p); else prevSpot.delete(a);
        }
        const cur = await load(a, 'spot', day);
        if (!cur) {
          this.job.skipped.push({ asset: a, day, reason: 'Binance aún no publica ese día (o no existe)' });
          prevSpot.delete(a);
          continue;
        }
        if (cur.missing > 86400 * 0.2) {
          this.job.skipped.push({ asset: a, day, reason: `faltan ${Math.round((cur.missing / 864))} % de los segundos` });
          prevSpot.set(a, cur);
          continue;
        }
        const pv = prevSpot.get(a);
        spot.set(a, pv && pv.day === prevDay ? joinSeries([pv, cur]) : cur);
        prevSpot.set(a, cur);
        if (c.futures) {
          if (prevFut.get(a)?.day !== prevDay) {
            const p = await load(a, 'futures', prevDay).catch(() => null);
            if (p) prevFut.set(a, p); else prevFut.delete(a);
          }
          const cf = await load(a, 'futures', day).catch((e) => { this.ctx.log('warn', `laboratorio futuros ${a} ${day}: ${(e as Error).message}`); return null; });
          const pf = prevFut.get(a);
          fut.set(a, cf ? (pf && pf.day === prevDay ? joinSeries([pf, cf]) : cf) : null);
          if (cf) prevFut.set(a, cf);
        }
        await yieldNow();
      }
      for (const a of todo) {
        const s = spot.get(a);
        if (s) {
          const peers = c.assets.filter((b) => b !== a).map((b) => spot.get(b)).filter((x): x is Series => !!x);
          const rows = this.buildDayRows(a, day, { spot: s, peers: peers.length === c.assets.length - 1 && peers.length ? peers : undefined, futures: fut.get(a) ?? null });
          this.store.write(rows);
        }
        this.job.done++;
        this.onProgress(this.job.done, this.job.total);
        await yieldNow();
      }
      this.job.done += c.assets.length - todo.length;
      this.job.message = `${day}: procesado`;
    }
    // Precios reales de Polymarket de los días más recientes (reanudable por día).
    const pmN = c.pm_days ?? 0;
    const pmDates = pmN > 0 ? dates.slice(-pmN) : []; // ojo: slice(-0) devolvería todos
    if (pmDates.length) {
      this.job.total += pmDates.length * c.assets.length;
      for (const a of c.assets) {
        for (const day of pmDates) {
          if (this.cancelFlag) { this.job.state = 'cancelado'; this.job.message = 'Cancelado. Lo ya procesado se conserva.'; return; }
          if (!this.store.readPm(this.simulated, a, day)) {
            this.job.current = `${a.toUpperCase()} ${day} (precios de Polymarket)`;
            const r = await this.fetchPmDay(a, day);
            if (r.ok) this.store.writePm(this.simulated, a, day, r.w);
            else this.job.skipped.push({ asset: a, day, reason: 'Polymarket no devolvió precios de ese día' });
          }
          this.job.done++;
          this.onProgress(this.job.done, this.job.total);
        }
      }
    }
    this.job.current = null;
    this.job.state = 'analizando';
    this.job.message = 'Entrenando y probando modelos…';
    await this.analyze({ assets: c.assets });
    this.job.state = 'listo';
    this.job.message = 'Listo.';
  }

  /**
   * Precios REALES de Polymarket de cada ventana de un día (0.18.0): evento por slug (token de Up, precio a superar
   * oficial, resultado oficial) e historial de precios del token de Up, en velas de 1 min. Precio en un momento t =
   * la última vela que TERMINÓ antes de t (sin mirar el futuro). Las ventanas cotizan antes de abrir: se mira desde 10 min antes.
   */
  async fetchPmDay(asset: LabAsset, day: string): Promise<{ w: Record<string, PmWindow>; ok: number; fail: number }> {
    const t0 = dayStartSec(day);
    const w: Record<string, PmWindow> = {};
    let ok = 0;
    let fail = 0;
    for (let start = t0; start < t0 + 86400; start += WINDOW_SECONDS) {
      if (this.cancelFlag) break;
      const slug = updownSlug(asset, '5m', start);
      try {
        const ev = await this.ctx.provider.getEventBySlug(slug);
        const win = ev ? normalizeUpDownEvent(ev as Record<string, unknown>, slug, this.ctx.provider.nowSec()) : null;
        if (!win?.up_token_id) { fail++; continue; }
        const pts = normalizePriceHistory((await this.ctx.provider.getPriceHistoryRange(win.up_token_id, start - 600, start + WINDOW_SECONDS, 60)) as Record<string, unknown>).points;
        const m: Record<string, number | null> = {};
        for (const left of CHECKPOINTS) {
          const t = start + WINDOW_SECONDS - left;
          const ok2 = pts.filter((p) => p.t + Math.max(60, p.resolution_seconds || 60) <= t);
          const last = ok2[ok2.length - 1];
          m[String(left)] = last && last.price > 0 && last.price < 1 ? last.price : null;
        }
        w[String(start)] = { m, ptb: win.price_to_beat ?? null, y: win.winner ? (win.winner === 'Up' ? 1 : 0) : null };
        ok++;
      } catch {
        fail++;
        if (fail >= 30 && ok === 0) throw new Error('No se pudo consultar a Polymarket (sin conexión o bloqueado).');
      }
      if ((ok + fail) % 24 === 0) await yieldNow();
    }
    return { w, ok, fail };
  }

  /** Filas de aprendizaje de todas las ventanas que EMPIEZAN en ese día. */
  buildDayRows(asset: LabAsset, day: string, inp: { spot: Series; peers?: Series[]; futures?: Series | null }): LabDayRows {
    const t0 = dayStartSec(day);
    const out: LabDayRows = { v: 1, asset, day, simulated: this.simulated, features: [...ALL_FEATURES], has_peers: !!inp.peers?.length, has_futures: !!inp.futures, start: [], left: [], p: [], y: [], move: [], x: [] };
    for (let start = t0; start < t0 + 86400; start += WINDOW_SECONDS) {
      const o = windowOutcome(inp.spot, start);
      if (!o) continue;
      for (const left of CHECKPOINTS) {
        const f = computeFeatures(inp, start, start + WINDOW_SECONDS - left);
        if (!f) continue;
        out.start.push(start);
        out.left.push(left);
        out.p.push(round(f.p_base)!);
        out.y.push(o.up ? 1 : 0);
        out.move.push(Math.round(o.move_bps * 100) / 100);
        out.x.push(f.x.map(round));
      }
    }
    const c10: number[] = [];
    for (let k = 0; k < 8640; k++) { const p = priceAt(inp.spot, t0 + 10 * k); c10.push(p === null ? 0 : Math.round(p * 1e6) / 1e6); }
    out.c10 = c10;
    return out;
  }

  /** Lee los días guardados (para la prueba de modelos preentrenados). */
  storedDays(asset: LabAsset): LabDayRows[] {
    return this.store.days(this.simulated, asset).map((d) => this.store.read(this.simulated, asset, d)).filter((r): r is LabDayRows => !!r);
  }

  /** Prueba hacia delante con lo guardado y deja activo el modelo entrenado con todo. */
  async analyze(opts: { assets?: LabAsset[]; min_edge?: number; include_live?: boolean } = {}): Promise<LabRunSummary> {
    const live = opts.include_live !== false ? this.liveAsDays(opts.assets?.length ? opts.assets : LAB_ASSETS) : [];
    const assets = (opts.assets?.length ? opts.assets : LAB_ASSETS).filter((a) => this.store.days(this.simulated, a).length || live.some((d) => d.asset === a));
    if (!assets.length) throw new ValidationError('No hay historia descargada ni filas en vivo. Pulsa «Descargar y analizar».');
    const minEdge = opts.min_edge ?? LAB_MIN_EDGE;
    const liveKeys = new Set(live.map((d) => `${d.asset}|${d.day}`));
    const allDays = [...new Set([...assets.flatMap((a) => this.store.days(this.simulated, a)), ...live.map((d) => d.day)])].sort();
    if (allDays.length < LAB_MIN_DAYS) throw new ValidationError(`Hay ${allDays.length} días con datos; hacen falta al menos ${LAB_MIN_DAYS}.`);
    const foldDays = Math.max(7, Math.ceil(allDays.length / 5));
    const foldOf = (day: string) => Math.floor(allDays.indexOf(day) / foldDays);
    const nFolds = Math.ceil(allDays.length / foldDays);
    const files: LabDayRows[] = [];
    // Donde hay filas en vivo (resultado oficial de Polymarket) se usan en vez de la historia reconstruida.
    for (const a of assets) for (const d of this.store.days(this.simulated, a)) { if (liveKeys.has(`${a}|${d}`)) continue; const r = this.store.read(this.simulated, a, d); if (r) files.push(r); }
    files.push(...live);
    const liveCount = live.reduce((n, d) => n + d.y.length, 0);
    const calibration: Record<string, { x: number[]; y: number[] }> = {};
    const stack: Record<string, number[]> = {};
    let marketRows = 0;
    let officialN = 0;
    let officialSame = 0;
    const results: LabCheckpointResult[] = [];
    const finalModels: Record<string, LogisticModel> = {};
    let edgeCases = 0;
    let totalWindows = 0;
    for (const left of CHECKPOINTS) {
      // Filas de este momento.
      const X: number[][] = [];
      const Y: number[] = [];
      const P: number[] = [];
      const F: number[] = [];
      const M: number[] = [];
      const MK: number[] = []; // precio real de Up en Polymarket (NaN si no hay)
      const ST: number[] = [];
      for (const f of files) {
        const fold = foldOf(f.day);
        const pmw = this.store.readPm(this.simulated, f.asset, f.day);
        const fm2 = (f as LabDayRows & { m?: (number | null)[] }).m;
        for (let i = 0; i < f.left.length; i++) {
          if (f.left[i] !== left) continue;
          X.push(f.x[i]!.map((v) => (v === null ? NaN : v)));
          const pw = pmw?.[String(f.start[i])];
          // Resultado OFICIAL de Polymarket cuando se conoce; si no, el reconstruido con Binance.
          if (pw?.y !== null && pw?.y !== undefined && left === 300) { officialN++; if (pw.y === f.y[i]) officialSame++; }
          Y.push(pw?.y ?? f.y[i]!);
          const mv = fm2?.[i] ?? pw?.m[String(left)] ?? null;
          MK.push(mv === null || mv === undefined ? NaN : mv);
          ST.push(f.start[i]!);
          P.push(f.p[i]!);
          F.push(fold);
          M.push(f.move[i]!);
        }
      }
      if (left === 300) { totalWindows = Y.length; edgeCases = M.filter((m) => Math.abs(m) < EDGE_CASE_BPS).length; }
      // Señales disponibles en ≥ 90 % de las filas.
      const feats = ALL_FEATURES.map((name, j) => ({ name, j, ok: X.filter((r) => Number.isFinite(r[j]!)).length / Math.max(1, X.length) })).filter((f) => f.ok >= 0.9);
      const cols = feats.map((f) => f.j);
      const complete = X.map((r) => cols.every((j) => Number.isFinite(r[j]!)));
      const sub = (k: number) => cols.map((j) => X[k]![j]!);
      const pm: number[] = [];
      const pb: number[] = [];
      const yy: number[] = [];
      const mom: number[] = [];
      const mm: number[] = [];
      const ts: number[] = [];
      let dropped = 0;
      for (let fold = 1; fold < nFolds; fold++) {
        const tr: number[][] = [];
        const ty: number[] = [];
        for (let k = 0; k < X.length; k++) if (F[k]! < fold && complete[k]) { tr.push(sub(k)); ty.push(Y[k]!); }
        if (tr.length < 200) continue;
        const m = fitLogistic(tr, ty, feats.map((f) => f.name));
        for (let k = 0; k < X.length; k++) {
          if (F[k] !== fold) continue;
          if (!complete[k]) { dropped++; continue; }
          pm.push(predictLogistic(m, sub(k)));
          pb.push(P[k]!);
          yy.push(Y[k]!);
          const r60 = X[k]![ALL_FEATURES.indexOf('z_ret_60')]!;
          mom.push(Number.isFinite(r60) ? (r60 >= 0 ? 1 : 0) : 1);
          mm.push(MK[k]!);
          ts.push(ST[k]!);
        }
        await yieldNow();
      }
      // Modelo final con todo (el que se usará en vivo).
      const allX: number[][] = [];
      const allY: number[] = [];
      for (let k = 0; k < X.length; k++) if (complete[k]) { allX.push(sub(k)); allY.push(Y[k]!); }
      const fm = allX.length >= 200 ? fitLogistic(allX, allY, feats.map((f) => f.name)) : null;
      if (fm) finalModels[String(left)] = fm;
      if (fm && pm.length >= 500) calibration[String(left)] = fitIsotonic(pm, yy);
      await yieldNow();
      const g = brierGain(pb, pm, yy);
      // ── Contra el precio REAL de Polymarket (sólo filas con precio) ──
      const iM = mm.map((v, i) => i).filter((i) => Number.isFinite(mm[i]!) && mm[i]! > 0 && mm[i]! < 1).sort((a, b) => ts[a]! - ts[b]!);
      let market: LabCheckpointResult['market'] = null;
      let vsZ: number | null = null;
      let stackZ: number | null = null;
      let stackHold = 0;
      let simModel: LabCheckpointResult['sim_model'] = { trades: 0, wins: 0, roi: 0, roi_ci: 0, pnl: 0, price_note: 'sin precios reales de Polymarket para estas ventanas' };
      let simStack: LabCheckpointResult['sim_stack'] = null;
      if (iM.length >= 50) {
        const yM = iM.map((i) => yy[i]!);
        const pM = iM.map((i) => pm[i]!);
        const mM = iM.map((i) => mm[i]!);
        marketRows = Math.max(marketRows, iM.length);
        market = score(mM, yM);
        vsZ = brierGain(mM, pM, yM).z;
        const note = 'precio real de Polymarket en ese momento (precio medio, sin recorrer el libro: aproximado)';
        simModel = simulateTrades(pM, mM, yM, CRYPTO_FEE_RATE_DOCS, minEdge, note);
        // «POLY + mercado»: se aprende con el 60 % más antiguo y se prueba en el 40 % más reciente.
        const cut = Math.floor(iM.length * 0.6);
        const Z = iM.map((i) => [logit(pm[i]!), logit(mm[i]!)]);
        if (cut >= 30 && iM.length - cut >= 20) {
          const st = fitLogistic(Z.slice(0, cut), yM.slice(0, cut), ['poly', 'mercado'], 1);
          const pS = Z.slice(cut).map((z) => predictLogistic(st, z));
          stackZ = brierGain(mM.slice(cut), pS, yM.slice(cut)).z;
          stackHold = pS.length;
          simStack = simulateTrades(pS, mM.slice(cut), yM.slice(cut), CRYPTO_FEE_RATE_DOCS, minEdge, note);
        }
        // Pesos finales para el vivo: σ(a + b·logit(POLY) + c·logit(mercado)).
        if (iM.length >= 100) {
          const all = fitLogistic(Z, yM, ['poly', 'mercado'], 1);
          const b1 = all.beta[1]! / all.std[0]!;
          const b2 = all.beta[2]! / all.std[1]!;
          stack[String(left)] = [all.beta[0]! - b1 * all.mean[0]! - b2 * all.mean[1]!, b1, b2];
        }
      }
      results.push({
        seconds_left: left,
        test_rows: yy.length,
        dropped_rows: dropped,
        up_share: yy.length ? yy.reduce((a, b) => a + b, 0) / yy.length : 0,
        base: score(pb, yy),
        model: score(pm, yy),
        momentum_accuracy: yy.length ? mom.filter((v, i) => v === yy[i]).length / yy.length : 0,
        gain: g.gain,
        gain_z: g.z,
        sim_model: simModel,
        market,
        vs_market_z: vsZ,
        stack_vs_market_z: stackZ,
        stack_holdout: stackHold,
        sim_stack: simStack,
        features: feats.map((f) => f.name),
        top_features: fm
          ? fm.features.map((f, j) => ({ feature: f, label: FEATURE_LABEL[f as FeatureName] ?? f, weight: fm.beta[j + 1]! })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 5)
          : [],
      });
    }
    const v = verdictOf(results);
    const notes = [
      'Resultado reconstruido con precios de Binance; Polymarket resuelve con Chainlink (casi siempre coinciden).',
      `${edgeCases} de ${totalWindows} ventanas (${totalWindows ? ((edgeCases / totalWindows) * 100).toFixed(1) : '0'} %) cerraron a menos de ${EDGE_CASE_BPS} pb del precio a superar: ahí la fuente puede cambiar el resultado.`,
      marketRows ? `Comparación contra Polymarket con ${marketRows} ventanas con su precio real (historial público de precios en velas de 1 min; compras al precio medio, sin recorrer el libro: aproximadas).` : 'Sin precios reales de Polymarket: no se simulan ganancias (antes se suponía 50 ¢ al abrir, y eso no es real: las ventanas cotizan antes de abrir).',
      officialN ? `El resultado reconstruido con Binance coincide con el OFICIAL de Polymarket en ${officialSame} de ${officialN} ventanas (${((officialSame / officialN) * 100).toFixed(1)} %); donde se conoce, se usa el oficial.` : 'Resultado reconstruido con Binance (sin resultado oficial para comparar).',
      `Comisión usada: ${CRYPTO_FEE_RATE_DOCS} × precio × (1 − precio) por participación.`,
    ];
    if (liveCount) notes.push(`Incluye ${liveCount} filas grabadas en vivo con el resultado oficial de Polymarket (sustituyen a la historia de esos días).`);
    if (this.simulated) notes.unshift('DATOS SIMULADOS (modo demostración): no dicen nada del mercado real.');
    const id = this.ctx.newId();
    let modelId: string | null = null;
    if (Object.keys(finalModels).length) {
      modelId = this.ctx.newId();
      const params: StoredLabModel = { version: 1, features_all: [...ALL_FEATURES], checkpoints: finalModels, calibration, stack, live_rows: liveCount, trained_from: allDays[0]!, trained_to: allDays[allDays.length - 1]!, assets };
      this.ctx.db.tx(() => {
        this.ctx.db.run('UPDATE models SET active = 0 WHERE kind = ? AND data_mode = ?', [LAB_MODEL_KIND, this.dataMode]);
        this.ctx.db.run('INSERT INTO models(id, kind, data_mode, created_at_utc, trained_from, trained_to, rows, params, metrics, active, source) VALUES (?,?,?,?,?,?,?,?,?,1,?)', [
          modelId!, LAB_MODEL_KIND, this.dataMode, nowIso(this.ctx), params.trained_from, params.trained_to, totalWindows, JSON.stringify(params), JSON.stringify({ verdict: v.verdict }), `lab:${id}`,
        ]);
      });
    }
    const summary: LabRunSummary = {
      id, created_at_utc: nowIso(this.ctx), data_mode: this.dataMode, assets, first_day: allDays[0]!, last_day: allDays[allDays.length - 1]!, days: allDays.length, folds: nFolds,
      min_edge: minEdge, fee_rate: CRYPTO_FEE_RATE_DOCS, verdict: v.verdict, verdict_text: v.text, checkpoints: results, model_id: modelId, notes,
      market_windows: marketRows, official_match: officialN ? { n: officialN, same: officialSame } : null,
    };
    this.ctx.db.run('INSERT INTO lab_runs(id, created_at_utc, data_mode, config, verdict, summary, app_version) VALUES (?,?,?,?,?,?,?)', [
      id, summary.created_at_utc, this.dataMode, JSON.stringify({ assets, min_edge: minEdge }), v.verdict, JSON.stringify(summary), this.ctx.appVersion,
    ]);
    this.ctx.db.saveNow();
    return summary;
  }

  runs(limit = 20): LabRunSummary[] {
    return this.ctx.db.all<{ summary: string }>('SELECT summary FROM lab_runs WHERE data_mode = ? ORDER BY created_at_utc DESC LIMIT ?', [this.dataMode, limit]).map((r) => JSON.parse(r.summary) as LabRunSummary);
  }

  getRun(id: string): LabRunSummary | null {
    const r = this.ctx.db.get<{ summary: string }>('SELECT summary FROM lab_runs WHERE id = ?', [id]);
    return r ? (JSON.parse(r.summary) as LabRunSummary) : null;
  }

  /** Modelo activo entrenado por el Laboratorio (para el pronóstico en vivo). */
  activeModel(): { id: string; params: StoredLabModel; created_at_utc: string } | null {
    const r = this.ctx.db.get<{ id: string; params: string; created_at_utc: string }>('SELECT id, params, created_at_utc FROM models WHERE kind = ? AND data_mode = ? AND active = 1 ORDER BY created_at_utc DESC LIMIT 1', [LAB_MODEL_KIND, this.dataMode]);
    return r ? { id: r.id, params: JSON.parse(r.params) as StoredLabModel, created_at_utc: r.created_at_utc } : null;
  }

  exportCsv(id: string): string {
    const r = this.getRun(id);
    if (!r) throw new ValidationError('Análisis no encontrado.');
    const head = ['segundos_al_cierre', 'filas_prueba', 'aciertos_base', 'aciertos_modelo', 'margen_aciertos', 'brier_base', 'brier_modelo', 'mejora_brier', 'z_mejora', 'aciertos_impulso', 'compras_simuladas', 'ganancia_por_dolar', 'margen_ganancia', 'precio_supuesto'];
    const lines = [head.join(',')];
    for (const c of r.checkpoints) {
      lines.push([c.seconds_left, c.test_rows, c.base.accuracy.toFixed(4), c.model.accuracy.toFixed(4), c.model.accuracy_ci.toFixed(4), c.base.brier.toFixed(5), c.model.brier.toFixed(5), c.gain.toFixed(6), c.gain_z.toFixed(2), c.momentum_accuracy.toFixed(4), c.sim_model.trades, c.sim_model.roi.toFixed(4), c.sim_model.roi_ci.toFixed(4), `"${c.sim_model.price_note}"`].join(','));
    }
    return lines.join('\n');
  }

  clearData() {
    if (this.running) throw new ValidationError('Cancela el trabajo en curso antes de borrar.');
    this.store.clear(this.simulated);
    return this.status();
  }
}

/**
 * Veredicto honesto (0.18.0): la pregunta es si POLY añade algo AL PRECIO DE POLYMARKET, no al modelo base.
 * Verde: «POLY + mercado» acierta mejor que el mercado solo (z ≥ 2) en ≥ 2 momentos, en la parte más reciente que no
 * vio, y alguna compra simulada al precio real gana con margen. Rojo: no mejora al mercado en ningún momento y las
 * compras al precio real pierden. Gris: sin precios reales suficientes o sin conclusión.
 */
export function verdictOf(rs: LabCheckpointResult[]): { verdict: 'verde' | 'rojo' | 'gris'; text: string } {
  const withM = rs.filter((r) => r.market && r.market.n >= 300);
  if (!withM.length) {
    const better = rs.filter((r) => r.gain_z >= 2).length;
    return { verdict: 'gris', text: `Sin precios reales de Polymarket suficientes para compararse con el mercado (descarga con «días con precios de Polymarket» > 0). Contra el modelo base: mejora con claridad en ${better} de ${rs.length} momentos.` };
  }
  const stackBetter = withM.filter((r) => (r.stack_vs_market_z ?? 0) >= 2);
  const stackAny = withM.filter((r) => (r.stack_vs_market_z ?? 0) >= 1);
  const sims = withM.flatMap((r) => [r.sim_stack, r.sim_model]).filter((x): x is NonNullable<typeof x> => !!x && x.trades >= 50);
  const winning = sims.filter((x) => x.roi - x.roi_ci > 0);
  const losing = sims.length > 0 && sims.every((x) => x.roi + x.roi_ci < 0);
  const mAcc = withM.map((r) => `${r.seconds_left} s: POLY ${(r.model.accuracy * 100).toFixed(1)} % / Polymarket ${(r.market!.accuracy * 100).toFixed(1)} %`).join('; ');
  if (stackBetter.length >= 2 && winning.length) {
    return { verdict: 'verde', text: `POLY añade información al precio de Polymarket en ${stackBetter.length} momentos (en la parte más reciente que no vio) y alguna compra al precio real gana con margen. Aciertos — ${mAcc}. Falta confirmarlo en vivo.` };
  }
  if (!stackAny.length && (losing || withM.every((r) => (r.vs_market_z ?? 0) <= -2))) {
    return { verdict: 'rojo', text: `El precio de Polymarket ya sabe lo que ve POLY (o más): combinarlos no mejora al mercado y comprar contra él pierde. Aciertos — ${mAcc}.` };
  }
  return { verdict: 'gris', text: `Sin conclusión contra el mercado: POLY mejora al precio en ${stackBetter.length} de ${withM.length} momentos con precio real. Aciertos — ${mAcc}. Hacen falta más días con precios de Polymarket o más datos en vivo.` };
}
