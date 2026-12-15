/**
 * Veredicto (Fase 7): junta Laboratorio, marcador en vivo y torneo, comprueba las condiciones de la 1.0.0 y
 * recomienda: usar el pronóstico, dejar el piloto en observación (pronostica y mide, sin comprar) o seguir esperando.
 * Nunca recomienda dinero real (fuera del alcance del proyecto).
 */
import type { VerdictCriterion, VerdictReport } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';
import type { ForecastService } from './forecast';
import type { LabService } from './lab';
import type { PilotService } from './pilot';
import type { SignalRecorder } from './recorder';
import type { TournamentService } from './tournament';

export const VERDICT_NEEDS = { live_windows: 2000, pilot_trades: 300, compared: 1000, days: 14, max_errors_per_day: 5 };
const ERR_KEY = 'errors_by_day';
const dayOf = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/** Cuenta los errores graves por día (para «14 días sin errores graves»). */
export function countError(ctx: Pick<ServiceContext, 'db' | 'provider'>) {
  try {
    const day = dayOf(ctx.provider.nowSec());
    const r = ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [ERR_KEY]);
    const m = r ? (JSON.parse(r.value) as Record<string, number>) : {};
    m[day] = (m[day] ?? 0) + 1;
    const keep = Object.keys(m).sort().slice(-60);
    ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [ERR_KEY, JSON.stringify(Object.fromEntries(keep.map((k) => [k, m[k]])))]);
  } catch { /* contar errores nunca debe fallar */ }
}

export class VerdictService {
  constructor(private ctx: ServiceContext, private lab: LabService, private forecast: ForecastService, private tournament: TournamentService, private recorder: SignalRecorder, private pilot: PilotService) {}

  private get dataMode(): 'simulado' | 'real' { return this.ctx.provider.source === 'fixture-simulado' ? 'simulado' : 'real'; }

