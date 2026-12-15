/**
 * Piloto de PRUEBA Up/Down con DINERO FICTICIO (0.8.0).
 * - Una sola moneda (BTC, ETH o SOL) y sólo ventanas de 5 minutos.
 * - En cada ventana elegible INTENTA comprar una vez, a `decision_seconds` del cierre, el lado que el modelo ve más
 *   probable, aunque el análisis de ventaja diga «NO OPERAR». Dirección prevista (SUBE/BAJA) y recomendación por
 *   ventaja (OPERAR/NO OPERAR) se guardan por separado.
 * - Importe = % del saldo disponible en ese momento, comisión incluida, recorriendo el libro real (asks).
 * - Si no es posible comprar (sin datos, sin ventana, sin ask, saldo o importe insuficiente, fallo de la API) guarda un
 *   «intento sin compra» con el motivo. Nunca inventa una compra.
 * - Una decisión por ventana y fuente (UNIQUE en SQLite): no se duplica aunque POLY se reinicie.
 * - Sólo funciona con POLY abierto y el piloto encendido. No envía órdenes reales.
 */
import Decimal from 'decimal.js';
import { round5, ValidationError, walkAsks, type Fill } from '../analytics/engine';
import { updownSlug, windowStartFor, type UpDownAsset } from '../connectors/updown';
import { UPDOWN_MODEL_VERSION } from '../analytics/updownModel';
import type { PilotAsset, PilotConfig, PilotDecision } from '../shared/contracts';
import type { ForwardTester } from './forward';
import type { PaperService } from './paper';
import { nowIso, type ServiceContext } from './context';

export const PILOT_WINDOW = 300;
export const PILOT_INTERVAL = '5m' as const;
/** Mínimo: la compra necesita consultar ventana, libros y referencia (unos segundos) antes del cierre. */
export const PILOT_MIN_SECONDS = 15;
/** Máximo: el price to beat se publica unos segundos después de abrir la ventana; se decide ≥ 20 s tras la apertura. */
export const PILOT_MAX_SECONDS = 280;
/** Por defecto se decide a 180 s del cierre (minuto 2:00): a 60 s, con datos reales, sólo había vendedor del lado elegido en el 38 % de las ventanas. */
export const PILOT_DEFAULT_SECONDS = 180;
/** Tolerancia tras la hora programada (el programador pasa cada ~5 s y la descarga puede fallar y reintentarse). */
export const PILOT_GRACE_SECONDS = 20;
/** No se decide con menos de esto para el cierre. */
export const PILOT_CLOSE_MARGIN = 10;
/** Importe mínimo por compra (USDC, comisión incluida). Polymarket rechaza compras a mercado muy pequeñas; se usa 1 USDC. */
export const PILOT_MIN_ORDER = new Decimal(1);
export const PILOT_ASSETS: PilotAsset[] = ['btc', 'eth', 'sol'];
const ASSET_NAME: Record<PilotAsset, string> = { btc: 'Bitcoin (BTC)', eth: 'Ethereum (ETH)', sol: 'Solana (SOL)' };
const SETTINGS_KEY = 'pilot';
const INIT_KEY = 'pilot_v080_init';
const INIT_082_KEY = 'pilot_v082_init';
const INIT_0110_KEY = 'pilot_v0110_init';
const NOTICE_KEY = 'pilot_notice';
/** 1.13.0: por defecto el piloto sólo compra con ventaja (3 puntos) y nunca por encima de 0,90. */
export const PILOT_DEFAULT_EDGE_PTS = 3;
export const PILOT_DEFAULT_MAX_PRICE = '0.90';
/** Modo «pronóstico»: empieza a mirar 20 s después de abrir (el precio a superar ya está publicado). */
export const PILOT_FORECAST_FROM = 20;

/** Precio supuesto cuando nadie vende: el peor razonable (0,99, o un poco por encima de la mejor compra si ya está en 0,99). */
export function assumedPrice(bestBid: string | null | undefined): Decimal {
  const b = bestBid ? new Decimal(bestBid) : null;
  if (b && b.gte('0.99')) return Decimal.min(new Decimal('0.999'), b.plus('0.001'));
  return new Decimal('0.99');
}

