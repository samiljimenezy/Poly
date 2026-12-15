/**
 * Modelos preentrenados (0.14.0, Fase 4): Chronos (Amazon) como competidor, a través del complemento local opcional.
 *  - En vivo: en cada momento medido se le pide la distribución del precio al final de la ventana y se guarda su
 *    P(SUBE) en la fila (`p_pretrained`).
 *  - En la historia: prueba inmediata con una muestra de ventanas pasadas (precio cada 10 s guardado por el
 *    Laboratorio). Se compara con el modelo base: ninguno de los dos se entrenó con esos datos (sin fuga).
 *  - Entra en el pronóstico SÓLO si, con las filas en vivo, la combinación «POLY + preentrenado» mejora a POLY
 *    solo en la parte más reciente (z ≥ 1,5, mín. 300 filas). Si no, queda apagado y se dice por qué.
 */
import { avgClose, logit, priceAt, sigmoid, WINDOW_SECONDS, type Series } from '../analytics/features';
import { brierGain, fitLogistic, score } from '../analytics/lab';
import { probAbove, QUANTILE_LEVELS, type ExternalModelClient } from '../connectors/externalModel';
import type { LabAsset, PretrainedLabTest, PretrainedStatus } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';
import type { LabService } from './lab';
import type { SignalRecorder } from './recorder';

const VERDICT_KEY = 'pretrained_verdict';
const LABTEST_KEY = 'pretrained_labtest';
export const PRETRAINED_MIN_ROWS = 300;
const CONTEXT = 360; // 1 h de precios cada 10 s

/** Precios cada 10 s que terminan en t (sólo velas cerradas en t). */
export function tenSecondCloses(s: Series, t: number, n = CONTEXT): number[] {
  const out: number[] = [];
  const end = Math.floor(t / 10) * 10;
  for (let k = n - 1; k >= 0; k--) { const p = priceAt(s, end - 10 * k); if (p !== null) out.push(p); }
  return out;
}

/** Pasos de 10 s hasta la mitad del promedio final (los últimos 60 s). */
export const stepsFor = (left: number) => Math.min(30, Math.max(1, Math.ceil((left - 30) / 10)));

export class PretrainedService {
  private last: { ok: number | null; err: string | null; model: string | null; fake: boolean } = { ok: null, err: null, model: null, fake: false };

  constructor(private ctx: ServiceContext, private client: ExternalModelClient | null, private recorder: SignalRecorder, private lab: LabService, private folder: string | null = null) {
    recorder.pretrained = (asset, start, t, s) => this.probUp(s, start, t);
  }

  private get dataMode(): 'simulado' | 'real' { return this.ctx.provider.source === 'fixture-simulado' ? 'simulado' : 'real'; }

  async probUp(s: Series, start: number, t: number): Promise<number | null> {
    if (!this.client) return null;
    const K = avgClose(s, start - 60, start);
    const ctxs = tenSecondCloses(s, t);
    if (K === null || ctxs.length < 60) return null;
    try {
      const r = await this.client.forecast([ctxs], stepsFor(start + WINDOW_SECONDS - t));
      this.last = { ok: this.ctx.provider.nowSec(), err: null, model: r.modelo, fake: /falso/.test(r.modelo) };
      return probAbove(r.cuantiles[0]!, r.niveles, K);
    } catch (e) {
      this.last.err = (e as Error).message;
      return null;
    }
  }

  async status(): Promise<PretrainedStatus> {
    let state: PretrainedStatus['state'] = 'no-conectado';
    if (this.client) {
      try {
        const h = await this.client.health();
        this.last = { ...this.last, ok: this.ctx.provider.nowSec(), model: h.modelo, fake: h.falso, err: null };
        state = 'conectado';
      } catch (e) {
        this.last.err = /ECONNREFUSED|fetch failed|abort|Tiempo/i.test((e as Error).message) ? null : (e as Error).message;
        state = this.last.err ? 'error' : 'no-conectado';
      }
    }
    const rows = this.liveRows();
    return {
      state, model: this.last.model, fake: this.last.fake, url: this.client?.baseUrl ?? '', last_ok_utc: this.last.ok ? new Date(this.last.ok * 1000).toISOString() : null,
      error: this.last.err, live_rows: rows.length, needed: PRETRAINED_MIN_ROWS, verdict: this.verdict(), lab_test: this.labTestResult(), folder: this.folder,
    };
  }