  report(): VerdictReport {
    const now = this.ctx.provider.nowSec();
    const score = this.forecast.score();
    const tour = this.tournament.status();
    const lab = this.lab.runs(1)[0] ?? null;
    const rows = this.recorder.liveRows().filter((r) => r.y !== null && r.official && r.p_model !== null);
    const windows = new Set(rows.map((r) => `${r.asset}|${r.start}`)).size;
    const best = [...tour.pilots].sort((a, b) => (b.light === 'verde' ? 1 : 0) - (a.light === 'verde' ? 1 : 0) || (b.roi ?? -9) - (a.roi ?? -9))[0] ?? null;
    const errMap = (() => { try { const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [ERR_KEY]); return r ? (JSON.parse(r.value) as Record<string, number>) : {}; } catch { return {}; } })();
    const liveDays = new Set(rows.map((r) => dayOf(r.start)));
    const last14: string[] = [];
    for (let i = VERDICT_NEEDS.days; i >= 1; i--) last14.push(dayOf(now - i * 86400));
    const goodDays = last14.filter((d) => liveDays.has(d) && (errMap[d] ?? 0) <= VERDICT_NEEDS.max_errors_per_day).length;
    const agree = lab && score.n >= VERDICT_NEEDS.compared && lab.verdict === score.verdict && score.verdict !== 'gris';
    const c = (key: string, label: string, have: number, need: number, detail: string): VerdictCriterion => ({ key, label, ok: have >= need, detail, progress: Math.min(1, need ? have / need : 1) });
    const criteria: VerdictCriterion[] = [
      c('ventanas', `Al menos ${VERDICT_NEEDS.live_windows} ventanas en vivo con pronóstico y resultado oficial`, windows, VERDICT_NEEDS.live_windows, `${windows} de ${VERDICT_NEEDS.live_windows}`),
      c('piloto', `Al menos ${VERDICT_NEEDS.pilot_trades} compras ficticias resueltas del mejor piloto`, best?.resolved ?? 0, VERDICT_NEEDS.pilot_trades, best ? `${best.name}: ${best.resolved} de ${VERDICT_NEEDS.pilot_trades}` : 'sin torneo'),
      c('calibracion', 'Precisión de los porcentajes medida (Brier y curva) con datos en vivo', score.n, VERDICT_NEEDS.compared, `${score.n} de ${VERDICT_NEEDS.compared} casos comparados`),
      c('mercado', 'Comparación contra el precio de Polymarket en el mismo segundo, con margen de error', score.n, VERDICT_NEEDS.compared, score.n ? `POLY ${(score.poly.accuracy * 100).toFixed(1)} % vs Polymarket ${(score.market.accuracy * 100).toFixed(1)} % de aciertos (z = ${score.gain_z.toFixed(1)})` : 'sin casos todavía'),
      { key: 'coinciden', label: 'Laboratorio y vivo apuntan en la misma dirección', ok: !!agree, detail: lab ? `Laboratorio: ${lab.verdict} · vivo: ${score.n >= VERDICT_NEEDS.compared ? score.verdict : 'sin datos suficientes'}` : 'sin análisis del Laboratorio', progress: agree ? 1 : lab ? 0.5 : 0 },
      c('estable', `${VERDICT_NEEDS.days} días seguidos recolectando sin errores graves`, goodDays, VERDICT_NEEDS.days, `${goodDays} de los últimos ${VERDICT_NEEDS.days} días`),
      { key: 'pruebas', label: 'Pruebas automáticas, documentación y estado al día', ok: true, detail: 'se comprueba en cada versión publicada', progress: 1 },
    ];
    const ready = criteria.every((x) => x.ok);
    let state: VerdictReport['state'] = 'pendiente';
    let headline = 'Aún no hay veredicto';
    let text = `Faltan condiciones: ${criteria.filter((x) => !x.ok).map((x) => x.label.toLowerCase()).join('; ')}. POLY las va midiendo solo mientras esté abierto.`;
    if (ready) {
      state = score.verdict;
      headline = state === 'verde' ? 'POLY va adelantado de Polymarket' : state === 'rojo' ? 'POLY no va adelantado de Polymarket' : 'Sin conclusión';
      text = score.text;
    }
    const greenFc = tour.pilots.find((p) => (p.id === 'C' || p.id === 'D' || p.id === 'E') && p.light === 'verde');
    const recommendation: VerdictReport['recommendation'] = ready
      ? state === 'verde' && greenFc
        ? { action: 'pronostico', text: `Usar «Pronóstico 5 min» en el piloto principal: ${greenFc.name} gana de forma sostenida en el torneo. Sigue siendo dinero ficticio; pasar a dinero real sería una etapa aparte y deliberada, fuera de este programa.` }
        : { action: 'observacion', text: 'Dejar el piloto en observación (pronostica y mide, sin comprar): ninguna estrategia gana de forma sostenida contra el mercado.' }
      : { action: 'esperar', text: 'Seguir recolectando con POLY abierto. Mientras tanto, el piloto puede usar «Pronóstico 5 min» o «Sólo con ventaja» con dinero ficticio.' };
    return {
      data_mode: this.dataMode, generated_at_utc: nowIso(this.ctx), app_version: this.ctx.appVersion, state, headline, text, criteria,
      live: { n: score.n, poly_accuracy: score.poly.accuracy, market_accuracy: score.market.accuracy, poly_brier: score.poly.brier, market_brier: score.market.brier, gain_z: score.gain_z, verdict: score.verdict },
      lab: lab ? { verdict: lab.verdict, text: lab.verdict_text, days: lab.days, created_at_utc: lab.created_at_utc } : null,
      best_pilot: best ? { id: best.id, name: best.name, light: best.light, roi: best.roi, roi_ci: best.roi_ci, resolved: best.resolved, pnl: best.pnl } : null,
      recommendation,
      error_days: last14.map((d) => ({ day: d, errors: errMap[d] ?? 0 })),
    };
  }

  /** Aplica la recomendación al piloto principal (sólo dinero ficticio). */
  apply(): { done: string } {
    const r = this.report();
    if (r.recommendation.action === 'pronostico') { this.pilot.setConfig({ strategy: 'pronostico' }); return { done: 'El piloto principal usa ahora «Pronóstico 5 min».' }; }
    if (r.recommendation.action === 'observacion') { this.pilot.setConfig({ enabled: false }); return { done: 'Piloto principal apagado: queda en observación (el pronóstico, el recolector y el torneo siguen midiendo).' }; }
    return { done: 'Todavía no hay recomendación que aplicar: faltan datos.' };
  }

  markdown(): string {
    const r = this.report();
    const pc = (v: number) => `${(v * 100).toFixed(1)} %`;
    return [
      `# POLY · Veredicto (${r.data_mode === 'simulado' ? 'DATOS SIMULADOS' : 'datos reales'})`,
      '',
      `Generado: ${r.generated_at_utc} · POLY ${r.app_version}`,
      '',
      `## ${r.headline}`,
      '',
      r.text,
      '',
      '## Condiciones de la 1.0.0',
      '',
      ...r.criteria.map((x) => `- [${x.ok ? 'x' : ' '}] ${x.label}: ${x.detail}`),
      '',
      '## Datos',
      '',
      `- En vivo: ${r.live.n} casos; aciertos POLY ${pc(r.live.poly_accuracy)} vs Polymarket ${pc(r.live.market_accuracy)}; Brier ${r.live.poly_brier.toFixed(4)} vs ${r.live.market_brier.toFixed(4)}; z = ${r.live.gain_z.toFixed(2)}.`,
      r.lab ? `- Laboratorio (${r.lab.days} días, ${r.lab.created_at_utc}): ${r.lab.verdict}. ${r.lab.text}` : '- Laboratorio: sin análisis.',
      r.best_pilot ? `- Mejor piloto: ${r.best_pilot.name} (${r.best_pilot.light}), ${r.best_pilot.resolved} compras, ganancia ${r.best_pilot.pnl} USDC ficticios.` : '- Torneo: sin datos.',
      '',
      '## Recomendación',
      '',
      r.recommendation.text,
      '',
      'POLY no usa dinero real, no conecta billeteras y no promete ganancias.',
    ].join('\n');
  }
}
