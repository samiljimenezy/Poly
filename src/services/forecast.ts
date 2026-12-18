/**
 * Pronóstico 5 min (0.13.0, Fase 3).
 *
 * P(SUBE) de POLY en cualquier segundo de la ventana:
 *   1. Señales de la fábrica común (features.ts) con los datos del recolector (nunca posteriores a t).
 *   2. Modelo que aprende (regresión logística del Laboratorio, el del momento medido más cercano).
 *   3. Calibración isotónica con sus propias predicciones fuera de muestra («cuando dijo 70 %, ganó el 62 %»).
 *   4. En eventos del calendario económico se amplía la incertidumbre (logit ÷ 1,5).
 *   5. Mezcla con la probabilidad de Polymarket: p_final = σ(w·logit(POLY) + (1−w)·logit(mercado)).
 *      w sale de los datos en vivo (mín. 200 filas con resultado); hasta entonces, 0,5.
 * Se reentrena una vez al día (historia + filas en vivo, siempre probado hacia delante).
 * Marcador: aciertos y Brier de POLY frente al precio de Polymarket EN EL MISMO SEGUNDO.
 */
import { ALL_FEATURES, CHECKPOINTS, computeFeatures, FEATURE_LABEL, logit, sigmoid, TWAP_SECONDS, WINDOW_SECONDS, type FeatureName, type FeatureRow } from '../analytics/features';
import { effectiveSeconds } from '../analytics/updownModel';
import { applyIsotonic, blend, brierGain, contributions, predictLogistic, score, simulateTrades } from '../analytics/lab';
import { updownSlug } from '../connectors/updown';
import type { SigAsset } from '../connectors/signals';
import type { Forecast, ForecastScore, LiveSignalRow } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';
import type { LabService } from './lab';
import type { LiveService } from './live';
import type { SignalRecorder } from './recorder';
import type { PretrainedService } from './pretrained';
import { CRYPTO_FEE_RATE_DOCS } from './updown';

const BLEND_KEY = 'forecast_blend';
const RETRAIN_KEY = 'forecast_retrain';
export const BLEND_DEFAULT = 0.5;
export const BLEND_MIN_ROWS = 200;
export const SCORE_NEEDED = 1000;
const CALENDAR_WIDEN = 1.5;

/** Inversa de la normal estándar (Acklam). */
export function normalInv(p: number): number {
  const q = Math.min(1 - 1e-9, Math.max(1e-9, p));
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const lo = 0.02425;
  if (q < lo) { const r = Math.sqrt(-2 * Math.log(q)); return (((((c[0]! * r + c[1]!) * r + c[2]!) * r + c[3]!) * r + c[4]!) * r + c[5]!) / ((((d[0]! * r + d[1]!) * r + d[2]!) * r + d[3]!) * r + 1); }
  if (q > 1 - lo) { const r = Math.sqrt(-2 * Math.log(1 - q)); return -(((((c[0]! * r + c[1]!) * r + c[2]!) * r + c[3]!) * r + c[4]!) * r + c[5]!) / ((((d[0]! * r + d[1]!) * r + d[2]!) * r + d[3]!) * r + 1); }
  const r = q - 0.5;
  const t = r * r;
  return ((((((a[0]! * t + a[1]!) * t + a[2]!) * t + a[3]!) * t + a[4]!) * t + a[5]!) * r) / (((((b[0]! * t + b[1]!) * t + b[2]!) * t + b[3]!) * t + b[4]!) * t + 1);
}

export class ForecastService {
  private retraining: Promise<void> | null = null;
  /** Complemento de modelos preentrenados (0.14.0); sólo suma si su veredicto es «entra». */
  pretrained: PretrainedService | null = null;

  constructor(private ctx: ServiceContext, private lab: LabService, private recorder: SignalRecorder, private live?: LiveService) {
    // Cada fila grabada en vivo guarda la opinión calibrada de POLY en ese instante (para el marcador).
    recorder.forecaster = (asset, start, t, r) => this.predict(asset, start, t, r.feature, r.market_p_up, !!r.extra.calendar_event, !!r.extra.news_active, null, null, r.p_pretrained).p_poly;
  }