  private liveRows() {
    return this.recorder.liveRows().filter((r) => r.y !== null && r.official && typeof r.p_pretrained === 'number' && r.p_model !== null) as { y: 0 | 1; p_model: number; p_pretrained: number; start: number }[];
  }

  /** Decide con los datos en vivo si entra en el pronóstico (apilado logístico, prueba en el 30 % más reciente). */
  evaluate(): PretrainedStatus['verdict'] {
    const rows = this.liveRows().sort((a, b) => a.start - b.start);
    let v: PretrainedStatus['verdict'];
    if (rows.length < PRETRAINED_MIN_ROWS) v = { state: 'sin-datos', text: `Faltan datos: ${rows.length} de ${PRETRAINED_MIN_ROWS} momentos en vivo con su opinión y resultado oficial.`, weights: null, gain_z: null };
    else {
      const cut = Math.floor(rows.length * 0.7);
      const X = (r: (typeof rows)[number]) => [logit(r.p_model), logit(r.p_pretrained)];
      const m = fitLogistic(rows.slice(0, cut).map(X), rows.slice(0, cut).map((r) => r.y), ['poly', 'preentrenado'], 1);
      const test = rows.slice(cut);
      const pStack = test.map((r) => { const x = X(r); return sigmoid(m.beta[0]! + m.beta[1]! * ((x[0]! - m.mean[0]!) / m.std[0]!) + m.beta[2]! * ((x[1]! - m.mean[1]!) / m.std[1]!)); });
      const g = brierGain(test.map((r) => r.p_model), pStack, test.map((r) => r.y));
      // Pesos en escala original: σ(a + b·logit(POLY) + c·logit(pre)).
      const b1 = m.beta[1]! / m.std[0]!;
      const b2 = m.beta[2]! / m.std[1]!;
      const a = m.beta[0]! - b1 * m.mean[0]! - b2 * m.mean[1]!;
      v = g.z >= 1.5
        ? { state: 'entra', text: `Entra: combinado con POLY mejora el acierto en los ${test.length} casos más recientes (z = ${g.z.toFixed(1)}).`, weights: [a, b1, b2], gain_z: g.z }
        : { state: 'apagado', text: `Apagado: no mejora a POLY en los ${test.length} casos más recientes (z = ${g.z.toFixed(1)}; hace falta ≥ 1,5).`, weights: null, gain_z: g.z };
    }
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${VERDICT_KEY}_${this.dataMode}`, JSON.stringify(v)]);
    return v;
  }

  verdict(): PretrainedStatus['verdict'] {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${VERDICT_KEY}_${this.dataMode}`]);
    try { if (r) return JSON.parse(r.value) as PretrainedStatus['verdict']; } catch { /* ilegible */ }
    return { state: 'sin-datos', text: `Faltan datos: hacen falta ${PRETRAINED_MIN_ROWS} momentos en vivo con su opinión.`, weights: null, gain_z: null };
  }

  /** Combina con POLY si el veredicto es «entra». */
  combine(pPoly: number, pPre: number | null): number {
    const v = this.verdict();
    if (v.state !== 'entra' || !v.weights || pPre === null) return pPoly;
    return sigmoid(v.weights[0]! + v.weights[1]! * logit(pPoly) + v.weights[2]! * logit(pPre));
  }

  labTestResult(): PretrainedLabTest | null {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`${LABTEST_KEY}_${this.dataMode}`]);
    try { return r ? (JSON.parse(r.value) as PretrainedLabTest) : null; } catch { return null; }
  }

  /**
   * Prueba con la historia del Laboratorio: una muestra de las ventanas más recientes, a 300 y 60 s del cierre.
   * Compara el preentrenado con el modelo base (ninguno se entrenó con estos días).
   */
  async labTest(opts: { assets?: LabAsset[]; sample?: number } = {}): Promise<PretrainedLabTest> {
    if (!this.client) throw new Error('El complemento «Modelos avanzados» no está disponible.');
    const h = await this.client.health();
    const sample = Math.min(4000, Math.max(50, opts.sample ?? 600));
    const lefts = [300, 60];
    const items: { series: number[]; K: number; steps: number; y: number; pBase: number; left: number }[] = [];
    for (const a of opts.assets ?? (['btc', 'eth', 'sol'] as LabAsset[])) {
      const days = this.lab.storedDays(a).filter((d) => d.c10?.length === 8640);
      for (let di = days.length - 1; di >= 1 && items.length < sample; di--) {
        const prev = days[di - 1]!;
        const cur = days[di]!;
        if (Date.parse(`${cur.day}T00:00:00Z`) - Date.parse(`${prev.day}T00:00:00Z`) !== 86400000) continue;
        const all = [...prev.c10!, ...cur.c10!];
        const t0 = Date.parse(`${prev.day}T00:00:00Z`) / 1000;
        for (let i = cur.start.length - 1; i >= 0 && items.length < sample; i--) {
          const left = cur.left[i]!;
          if (!lefts.includes(left)) continue;
          const start = cur.start[i]!;
          const t = start + WINDOW_SECONDS - left;
          const ti = (t - t0) / 10;
          const ki = (start - t0) / 10;
          const ctxs = all.slice(Math.max(0, ti - CONTEXT + 1), ti + 1).filter((v) => v > 0);
          const kv = all.slice(ki - 6, ki).filter((v) => v > 0);
          if (ctxs.length < 60 || kv.length < 6) continue;
          items.push({ series: ctxs, K: kv.reduce((x, y) => x + y, 0) / kv.length, steps: stepsFor(left), y: cur.y[i]!, pBase: cur.p[i]!, left });
        }
      }
    }
    if (items.length < 50) throw new Error('Hace falta historia procesada con 0.14.0 o posterior (vuelve a descargar unos días en el Laboratorio).');
    const pPre: number[] = [];
    for (let i = 0; i < items.length; i += 32) {
      const batch = items.slice(i, i + 32);
      // Mismo horizonte por lote: se agrupa por pasos.
      for (const steps of [...new Set(batch.map((b) => b.steps))]) {
        const sub = batch.filter((b) => b.steps === steps);
        const r = await this.client.forecast(sub.map((b) => b.series), steps, QUANTILE_LEVELS);
        sub.forEach((b, j) => { (b as unknown as { p: number }).p = probAbove(r.cuantiles[j]!, r.niveles, b.K); });
      }
      await new Promise((r) => setImmediate(r));
    }
    for (const it of items) pPre.push((it as unknown as { p: number }).p);
    const y = items.map((i) => i.y);
    const pb = items.map((i) => i.pBase);
    const sb = score(pb, y);
    const sp = score(pPre, y);
    const g = brierGain(pb, pPre, y);
    const res: PretrainedLabTest = {
      at_utc: nowIso(this.ctx), model: h.modelo, n: items.length, seconds_left: lefts,
      base: { accuracy: sb.accuracy, brier: sb.brier }, pretrained: { accuracy: sp.accuracy, brier: sp.brier }, gain: g.gain, gain_z: g.z,
      text: g.z >= 2 ? `El preentrenado acierta mejor que el modelo base en ${items.length} ventanas pasadas (z = ${g.z.toFixed(1)}). Falta ver si suma sobre POLY en vivo.`
        : g.z <= -2 ? `El preentrenado acierta PEOR que el modelo base en ${items.length} ventanas pasadas (z = ${g.z.toFixed(1)}).`
          : `Sin diferencia clara con el modelo base en ${items.length} ventanas pasadas (z = ${g.z.toFixed(1)}).`,
    };
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [`${LABTEST_KEY}_${this.dataMode}`, JSON.stringify(res)]);
    return res;
  }
}