const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`;
/** Número con coma decimal (textos para el usuario; los campos numéricos se guardan con punto). */
const es = (v: Decimal.Value, dp: number) => new Decimal(v).toFixed(dp).replace('.', ',');
const usd = (v: Decimal.Value) => `${es(v, 2)} USDC`;
const iso = (sec: number) => new Date(sec * 1000).toISOString();
const hhmm = (sec: number) => iso(sec).slice(11, 16);

interface PilotWaiting { first_try_sec: number; tries: number; reason: string; row: PilotDecision | null }
const hms = (sec: number) => iso(sec).slice(11, 19);

export type PilotDisplayState = 'sin_compra' | 'esperando_cierre' | 'esperando_resultado' | 'sin_resolucion' | 'ganada' | 'perdida' | 'vendida';
export interface PilotRow extends PilotDecision { display_state: PilotDisplayState }

export function validatePilotConfig(c: Pick<PilotConfig, 'asset' | 'percent' | 'decision_seconds'> & Partial<Pick<PilotConfig, 'strategy' | 'min_edge_pts' | 'max_price'>>) {
  if (c.strategy !== undefined && c.strategy !== 'siempre' && c.strategy !== 'ventaja' && c.strategy !== 'pronostico') throw new ValidationError('Estrategia no válida: «siempre», «ventaja» o «pronóstico».');
  if (c.min_edge_pts !== undefined && (!Number.isInteger(c.min_edge_pts) || c.min_edge_pts < 0 || c.min_edge_pts > 30)) throw new ValidationError('La ventaja mínima debe ser un número entero de puntos entre 0 y 30.');
  if (c.max_price !== undefined) {
    const m = Number(c.max_price);
    if (!/^0\.\d{1,2}$/.test(c.max_price) || m < 0.5 || m > 0.99) throw new ValidationError('El tope de precio debe estar entre 0,50 y 0,99.');
  }
  if (!PILOT_ASSETS.includes(c.asset)) throw new ValidationError('Moneda no válida: elige BTC, ETH o SOL.');
  if (!Number.isInteger(c.percent) || c.percent < 1 || c.percent > 100) throw new ValidationError('El porcentaje debe ser un número entero entre 1 y 100.');
  if (!Number.isInteger(c.decision_seconds) || c.decision_seconds < PILOT_MIN_SECONDS || c.decision_seconds > PILOT_MAX_SECONDS) {
    throw new ValidationError(`Los segundos antes del cierre deben estar entre ${PILOT_MIN_SECONDS} y ${PILOT_MAX_SECONDS}: con menos no da tiempo a consultar los datos y comprar; con más se decidiría antes de que la ventana publique su precio de referencia.`);
  }
}

/** Presupuesto (comisión incluida) = saldo × % redondeado a la baja al céntimo. */
export function pilotBudget(balance: Decimal.Value, percent: number): Decimal {
  return new Decimal(balance).mul(percent).div(100).toDecimalPlaces(2, Decimal.ROUND_DOWN);
}

/**
 * Busca el mayor importe en participaciones cuyo coste total (llenado + comisión redondeada) no supere el presupuesto,
 * recorriendo el libro. Devuelve el llenado (puede ser parcial si el libro no alcanza).
 */
export function fitToBudget(asks: { price: string; size: string }[], budget: Decimal, rate: Decimal): { fill: Fill; cost: Decimal } {
  let stake = budget;
  let fill = walkAsks(asks, stake, rate);
  let cost = fill.stake_filled.plus(round5(fill.fee_raw));
  for (let i = 0; i < 8 && cost.gt(budget) && stake.gt(0); i++) {
    stake = stake.mul(budget).div(cost).toDecimalPlaces(2, Decimal.ROUND_DOWN);
    fill = walkAsks(asks, stake, rate);
    cost = fill.stake_filled.plus(round5(fill.fee_raw));
  }
  for (let i = 0; i < 50 && cost.gt(budget) && stake.gt('0.01'); i++) {
    stake = stake.minus('0.01');
    fill = walkAsks(asks, stake, rate);
    cost = fill.stake_filled.plus(round5(fill.fee_raw));
  }
  return { fill, cost };
}

export class PilotService {
  private busy = false;
  /** Ventanas en las que ya empezó a intentar comprar y espera vendedor o datos (se reintenta cada paso hasta el cierre). */
  private waiting = new Map<string, PilotWaiting>();
  public lastError: { at_utc: string; message: string } | null = null;
  /** Pronóstico 5 min (0.13.0): probabilidad de SUBE combinada con el mercado. La pone el núcleo. */
  public forecast: ((asset: PilotAsset, start: number, now: number) => Promise<{ p_up: number; text: string; calendar: boolean; news: boolean } | null>) | null = null;

  constructor(private ctx: ServiceContext, private paper: PaperService, private forward: ForwardTester) {}

  private get source() {
    return this.ctx.provider.source;
  }
  private get dataMode(): 'simulado' | 'real' {
    return this.source === 'fixture-simulado' ? 'simulado' : 'real';
  }

  /** Primera vez en 0.8.0: el piloto antiguo multipar (≤0.7.0) deja de operar para no duplicar compras. El marcador sigue. */
  init() {
    if (this.ctx.db.get('SELECT 1 FROM settings WHERE key = ?', [INIT_KEY])) return;
    const saved = this.ctx.db.get("SELECT 1 FROM settings WHERE key = 'autopredict'");
    const fw = this.forward.config();
    if (saved && fw.auto_trade) this.forward.setConfig({ ...fw, auto_trade: false });
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [INIT_KEY, nowIso(this.ctx)]);
    if (saved && fw.auto_trade) this.ctx.log('info', 'piloto 0.8.0: el piloto automático antiguo (multipar) queda apagado; el nuevo piloto de prueba lo sustituye.');
  }

  /**
   * 0.8.2: quien tenía el valor por defecto antiguo (60 s) pasa a 180 s, porque a 60 s casi nunca había vendedores.
   * Se guarda un aviso para mostrarlo en pantalla. Un valor elegido distinto de 60 no se toca.
   */
  init082() {
    if (this.ctx.db.get('SELECT 1 FROM settings WHERE key = ?', [INIT_082_KEY])) return;
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTINGS_KEY]);
    let notice = '';
    if (r) {
      try {
        const c = JSON.parse(r.value) as PilotConfig;
        if (c.decision_seconds === 60) {
          this.setConfig({ decision_seconds: PILOT_DEFAULT_SECONDS });
          notice = 'Actualización 0.8.2: el momento de decisión pasó de 60 s a 180 s antes del cierre porque a 60 s casi nunca había nadie vendiendo el lado elegido. Puedes volver a 60 s cuando quieras.';
        }
      } catch { /* configuración ilegible: se usa la por defecto */ }
    }
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [INIT_082_KEY, notice || nowIso(this.ctx)]);
  }

  /**
   * 0.11.0: quien ya usaba el piloto (que compraba SIEMPRE) pasa a «sólo con ventaja», con aviso. Se puede volver a
   * «comprar siempre» para pruebas. Una instalación nueva ya empieza en «ventaja».
   */
  init0110() {
    if (this.ctx.db.get('SELECT 1 FROM settings WHERE key = ?', [INIT_0110_KEY])) return;
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTINGS_KEY]);
    if (r) {
      try {
        const c = JSON.parse(r.value) as Partial<PilotConfig>;
        if (c.strategy === undefined) {
          this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [SETTINGS_KEY, JSON.stringify({ ...c, strategy: 'ventaja', min_edge_pts: PILOT_DEFAULT_EDGE_PTS, max_price: PILOT_DEFAULT_MAX_PRICE })]);
          this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [NOTICE_KEY, `Actualización 0.11.0: el piloto ahora sólo compra cuando ve ventaja (al menos ${PILOT_DEFAULT_EDGE_PTS} puntos sobre el precio real con comisión) y nunca por encima de ${PILOT_DEFAULT_MAX_PRICE.replace('.', ',')}. Antes compraba siempre, incluso a 0,99 para ganar 1 ¢. Si quieres volver a probar «comprar siempre», cámbialo en «Cómo decide».`]);
        }
      } catch { /* configuración ilegible: se usa la por defecto */ }
    }
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [INIT_0110_KEY, nowIso(this.ctx)]);
  }

  /** Aviso pendiente de la actualización (vacío si no hay). */
  notice(): string | null {
    const n = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [NOTICE_KEY]);
    if (n?.value) return n.value;
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [INIT_082_KEY]);
    return r && r.value.startsWith('Actualización') ? r.value : null;
  }

  dismissNotice() {
    this.ctx.db.run('UPDATE settings SET value = ? WHERE key = ?', [nowIso(this.ctx), INIT_082_KEY]);
    this.ctx.db.run('DELETE FROM settings WHERE key = ?', [NOTICE_KEY]);
  }

  config(): PilotConfig {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTINGS_KEY]);
    const now = this.ctx.provider.nowSec();
    const def: PilotConfig = { enabled: false, asset: 'btc', percent: 10, decision_seconds: PILOT_DEFAULT_SECONDS, no_seller: 'assume', strategy: 'ventaja', min_edge_pts: PILOT_DEFAULT_EDGE_PTS, max_price: PILOT_DEFAULT_MAX_PRICE, effective_from_utc: iso(windowStartFor(now, PILOT_INTERVAL)), updated_at_utc: nowIso(this.ctx) };
    if (!r) return def;
    try {
      return { ...def, ...(JSON.parse(r.value) as Partial<PilotConfig>) };
    } catch {
      return def;
    }
  }

  /** Primera ventana (inicio, s) cuyo momento de decisión con `decisionSeconds` aún no ha pasado y que no tiene decisión. */
  private firstOpenWindow(asset: PilotAsset, decisionSeconds: number, now: number): number {
    let start = windowStartFor(now, PILOT_INTERVAL);
    const decided = (st: number) => !!this.ctx.db.get('SELECT 1 FROM pilot_decisions WHERE source = ? AND slug = ?', [this.source, updownSlug(asset as UpDownAsset, PILOT_INTERVAL, st)]);
    if (now >= start + PILOT_WINDOW - decisionSeconds || decided(start)) start += PILOT_WINDOW;
    return start;
  }

  /** Guarda la configuración. Moneda, % y momento rigen desde la primera ventana que aún no ha llegado a su decisión. */
  setConfig(patch: Partial<Pick<PilotConfig, 'enabled' | 'asset' | 'percent' | 'decision_seconds' | 'no_seller' | 'strategy' | 'min_edge_pts' | 'max_price'>>) {
    const cur = this.config();
    const next = { ...cur, ...patch };
    validatePilotConfig(next);
    const now = this.ctx.provider.nowSec();
    if (next.no_seller !== 'assume' && next.no_seller !== 'wait') throw new ValidationError('Opción «si nadie vende» no válida.');
    const changed = next.asset !== cur.asset || next.percent !== cur.percent || next.decision_seconds !== cur.decision_seconds || next.no_seller !== cur.no_seller || next.strategy !== cur.strategy || next.min_edge_pts !== cur.min_edge_pts || next.max_price !== cur.max_price || (next.enabled && !cur.enabled);
    if (changed) next.effective_from_utc = iso(this.firstOpenWindow(next.asset, next.decision_seconds, now));
    next.updated_at_utc = nowIso(this.ctx);
    this.ctx.db.run('INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)', [SETTINGS_KEY, JSON.stringify(next)]);
    const from = Date.parse(next.effective_from_utc) / 1000;
    return { config: next, applies_from: { start_utc: next.effective_from_utc, end_utc: iso(from + PILOT_WINDOW), label: `${hhmm(from)}–${hhmm(from + PILOT_WINDOW)} UTC` } };
  }

  /** Próxima decisión pendiente con la configuración actual. */
  nextDecision(cfg = this.config(), now = this.ctx.provider.nowSec()) {
    let start = Math.max(windowStartFor(now, PILOT_INTERVAL), Date.parse(cfg.effective_from_utc) / 1000);
    const early = cfg.strategy === 'pronostico';
    for (let i = 0; i < 3; i++) {
      const at = early ? start + PILOT_FORECAST_FROM : start + PILOT_WINDOW - cfg.decision_seconds;
      const deadline = early ? start + PILOT_WINDOW - PILOT_CLOSE_MARGIN : Math.min(at + PILOT_GRACE_SECONDS, start + PILOT_WINDOW - PILOT_CLOSE_MARGIN);
      const done = this.ctx.db.get('SELECT 1 FROM pilot_decisions WHERE source = ? AND slug = ?', [this.source, updownSlug(cfg.asset, PILOT_INTERVAL, start)]);
      if (!done && now <= deadline) return { window_start_sec: start, window_end_sec: start + PILOT_WINDOW, decision_sec: at, deadline_sec: deadline, slug: updownSlug(cfg.asset, PILOT_INTERVAL, start) };
      start += PILOT_WINDOW;
    }
    return null;
  }

  /** Un paso del programador (cada ~5 s). Idempotente. */
  async tick(): Promise<{ decided: number; bought: number; synced: number; error?: string }> {
    if (this.busy) return { decided: 0, bought: 0, synced: 0 };
    this.busy = true;
    try {
      let decided = 0;
      let bought = 0;
      const cfg = this.config();
      if (cfg.enabled) {
        const r = await this.maybeDecide(cfg);
        if (r) {
          decided++;
          if (r === 'compra') bought++;
        }
      }
      const synced = this.sync();
      return { decided, bought, synced };
    } catch (e) {
      this.lastError = { at_utc: nowIso(this.ctx), message: (e as Error).message };
      this.ctx.log('warn', `piloto: ${(e as Error).message}`);
      return { decided: 0, bought: 0, synced: 0, error: (e as Error).message };
    } finally {
      this.busy = false;
    }
  }

  private async maybeDecide(cfg: PilotConfig): Promise<'compra' | 'sin_compra' | null> {
    const now = this.ctx.provider.nowSec();
    const start = windowStartFor(now, PILOT_INTERVAL);
    if (start < Date.parse(cfg.effective_from_utc) / 1000) return null;
    const end = start + PILOT_WINDOW;
    const early = cfg.strategy === 'pronostico';
    const scheduled = early ? start + PILOT_FORECAST_FROM : end - cfg.decision_seconds;
    const slug = updownSlug(cfg.asset, PILOT_INTERVAL, start);
    const waiting = this.waiting.get(slug);
    // Empieza a la hora programada (con tolerancia si POLY estaba ocupado); una vez empezado, sigue
    // intentando cada paso hasta PILOT_CLOSE_MARGIN s antes del cierre. En modo pronóstico vigila toda la ventana.
    if (now < scheduled) return null;
    if (!early && !waiting && now > Math.min(scheduled + PILOT_GRACE_SECONDS, end - PILOT_CLOSE_MARGIN)) return null;
    if (early && now > end - PILOT_CLOSE_MARGIN) return null;
    if (this.ctx.db.get('SELECT 1 FROM pilot_decisions WHERE source = ? AND slug = ?', [this.source, slug])) {
      this.waiting.delete(slug);
      return null;
    }
    const hardDeadline = end - PILOT_CLOSE_MARGIN;
    const w0: PilotWaiting = waiting ?? { first_try_sec: now, tries: 0, reason: '', row: null };
    w0.tries++;
    const lastChance = now + 5 > hardDeadline;
    const triesTxt = () => (w0.tries > 1 ? ` Lo intentó ${w0.tries} veces entre las ${hms(w0.first_try_sec)} y las ${hms(now)} UTC.` : '');

    const base = this.baseRow(cfg, slug, start, end, scheduled, now);
    let e: Awaited<ReturnType<ForwardTester['evaluateWindow']>>;
    try {
      e = await this.forward.evaluateWindow(slug, cfg.asset, start, now);
    } catch (err) {
      const msg = (err as Error).message;
      if (!lastChance && this.ctx.provider.nowSec() + 5 <= hardDeadline) {
        this.waiting.set(slug, { ...w0, reason: `falló la consulta de datos (${msg})` });
        return null; // se reintenta en el próximo paso
      }
      this.waiting.delete(slug);
      this.insert({ ...(w0.row ?? base), decided_at_utc: nowIso(this.ctx), status: 'sin_compra', reason: `Intento sin compra: no se pudieron obtener los datos de la ventana (${msg}).${triesTxt()}`, error: msg });
      return 'sin_compra';
    }
    const t = this.ctx.provider.nowSec();
    const o = e.output;
    let side: 'Up' | 'Down' = o.p_up >= 0.5 ? 'Up' : 'Down';
    let book = side === 'Up' ? e.bookUp : e.bookDown;
    let quote = side === 'Up' ? e.up : e.down;
    const rate = new Decimal(e.p.fee_rate);
    let sideReason = o.p_up === 0.5
      ? 'Empate exacto (50 %): por regla fija elige SUBE (Up).'
      : `POLY estima ${pct(o.p_up)} de que SUBA y ${pct(o.p_down)} de que BAJE: elige ${side === 'Up' ? 'SUBE (Up)' : 'BAJA (Down)'}, el lado más probable.`;
    const rec = e.recommendation;
    const edgeMode = cfg.strategy === 'ventaja' || early;
    // Modo pronóstico: la probabilidad es la del Pronóstico 5 min (POLY mezclado con el mercado), no la del modelo base.
    let fc: Awaited<ReturnType<NonNullable<PilotService['forecast']>>> = null;
    if (early && this.forecast) {
      try { fc = await this.forecast(cfg.asset, start, now); } catch { fc = null; }
    }
    const probUp = fc ? fc.p_up : o.p_up;
    let recNote = edgeMode ? '' : rec.action === 'none'
      ? ' El análisis de ventaja decía NO OPERAR; el piloto de prueba compra igualmente el lado más probable.'
      : rec.action === (side === 'Up' ? 'up' : 'down') ? ' El análisis de ventaja también decía OPERAR este lado.' : ' El análisis de ventaja prefería el otro lado; el piloto sigue la dirección más probable.';
    const acct = this.paper.account();
    const balance = new Decimal(acct.balance);
    const pctBudget = pilotBudget(balance, cfg.percent);
    // Si el % da menos que el mínimo pero hay saldo, se usa el mínimo (como haría Polymarket con la compra más pequeña posible).
    const raisedToMin = pctBudget.lt(PILOT_MIN_ORDER) && balance.gte(PILOT_MIN_ORDER);
    const budget = raisedToMin ? PILOT_MIN_ORDER : pctBudget;
    /** Modo «ventaja»: evalúa los dos lados al precio REAL recorriendo el libro con este importe (comisión incluida). */
    let noEdgeWhy: string | null = null;
    if (edgeMode) {
      // Con noticias fuertes se pide el doble de ventaja; durante un evento del calendario, no se compra.
      const minEdge = new Decimal(cfg.min_edge_pts).div(100).mul(fc?.news ? 2 : 1);
      const cap = new Decimal(cfg.max_price);
      const cands = (['Up', 'Down'] as const).map((sd) => {
        const bk = sd === 'Up' ? e.bookUp : e.bookDown;
        const prob = sd === 'Up' ? probUp : 1 - probUp;
        if (!bk?.asks.length) return { sd, prob, ok: false, edge: null as Decimal | null, avg: null as Decimal | null, why: `nadie vendía ${sd}` };
        const { fill, cost } = fitToBudget(bk.asks, budget, rate);
        if (fill.shares.lte(0)) return { sd, prob, ok: false, edge: null, avg: null, why: `las ofertas de ${sd} no alcanzaban` };
        const perShare = cost.div(fill.shares);
        const edge = new Decimal(prob).minus(perShare);
        const ok = edge.gte(minEdge) && fill.avg_price.lte(cap);
        return { sd, prob, ok, edge, avg: fill.avg_price, why: '' };
      });
      const qual = cands.filter((c) => c.ok).sort((a, b) => b.edge!.cmp(a.edge!));
      const desc = (c: (typeof cands)[number]) => c.edge === null ? c.why : `${c.sd}: POLY ${pct(c.prob)} contra ${es(c.avg!, 3)} de precio medio → ventaja ${es(c.edge.mul(100), 1)} puntos${c.avg!.gt(cap) ? ` (precio sobre el tope ${es(cap, 2)})` : ''}`;
      if (fc?.calendar) {
        noEdgeWhy = 'evento económico en curso (calendario): el pronóstico no compra en esos minutos';
        sideReason = `Pronóstico 5 min: ${fc.text}. Evento económico en curso: no compra.`;
      } else if (qual.length) {
        const c = qual[0]!;
        side = c.sd;
        book = side === 'Up' ? e.bookUp : e.bookDown;
        quote = side === 'Up' ? e.up : e.down;
        sideReason = `${fc ? `Pronóstico 5 min: ${fc.text}. ` : ''}Con ventaja: ${desc(c)} ≥ ${minEdge.mul(100).toFixed(0)} puntos mínimos.`;
        recNote = early ? ' Estrategia «pronóstico 5 min» (compra temprana).' : ' Estrategia «sólo con ventaja».';
      } else {
        noEdgeWhy = `sin ventaja suficiente (mínimo ${minEdge.mul(100).toFixed(0)} puntos, tope ${es(cap, 2)}): ${cands.map(desc).join('; ')}`;
        sideReason = `${fc ? `Pronóstico 5 min: ${fc.text}. ` : ''}Sin ventaja: ${cands.map(desc).join('; ')}.`;
      }
    }
    const decided: PilotDecision = {
      ...base,
      decided_at_utc: iso(t),
      seconds_before_close: end - t,
      market_id: e.w.market_id,
      balance_before: balance.toFixed(2),
      requested_amount: budget.toFixed(2),
      fee_rate: rate.toFixed(),
      best_ask: quote?.ask ?? null,
      book_levels: book ? JSON.stringify(book.asks.slice(0, 10)) : null,
      p_up: probUp,
      p_down: 1 - probUp,
      side,
      side_reason: sideReason,
      analyzer_action: rec.action,
      analyzer_reason: rec.reason,
      analyzer_ev: rec.best_ev ?? null,
      market_p_up: e.p.market_p_up ?? null,
      price_to_beat: e.w.price_to_beat ?? null,
      price_used: e.p.price_used ?? null,
      ptb_source: e.p.ptb_source ?? null,
      model_version: o.model_version ?? UPDOWN_MODEL_VERSION,
    };
    const noBuy = (reason: string, error: string | null = null) => {
      this.waiting.delete(slug);
      this.insert({ ...decided, status: 'sin_compra', reason: `Intento sin compra: ${reason}${triesTxt()}${recNote}`, error });
      return 'sin_compra' as const;
    };
    /** Sin vendedor (o sin nada comprable): con `assume`, compra a precio supuesto; con `wait`, reintenta hasta el cierre. */
    const waitOrGiveUp = (why: string): 'compra' | 'sin_compra' | null => {
      if (cfg.no_seller === 'assume') return buy('supuesto', why);
      if (!lastChance && this.ctx.provider.nowSec() + 5 <= hardDeadline) {
        this.waiting.set(slug, { ...w0, reason: why, row: decided });
        return null;
      }
      return noBuy(`${why} y siguió así hasta ${PILOT_CLOSE_MARGIN} s antes del cierre. En Polymarket real tampoco se habría podido comprar.`);
    };
    if (t > end - 5) return noBuy('los datos llegaron cuando la ventana ya estaba cerrando.');
    if (noEdgeWhy) {
      // Sigue mirando cada paso hasta 10 s antes del cierre: compra en el primer momento con ventaja.
      if (!lastChance && this.ctx.provider.nowSec() + 5 <= hardDeadline) {
        this.waiting.set(slug, { ...w0, reason: noEdgeWhy, row: decided });
        return null;
      }
      return noBuy(`${noEdgeWhy}. Siguió mirando hasta ${PILOT_CLOSE_MARGIN} s antes del cierre y la ventaja no apareció: no compra (es lo correcto si el precio ya descuenta lo que ve POLY).`);
    }
    // El mínimo se aplica al importe decidido (saldo × %), no a lo que queda tras restar la comisión.
    const budgetTxt = raisedToMin ? `${usd(budget)} (el ${cfg.percent} % de ${usd(balance)} eran ${usd(pctBudget)}; se usa el mínimo de ${usd(PILOT_MIN_ORDER)})` : `${cfg.percent} % de ${usd(balance)}`;
    /** Registra la compra: con el libro real o, si nadie vendía, a precio supuesto (marcado). */
    const buy = (mode: 'libro' | 'supuesto', why?: string): 'compra' | 'sin_compra' => {
      const ap = mode === 'supuesto' ? assumedPrice(book?.bids[0]?.price) : null;
      const asks = ap ? [{ price: ap.toFixed(), size: '1000000000' }] : book!.asks;
      const { fill, cost } = fitToBudget(asks, budget, rate);
      if (fill.shares.lte(0)) return noBuy(`no se pudo calcular ninguna participación con ${usd(budget)}.`);
      if (cost.gt(balance)) return noBuy(`saldo insuficiente: hacían falta ${usd(cost)} y había ${usd(balance)}.`);
      this.waiting.delete(slug);
      const fee = round5(fill.fee_raw);
      const fillMode = ap ? 'supuesto' : fill.filled_fully ? 'libro' : 'parcial';
      const late = w0.tries > 1 ? ` Compró al intento ${w0.tries} (a ${end - t} s del cierre): antes ${w0.reason}.` : '';
      const what = `${side === 'Up' ? 'SUBE (Up)' : 'BAJA (Down)'}: ${es(fill.shares, 2)} participaciones a ${es(fill.avg_price, 3)} de media, coste ${usd(cost)} (comisión ${es(fee, 4)}) = ${budgetTxt}.`;
      const reason = ap
        ? `Compró ${what} PRECIO SUPUESTO: ${why}, así que se simula la compra al peor precio razonable (${es(ap, 3)}). En Polymarket real no se habría podido comprar en ese momento.${recNote}`
        : `Compró ${what}` + (fillMode === 'parcial' ? ` Compra parcial: el libro sólo tenía ofertas por ${usd(cost)} de los ${usd(budget)} previstos.` : '') + late + recNote;
      const id = this.ctx.newId();
      this.ctx.db.tx(() => {
        const posId = this.paper.openNoTx(e.w, side, e.tokens[side === 'Up' ? 'up' : 'down'], fill.stake_filled, fill, rate.toFixed(),
          { origin: 'poly-auto', p_up: probUp, label: 'Piloto', note: ap ? `Precio supuesto ${ap.toFixed()} (nadie vendía).` : undefined });
        this.insertNoTx({
          ...decided, id, status: 'abierta', reason, error: null, position_id: posId, fill_mode: fillMode,
          used_amount: cost.toDecimalPlaces(6).toFixed(), stake_filled: fill.stake_filled.toDecimalPlaces(6).toFixed(), fee: fee.toFixed(),
          shares: fill.shares.toDecimalPlaces(6).toFixed(), avg_price: fill.avg_price.toDecimalPlaces(6).toFixed(),
        });
      });
      this.ctx.db.saveNow();
      return 'compra';
    };
    if (budget.lt(PILOT_MIN_ORDER)) return noBuy(`el saldo disponible (${usd(balance)}) es menor que el mínimo de ${usd(PILOT_MIN_ORDER)} por compra. Añade fondos ficticios o fija un capital nuevo.`);
    if (!book?.asks.length) return waitOrGiveUp(`nadie vendía ${side} (el libro no tenía ofertas de venta)`);
    const probe = fitToBudget(book.asks, budget, rate);
    if (probe.fill.shares.lte(0)) return waitOrGiveUp(`las ofertas de venta de ${side} no alcanzaban para comprar nada`);
    return buy('libro');
  }

  private baseRow(cfg: PilotConfig, slug: string, start: number, end: number, scheduled: number, now: number): PilotDecision {
    return {
      id: this.ctx.newId(), source: this.source, data_mode: this.dataMode, asset: cfg.asset, interval: PILOT_INTERVAL, window_seconds: PILOT_WINDOW, slug, market_id: null,
      window_start_utc: iso(start), window_end_utc: iso(end), scheduled_decision_utc: iso(scheduled), decided_at_utc: iso(now), seconds_before_close: end - now,
      config: JSON.stringify(cfg), fill_mode: null, balance_before: null, percent: cfg.percent, requested_amount: null, used_amount: null, stake_filled: null, fee: null, fee_rate: null,
      shares: null, avg_price: null, best_ask: null, book_levels: null, p_up: null, p_down: null, side: null, side_reason: '', analyzer_action: null, analyzer_reason: null,
      analyzer_ev: null, market_p_up: null, price_to_beat: null, price_used: null, ptb_source: null, model_version: null, position_id: null, status: 'sin_compra', reason: '',
      error: null, winner: null, payout: null, pnl: null, resolved_at_utc: null, last_check_utc: null, check_count: 0,
    };
  }

  private static COLS: (keyof PilotDecision)[] = ['id', 'source', 'data_mode', 'asset', 'interval', 'window_seconds', 'slug', 'market_id', 'window_start_utc', 'window_end_utc',
    'scheduled_decision_utc', 'decided_at_utc', 'seconds_before_close', 'config', 'balance_before', 'percent', 'requested_amount', 'used_amount', 'stake_filled', 'fee',
    'fee_rate', 'shares', 'avg_price', 'best_ask', 'book_levels', 'p_up', 'p_down', 'side', 'side_reason', 'analyzer_action', 'analyzer_reason', 'analyzer_ev',
    'market_p_up', 'price_to_beat', 'price_used', 'ptb_source', 'model_version', 'position_id', 'fill_mode', 'status', 'reason', 'error', 'winner', 'payout', 'pnl',
    'resolved_at_utc', 'last_check_utc', 'check_count'];

  private insertNoTx(r: PilotDecision) {
    const cols = PilotService.COLS;
    this.ctx.db.raw.run(`INSERT INTO pilot_decisions(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => (r[c] ?? null) as string | number | null));
  }

  private insert(r: PilotDecision) {
    this.ctx.db.tx(() => this.insertNoTx(r));
    this.ctx.db.saveNow(); // la decisión debe sobrevivir a un cierre inmediato: así no se repite al reabrir
  }

  /** Copia al registro del piloto el estado de su posición en la cuenta ficticia (liquidada por PaperService.settle). */
  sync(): number {
    const rows = this.ctx.db.all<{ id: string; position_id: string; side: string; last_check_utc: string | null; window_end_utc: string; pstatus: string; payout: string | null; pnl: string | null; closed: string | null }>(
      `SELECT d.id, d.position_id, d.side, d.last_check_utc, d.window_end_utc, p.status AS pstatus, p.payout, p.pnl, p.closed_at_utc AS closed
         FROM pilot_decisions d JOIN paper_positions p ON p.id = d.position_id
        WHERE d.source = ? AND d.status = 'abierta'`, [this.source]);
    let n = 0;
    for (const r of rows) {
      if (r.pstatus === 'ganada' || r.pstatus === 'perdida' || r.pstatus === 'vendida') {
        const winner = r.pstatus === 'vendida' ? null : r.pstatus === 'ganada' ? r.side : r.side === 'Up' ? 'Down' : 'Up';
        this.ctx.db.run('UPDATE pilot_decisions SET status = ?, winner = ?, payout = ?, pnl = ?, resolved_at_utc = ?, last_check_utc = ?, check_count = check_count + 1 WHERE id = ?',
          [r.pstatus, winner, r.payout, r.pnl, r.closed, nowIso(this.ctx), r.id]);
        n++;
      } else {
        const lc = this.paper.lastCheckSec(r.position_id);
        if (lc && (!r.last_check_utc || iso(lc) > r.last_check_utc)) this.ctx.db.run('UPDATE pilot_decisions SET last_check_utc = ?, check_count = check_count + 1 WHERE id = ?', [iso(lc), r.id]);
      }
    }
    return n;
  }

  displayState(r: Pick<PilotDecision, 'status' | 'window_end_utc'>, now = this.ctx.provider.nowSec()): PilotDisplayState {
    if (r.status !== 'abierta') return r.status === 'sin_resolucion' ? 'sin_resolucion' : r.status;
    const end = Date.parse(r.window_end_utc) / 1000;
    if (now < end) return 'esperando_cierre';
    return now - end > 10 * 60 ? 'sin_resolucion' : 'esperando_resultado';
  }

  history(opts: { limit?: number; all_sources?: boolean } = {}): PilotRow[] {
    const now = this.ctx.provider.nowSec();
    const rows = opts.all_sources
      ? this.ctx.db.all<PilotDecision>('SELECT * FROM pilot_decisions ORDER BY window_start_utc DESC LIMIT ?', [opts.limit ?? 100000])
      : this.ctx.db.all<PilotDecision>('SELECT * FROM pilot_decisions WHERE source = ? ORDER BY window_start_utc DESC LIMIT ?', [this.source, opts.limit ?? 50]);
    return rows.map((r) => ({ ...r, display_state: this.displayState(r, now) }));
  }

  /** Estado para la pantalla: configuración, próxima decisión, ventana actual, último resultado. */
  status() {
    const cfg = this.config();
    const now = this.ctx.provider.nowSec();
    const start = windowStartFor(now, PILOT_INTERVAL);
    const current = this.ctx.db.get<PilotDecision>('SELECT * FROM pilot_decisions WHERE source = ? AND slug = ?', [this.source, updownSlug(cfg.asset, PILOT_INTERVAL, start)]);
    const last = this.history({ limit: 1 })[0] ?? null;
    const open = this.history({ limit: 20 }).filter((r) => r.status === 'abierta');
    const from = Date.parse(cfg.effective_from_utc) / 1000;
    return {
      config: cfg,
      asset_name: ASSET_NAME[cfg.asset],
      limits: { min_seconds: PILOT_MIN_SECONDS, max_seconds: PILOT_MAX_SECONDS, min_percent: 1, max_percent: 100, min_order: PILOT_MIN_ORDER.toFixed(2), window_seconds: PILOT_WINDOW },
      data_mode: this.dataMode,
      source: this.source,
      now_sec: now,
      window: { start_sec: start, end_sec: start + PILOT_WINDOW, slug: updownSlug(cfg.asset, PILOT_INTERVAL, start) },
      applies_from: { start_sec: from, label: `${hhmm(from)}–${hhmm(from + PILOT_WINDOW)} UTC`, future: from > start },
      next: cfg.enabled ? this.nextDecision(cfg, now) : null,
      current: current ? { ...current, display_state: this.displayState(current, now) } : null,
      last,
      open,
      pending_retry: (() => {
        const w = this.waiting.get(updownSlug(cfg.asset, PILOT_INTERVAL, start));
        return w ? { tries: w.tries, reason: w.reason, since_sec: w.first_try_sec, side: w.row?.side ?? null, p_up: w.row?.p_up ?? null } : null;
      })(),
      last_error: this.lastError,
      budget_now: pilotBudget(this.paper.account().balance, cfg.percent).toFixed(2),
      notice: this.notice(),
      counts: this.counts(),
    };
  }

  /** Totales de la fuente activa desde el último reinicio de la cuenta. */
  counts() {
    const since = this.paper.account().reset_at_utc;
    const r = this.ctx.db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM pilot_decisions WHERE source = ? AND decided_at_utc >= ? GROUP BY status', [this.source, since]);
    const by = Object.fromEntries(r.map((x) => [x.status, Number(x.n)]));
    const bought = (by.abierta ?? 0) + (by.ganada ?? 0) + (by.perdida ?? 0) + (by.vendida ?? 0) + (by.sin_resolucion ?? 0);
    const assumed = Number(this.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM pilot_decisions WHERE source = ? AND decided_at_utc >= ? AND fill_mode = 'supuesto'", [this.source, since])?.n ?? 0);
    return { bought, no_buy: by.sin_compra ?? 0, won: by.ganada ?? 0, lost: by.perdida ?? 0, open: by.abierta ?? 0, assumed };
  }

  /** Exportación del historial de la fuente activa (simulado y real nunca se mezclan en un archivo). */
  exportRows(): PilotRow[] {
    const now = this.ctx.provider.nowSec();
    return this.ctx.db.all<PilotDecision>('SELECT * FROM pilot_decisions WHERE source = ? ORDER BY window_start_utc', [this.source]).map((r) => ({ ...r, display_state: this.displayState(r, now) }));
  }

  exportCsv(): string {
    const rows = this.exportRows();
    const cols = [...PilotService.COLS, 'display_state'] as (keyof PilotRow)[];
    const esc = (v: unknown) => {
      if (v === null || v === undefined) return '';
      const s2 = String(v);
      return /[",\n\r;]/.test(s2) ? `"${s2.replace(/"/g, '""')}"` : s2;
    };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n') + '\r\n';
  }

  exportJson(appVersion: string) {
    return { format: 'poly-pilot-history', version: 1, app_version: appVersion, source: this.source, data_mode: this.dataMode, exported_at_utc: nowIso(this.ctx), rows: this.exportRows() };
  }
}