  private get dataMode(): 'simulado' | 'real' { return this.ctx.provider.source === 'fixture-simulado' ? 'simulado' : 'real'; }

  blend(modelId: string | null): { w: number; source: 'datos' | 'por defecto'; rows: number } {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${BLEND_KEY}_${this.dataMode}`]);
    if (r) {
      try {
        const b = JSON.parse(r.value) as { w: number; rows: number; model_id: string | null };
        if (b.rows >= BLEND_MIN_ROWS && Number.isFinite(b.w)) return { w: b.w, source: 'datos', rows: b.rows };
      } catch { /* ilegible */ }
    }
    void modelId;
    return { w: BLEND_DEFAULT, source: 'por defecto', rows: 0 };
  }

  /** Núcleo del pronóstico con las señales de un instante. */
  predict(asset: SigAsset, start: number, t: number, f: FeatureRow, market: number | null, calendar: boolean, news: boolean, calendarTitle?: string | null, newsReason?: string | null, pPre: number | null = null): Forecast {
    const left = start + WINDOW_SECONDS - t;
    const m = this.lab.activeModel();
    const missing: string[] = [];
    let pModel: number | null = null;
    let pPoly = f.p_base;
    let reasons: { label: string; pts: number }[] = [];
    let cp: number | null = null;
    if (m) {
      const keys = Object.keys(m.params.checkpoints).map(Number);
      cp = keys.reduce((a, b) => (Math.abs(b - left) < Math.abs(a - left) ? b : a), keys[0]!);
      const lm = m.params.checkpoints[String(cp)]!;
      const xs = lm.features.map((name) => f.x[ALL_FEATURES.indexOf(name as FeatureName)]!);
      lm.features.forEach((name, i) => { if (!Number.isFinite(xs[i]!)) missing.push(FEATURE_LABEL[name as FeatureName] ?? name); });
      if (!missing.length) {
        pModel = predictLogistic(lm, xs);
        pPoly = applyIsotonic(m.params.calibration?.[String(cp)] ?? null, pModel);
        const slope = pModel * (1 - pModel) * 100;
        reasons = contributions(lm, xs).slice(0, 4).map((c) => ({ label: FEATURE_LABEL[c.feature as FeatureName] ?? c.feature, pts: Math.round(c.value * slope * 10) / 10 }));
      }
    }
    if (this.pretrained) pPoly = this.pretrained.combine(pPoly, pPre);
    if (calendar) pPoly = sigmoid(logit(pPoly) / CALENDAR_WIDEN);
    const b = this.blend(m?.id ?? null);
    // 0.18.0: si el Laboratorio aprendió cómo combinar a POLY con el precio REAL de Polymarket, se usa eso.
    const st = cp !== null ? m?.params.stack?.[String(cp)] : undefined;
    const stacked = st && market !== null && pModel !== null ? sigmoid(st[0]! + st[1]! * logit(pPoly) + st[2]! * logit(market)) : null;
    const pFinal = stacked ?? (market !== null ? blend(pPoly, market, b.w) : pPoly);
    const side: 'Up' | 'Down' = pPoly >= 0.5 ? 'Up' : 'Down';
    const lead = market !== null ? ((side === 'Up' ? pPoly - market : market - pPoly) * 100) : null;
    const tauEff = effectiveSeconds(left, TWAP_SECONDS);
    const z = normalInv(pPoly);
    const sd = f.sigma * Math.sqrt(Math.max(tauEff, 0));
    return {
      ok: true,
      data_mode: this.dataMode,
      asset, slug: updownSlug(asset, '5m', start), start, t, seconds_left: left,
      p_base: f.p_base, p_model: pModel, p_poly: pPoly, p_market: market,
      weight_poly: stacked !== null ? Math.abs(st![1]!) / (Math.abs(st![1]!) + Math.abs(st![2]!) || 1) : market !== null ? b.w : 1, weight_source: stacked !== null ? 'datos' : b.source,
      p_final: pFinal, side, lead_pts: lead === null ? null : Math.round(lead * 10) / 10,
      reasons, price: f.price, ref_price: f.ref_price,
      expected_price: f.ref_price * Math.exp(z * sd), band: f.ref_price * sd,
      flags: { calendar: calendar ? calendarTitle ?? 'evento económico' : null, news: news ? newsReason ?? 'modo noticia' : null, missing },
      model: m ? { id: m.id, trained_from: m.params.trained_from, trained_to: m.params.trained_to, created_at_utc: m.created_at_utc, live_rows: m.params.live_rows ?? 0 } : null,
    };
  }

  /** Pronóstico para la ventana en curso (para la pantalla y el piloto). */
  async now(asset: SigAsset): Promise<Forecast> {
    const now = this.ctx.provider.nowSec();
    const start = Math.floor(now / WINDOW_SECONDS) * WINDOW_SECONDS;
    const t = now - 1;
    const inp = this.recorder.inputs(asset);
    const f = inp ? computeFeatures(inp, start, Math.max(t, start)) : null;
    if (!f) {
      return { ok: false, error: this.recorder.config().enabled ? 'Reuniendo la última hora de precios (hace falta para la volatilidad). Tarda unos segundos al abrir POLY.' : 'El recolector está apagado: enciéndelo en Laboratorio para tener pronóstico.', data_mode: this.dataMode, asset, slug: updownSlug(asset, '5m', start), start, t, seconds_left: start + WINDOW_SECONDS - t, p_base: 0.5, p_model: null, p_poly: 0.5, p_market: null, weight_poly: 1, weight_source: 'por defecto', p_final: 0.5, side: 'Up', lead_pts: null, reasons: [], price: 0, ref_price: 0, expected_price: 0, band: 0, flags: { calendar: null, news: null, missing: [] }, model: null };
    }
    let market: number | null = null;
    try {
      const snap = await this.live?.snapshot(asset);
      market = snap?.market_p_up ?? null;
      if (market !== null && !(market > 0 && market < 1)) market = null;
    } catch { market = null; }
    const st = this.recorder.status();
    const cal = this.recorder.calendarActive(f.t);
    const pPre = this.pretrained && inp && this.pretrained.verdict().state === 'entra' ? await this.pretrained.probUp(inp.spot, start, f.t) : null;
    return this.predict(asset, start, f.t, f, market, !!cal, this.recorder.newsActive(), cal?.title ?? null, st.news.reason, pPre);
  }

  /** Marcador: POLY frente al precio de Polymarket en el mismo segundo (filas en vivo con resultado). */
  score(): ForecastScore {
    const rows = this.recorder.liveRows().filter((r): r is LiveSignalRow & { y: 0 | 1; p_model: number; market_p_up: number } => r.y !== null && r.p_model !== null && r.market_p_up !== null && r.official);
    const y = rows.map((r) => r.y);
    const pp = rows.map((r) => r.p_model);
    const pm = rows.map((r) => r.market_p_up);
    const sp = score(pp, y);
    const sm = score(pm, y);
    const g = brierGain(pm, pp, y);
    const by = CHECKPOINTS.map((left) => {
      const rs = rows.filter((r) => r.left === left);
      const yy = rs.map((r) => r.y);
      return { seconds_left: left, n: rs.length, poly_accuracy: score(rs.map((r) => r.p_model), yy).accuracy, market_accuracy: score(rs.map((r) => r.market_p_up), yy).accuracy, gain_z: brierGain(rs.map((r) => r.market_p_up), rs.map((r) => r.p_model), yy).z };
    });
    const sim = simulateTrades(pp, pm, y, CRYPTO_FEE_RATE_DOCS, 0.03, 'precio medio de Polymarket en ese segundo (aproximado: sin recorrer el libro)');
    const n = rows.length;
    let verdict: 'verde' | 'rojo' | 'gris' = 'gris';
    let text = `Faltan datos: ${n} de ${SCORE_NEEDED} momentos comparados con resultado oficial.`;
    if (n >= SCORE_NEEDED) {
      if (g.z >= 2 && sim.trades >= 100 && sim.roi - sim.roi_ci > 0) { verdict = 'verde'; text = 'POLY acierta mejor que el precio de Polymarket en el mismo segundo y las compras simuladas ganan con margen.'; }
      else if (g.z <= -2 || (sim.trades >= 100 && sim.roi + sim.roi_ci < 0)) { verdict = 'rojo'; text = 'POLY no va por delante de Polymarket: el mercado acierta igual o mejor, y comprar contra él pierde.'; }
      else text = 'Sin conclusión todavía: la diferencia con Polymarket está dentro del margen de error.';
    }
    const b = this.blend(null);
    const rr = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${RETRAIN_KEY}_${this.dataMode}`]);
    return {
      data_mode: this.dataMode, n, needed: SCORE_NEEDED,
      poly: { accuracy: sp.accuracy, brier: sp.brier }, market: { accuracy: sm.accuracy, brier: sm.brier },
      gain: g.gain, gain_z: g.z, by_checkpoint: by, sim, verdict, text,
      blend: { weight_poly: b.w, source: b.source, rows: b.rows },
      last_retrain_utc: rr ? (JSON.parse(rr.value) as { at: string }).at : null,
    };
  }

  /** Peso de POLY en la mezcla que minimiza la pérdida logarítmica en las filas en vivo. */
  fitBlend(): { w: number; rows: number } | null {
    const rows = this.recorder.liveRows().filter((r) => r.y !== null && r.p_model !== null && r.market_p_up !== null && r.official);
    if (rows.length < BLEND_MIN_ROWS) return null;
    let best = { w: BLEND_DEFAULT, ll: Infinity };
    for (let w = 0; w <= 1.0001; w += 0.05) {
      let ll = 0;
      for (const r of rows) { const p = Math.min(1 - 1e-6, Math.max(1e-6, blend(r.p_model!, r.market_p_up!, w))); ll -= r.y ? Math.log(p) : Math.log(1 - p); }
      if (ll < best.ll) best = { w: Math.round(w * 100) / 100, ll };
    }
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${BLEND_KEY}_${this.dataMode}`, JSON.stringify({ w: best.w, rows: rows.length, model_id: this.lab.activeModel()?.id ?? null, at: nowIso(this.ctx) })]);
    return { w: best.w, rows: rows.length };
  }

  /** Reentrenamiento diario en segundo plano (no bloquea el programador). */
  tick() {
    if (this.retraining) return;
    const today = new Date(this.ctx.provider.nowSec() * 1000).toISOString().slice(0, 10);
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${RETRAIN_KEY}_${this.dataMode}`]);
    let last: { day: string } | null = null;
    try { last = r ? (JSON.parse(r.value) as { day: string }) : null; } catch { last = null; }
    if (last?.day === today) return;
    if (this.lab.status().job.state === 'descargando' || this.lab.status().job.state === 'analizando') return;
    this.retraining = this.retrain(today).finally(() => { this.retraining = null; });
  }

  async retrain(today: string) {
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${RETRAIN_KEY}_${this.dataMode}`, JSON.stringify({ day: today, at: nowIso(this.ctx) })]);
    try {
      await this.lab.analyze({ include_live: true });
      this.ctx.log('info', 'pronóstico: modelo reentrenado (historia + filas en vivo)');
    } catch (e) {
      this.ctx.log('info', `pronóstico: sin reentrenar hoy (${(e as Error).message})`);
    }
    this.fitBlend();
    try { this.pretrained?.evaluate(); } catch (e) { this.ctx.log('info', `preentrenado: ${(e as Error).message}`); }
  }

  /** Espera el reentrenamiento en curso (pruebas). */
  async idle() { while (this.retraining) await this.retraining; }
}

