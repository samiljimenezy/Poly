import { computeAnalysis, exitScenarios, probabilitySensitivity, sizeSweep, ValidationError, bookDiagnostics, type AnalysisParams } from '../analytics/engine';
import { assertTransition, calibration, settleExit, settleResolution, type Resolution } from '../domain/journal';
import type { AnalysisResult, OutcomeQuote, PricingBasis, TradeState } from '../shared/contracts';
import { nowIso, type ServiceContext } from './context';
import type { MarketService } from './markets';

export interface AnalyzeRequest {
  market_id: string;
  outcome_token_id: string;
  basis: PricingBasis;
  stake: string;
  user_probability: string;
  manual_price?: string;
  slippage?: string;
  fee_assumption?: string;
}

export interface SaveAnalysisRequest extends AnalyzeRequest {
  thesis: string;
  assumptions: string;
  create_trade: boolean;
}

export class JournalService {
  constructor(private ctx: ServiceContext, private markets: MarketService) {}

  private params(req: AnalyzeRequest): { params: AnalysisParams; view: NonNullable<ReturnType<MarketService['lastViews']['get']>>; outcome: OutcomeQuote } {
    const view = this.markets.lastViews.get(req.market_id);
    if (!view) throw new ValidationError('Abre primero la ficha del mercado para obtener cotizaciones actuales.');
    const outcome = view.detail.outcomes.find((o) => o.outcome_token_id === req.outcome_token_id && o.outcome_token_id !== '');
    if (!outcome) throw new ValidationError('El resultado seleccionado no pertenece a este mercado (o su token no es fiable).');
    const book = view.books.find((b) => b.token_id === req.outcome_token_id);
    return {
      view,
      outcome,
      params: {
        basis: req.basis,
        stake: req.stake,
        user_probability: req.user_probability,
        quote: { ask: outcome.ask, bid: outcome.bid, mid: outcome.mid, last: outcome.last, indicative: outcome.indicative_price },
        asks: book?.asks,
        manual_price: req.manual_price,
        slippage: req.slippage,
        fee: view.detail.fee,
        fee_assumption: req.fee_assumption,
      },
    };
  }

  analyze(req: AnalyzeRequest) {
    const { params, view, outcome } = this.params(req);
    const result = computeAnalysis(params);
    const diag = bookDiagnostics(outcome.bid, outcome.ask);
    const stakes = ['10', '50', '100', '250', '500', '1000', '5000'];
    const scenarios = result.shares && result.total_cost
      ? {
          size: sizeSweep(params, stakes),
          exit: exitScenarios(result.shares, result.total_cost, result.fee_status === 'unknown' ? '0' : (view.detail.fee.status === 'verified' ? view.detail.fee.rate ?? '0' : req.fee_assumption ?? '0'), ['0.05', '0.15', '0.25', '0.35', '0.45', '0.55', '0.65', '0.75', '0.85', '0.95']),
          probability: probabilitySensitivity(result.shares, result.total_cost, req.user_probability.replace(',', '.')),
        }
      : undefined;
    const age = (Date.now() - Date.parse(view.detail.captured_at_utc)) / 1000;
    const warnings = [...result.warnings, ...diag.warnings];
    if (view.fetch_info.stale) warnings.unshift('Cotizaciones desde caché vencida (sin conexión): pueden no reflejar el mercado actual.');
    if (age > 300) warnings.unshift(`Datos capturados hace ${Math.round(age / 60)} min: actualiza la ficha antes de decidir.`);
    if (view.detail.source === 'fixture-simulado') warnings.unshift('DATOS SIMULADOS: no corresponden a ningún mercado real.');
    return {
      result: { ...result, warnings },
      market_price_note: 'El precio de mercado es una probabilidad implícita APROXIMADA (incluye spread, comisiones y sesgos); no equivale a la probabilidad verdadera.',
      quote: { bid: outcome.bid, ask: outcome.ask, mid: outcome.mid, indicative: outcome.indicative_price, spread: diag.spread, depth: outcome.available_depth },
      captured_at_utc: view.detail.captured_at_utc,
      source: view.detail.source,
      fee: view.detail.fee,
      scenarios,
    };
  }

  save(req: SaveAnalysisRequest) {
    const a = this.analyze(req);
    const { view, outcome } = this.params(req);
    if (!a.result.shares) throw new ValidationError('No se puede guardar un análisis sin participaciones calculadas.');
    const now = nowIso(this.ctx);
    const snapId = this.ctx.newId();
    const analysisId = this.ctx.newId();
    const rules = view.rules_snapshot;
    const input = {
      snapshot_id: snapId, market_id: req.market_id, selected_outcome_token_id: req.outcome_token_id, selected_outcome_label: outcome.outcome_label,
      user_probability: req.user_probability.replace(',', '.'), hypothetical_stake: req.stake.replace(',', '.'), pricing_basis: req.basis, manual_price: req.manual_price,
      fee_assumption: req.fee_assumption, slippage_assumption: req.slippage, thesis: req.thesis, assumptions: req.assumptions, created_at_utc: now,
    };
    const result: AnalysisResult = { ...a.result, input_id: analysisId };
    this.ctx.db.tx(() => {
      this.ctx.db.raw.run('INSERT INTO market_snapshots(snapshot_id, market_id, captured_at_utc, source, payload) VALUES (?,?,?,?,?)', [
        snapId, req.market_id, view.detail.captured_at_utc, view.detail.source, JSON.stringify({ detail: view.detail, books: view.books.filter((b) => b.token_id === req.outcome_token_id) }),
      ]);
      this.ctx.db.raw.run(`INSERT INTO analyses(id, market_id, event_id, question, outcome_token_id, outcome_label, market_snapshot_id, rules_snapshot_id, user_probability, stake, effective_price, input, result, thesis, assumptions, data_source, created_at_utc)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
        analysisId, req.market_id, view.detail.event_id, view.detail.question, req.outcome_token_id, outcome.outcome_label, snapId, rules?.id ?? null,
        input.user_probability, a.result.stake_filled ?? input.hypothetical_stake, a.result.effective_price ?? null, JSON.stringify(input), JSON.stringify(result), req.thesis, req.assumptions, view.detail.source, now,
      ]);
      if (req.create_trade) {
        this.ctx.db.raw.run(`INSERT INTO paper_trades(id, analysis_id, market_id, outcome_token_id, outcome_label, state, created_at_utc, updated_at_utc) VALUES (?,?,?,?,?,'propuesta',?,?)`, [
          this.ctx.newId(), analysisId, req.market_id, req.outcome_token_id, outcome.outcome_label, now, now,
        ]);
      }
    });
    return { id: analysisId };
  }

  listAnalyses(limit = 200) {
    const rows = this.ctx.db.all<Record<string, string | null>>('SELECT a.*, r.content_hash AS rules_hash FROM analyses a LEFT JOIN rules_snapshots r ON r.id = a.rules_snapshot_id ORDER BY a.created_at_utc DESC LIMIT ?', [limit]);
    return rows.map((r) => {
      const latest = this.markets.latestRules(String(r.market_id));
      const res = this.ctx.db.get<{ kind: string; winner_token_id: string | null }>('SELECT kind, winner_token_id FROM resolutions WHERE market_id = ?', [String(r.market_id)]);
      return {
        id: r.id, market_id: r.market_id, question: r.question, outcome_label: r.outcome_label, outcome_token_id: r.outcome_token_id,
        user_probability: r.user_probability, stake: r.stake, effective_price: r.effective_price, thesis: r.thesis, assumptions: r.assumptions,
        data_source: r.data_source, created_at_utc: r.created_at_utc, result: JSON.parse(String(r.result)) as AnalysisResult,
        rules_changed_since: !!(latest && r.rules_hash && latest.content_hash !== r.rules_hash),
        resolution: res ? (res.kind === 'token' ? (res.winner_token_id === r.outcome_token_id ? 'ocurrió' : 'no ocurrió') : res.kind) : null,
      };
    });
  }

  getAnalysis(id: string) {
    const r = this.ctx.db.get<Record<string, string>>('SELECT * FROM analyses WHERE id = ?', [id]);
    if (!r) throw new Error('Análisis no encontrado');
    const snap = this.ctx.db.get<{ payload: string; captured_at_utc: string }>('SELECT payload, captured_at_utc FROM market_snapshots WHERE snapshot_id = ?', [r.market_snapshot_id!]);
    const rules = r.rules_snapshot_id ? this.ctx.db.get('SELECT * FROM rules_snapshots WHERE id = ?', [r.rules_snapshot_id]) : null;
    return { ...r, input: JSON.parse(r.input!), result: JSON.parse(r.result!), market_snapshot: snap ? { captured_at_utc: snap.captured_at_utc, ...JSON.parse(snap.payload) } : null, rules_snapshot: rules };
  }

  // ---- Paper trading ----
  listTrades() {
    return this.ctx.db.all('SELECT t.*, a.question, a.user_probability, a.created_at_utc AS analysis_at FROM paper_trades t JOIN analyses a ON a.id = t.analysis_id ORDER BY t.updated_at_utc DESC');
  }

  private trade(id: string) {
    const t = this.ctx.db.get<Record<string, string | null>>('SELECT * FROM paper_trades WHERE id = ?', [id]);
    if (!t) throw new ValidationError('Operación simulada no encontrada');
    return t;
  }

  /** propuesta → simulada: registra la entrada con los números del análisis (no al último precio negociado). */
  simulateEntry(id: string) {
    const t = this.trade(id);
    assertTransition(t.state as TradeState, 'simulada');
    const a = this.getAnalysis(String(t.analysis_id));
    const res = a.result as AnalysisResult;
    if (!res.shares || !res.total_cost || !res.effective_price) throw new ValidationError('El análisis no tiene números de entrada.');
    const now = nowIso(this.ctx);
    this.ctx.db.run(`UPDATE paper_trades SET state='simulada', entry_price=?, shares=?, entry_fee=?, entry_cost=?, entered_at_utc=?, updated_at_utc=? WHERE id=?`, [
      res.effective_price, res.shares, res.fee ?? '0', res.total_cost, now, now, id,
    ]);
  }

  closeTrade(id: string, exitPrice: string, feeRate: string) {
    const t = this.trade(id);
    assertTransition(t.state as TradeState, 'cerrada');
    const r = settleExit(String(t.shares), String(t.entry_cost), exitPrice.replace(',', '.'), feeRate.replace(',', '.'));
    const now = nowIso(this.ctx);
    this.ctx.db.run(`UPDATE paper_trades SET state='cerrada', exit_price=?, exit_fee=?, exited_at_utc=?, payout=?, pnl=?, updated_at_utc=? WHERE id=?`, [
      exitPrice.replace(',', '.'), r.exit_fee, now, r.payout, r.pnl, now, id,
    ]);
  }

  resolveTrade(id: string, resolution: Resolution) {
    const t = this.trade(id);
    assertTransition(t.state as TradeState, 'resuelta');
    const r = settleResolution(String(t.shares), String(t.entry_cost), resolution);
    const now = nowIso(this.ctx);
    this.ctx.db.tx(() => {
      this.ctx.db.raw.run(`UPDATE paper_trades SET state='resuelta', resolution=?, resolved_at_utc=?, payout=?, pnl=?, updated_at_utc=? WHERE id=?`, [resolution, now, r.payout, r.pnl, now, id]);
      // Registrar la resolución del mercado para calibración (si aún no existe).
      if (!this.ctx.db.get('SELECT 1 FROM resolutions WHERE market_id = ?', [String(t.market_id)])) {
        if (resolution === 'gana') this.ctx.db.raw.run(`INSERT INTO resolutions(market_id, kind, winner_token_id, source, resolved_at_utc, recorded_at_utc) VALUES (?,?,?,?,?,?)`, [String(t.market_id), 'token', String(t.outcome_token_id), 'manual', now, now]);
        else if (resolution === '50-50' || resolution === 'cancelado') this.ctx.db.raw.run(`INSERT INTO resolutions(market_id, kind, winner_token_id, source, resolved_at_utc, recorded_at_utc) VALUES (?,?,NULL,?,?,?)`, [String(t.market_id), resolution, 'manual', now, now]);
        // 'pierde' no identifica el token ganador en mercados multi-resultado: se registra desde la ficha.
      }
    });
  }

  /** Para operaciones simuladas abiertas: consulta la fuente y propone (no aplica) la resolución. */
  async suggestResolutions() {
    const open = this.ctx.db.all<{ id: string; market_id: string; outcome_token_id: string; outcome_label: string; question: string }>(
      `SELECT t.id, t.market_id, t.outcome_token_id, t.outcome_label, a.question FROM paper_trades t JOIN analyses a ON a.id = t.analysis_id WHERE t.state = 'simulada'`);
    const out: { trade_id: string; market_id: string; question: string; outcome_label: string; resolution: 'gana' | 'pierde'; winner_token_id: string; basis: string }[] = [];
    const pending: { trade_id: string; question: string; reason: string }[] = [];
    for (const t of open) {
      try {
        const v = await this.markets.getMarket(t.market_id, true);
        const s = v.detail.suggested_resolution;
        if (!s) { pending.push({ trade_id: t.id, question: t.question, reason: v.detail.status === 'open' ? 'mercado aún abierto' : 'sin resolución 1/0 publicada' }); continue; }
        out.push({ trade_id: t.id, market_id: t.market_id, question: t.question, outcome_label: t.outcome_label, resolution: s.winner_token_id === t.outcome_token_id ? 'gana' : 'pierde', winner_token_id: s.winner_token_id, basis: s.basis });
      } catch (e) {
        pending.push({ trade_id: t.id, question: t.question, reason: (e as Error).message });
      }
    }
    return { suggestions: out, pending };
  }

  /** Aplica resoluciones que el usuario confirmó en la UI. */
  applyResolutions(items: { trade_id: string; market_id: string; winner_token_id: string; resolution: Resolution }[]) {
    for (const it of items) {
      if (!this.ctx.db.get('SELECT 1 FROM resolutions WHERE market_id = ?', [it.market_id])) this.recordMarketResolution(it.market_id, 'token', it.winner_token_id, 'api-confirmada');
      this.resolveTrade(it.trade_id, it.resolution);
    }
    return items.length;
  }

  recordMarketResolution(marketId: string, kind: 'token' | '50-50' | 'cancelado', winnerTokenId: string | undefined, source: 'manual' | 'api-confirmada') {
    if (kind === 'token' && !winnerTokenId) throw new ValidationError('Indica el resultado ganador.');
    const now = nowIso(this.ctx);
    this.ctx.db.run('INSERT OR REPLACE INTO resolutions(market_id, kind, winner_token_id, source, resolved_at_utc, recorded_at_utc) VALUES (?,?,?,?,?,?)', [marketId, kind, kind === 'token' ? winnerTokenId! : null, source, now, now]);
  }

  metrics() {
    const trades = this.ctx.db.all<Record<string, string | null>>('SELECT state, pnl, entry_cost, created_at_utc FROM paper_trades');
    const done = trades.filter((t) => t.state === 'cerrada' || t.state === 'resuelta');
    const pnl = done.reduce((a, t) => a + Number(t.pnl ?? 0), 0);
    const cost = done.reduce((a, t) => a + Number(t.entry_cost ?? 0), 0);
    const byState: Record<string, number> = { propuesta: 0, simulada: 0, cerrada: 0, resuelta: 0 };
    for (const t of trades) byState[String(t.state)] = (byState[String(t.state)] ?? 0) + 1;
    const edges = [-Infinity, -100, -50, -10, 0, 10, 50, 100, Infinity];
    const dist = edges.slice(0, -1).map((lo, i) => ({ from: lo, to: edges[i + 1]!, n: done.filter((t) => Number(t.pnl) >= lo && Number(t.pnl) < edges[i + 1]!).length }));
    const pts = this.ctx.db.all<Record<string, string | null>>(`SELECT a.user_probability, a.effective_price, a.outcome_token_id, r.kind, r.winner_token_id FROM analyses a JOIN resolutions r ON r.market_id = a.market_id WHERE r.kind IN ('token','50-50')`)
      .map((r) => ({ forecast: Number(r.user_probability), market: r.effective_price ? Number(r.effective_price) : null, outcome: r.kind === '50-50' ? 0.5 : r.winner_token_id === r.outcome_token_id ? 1 : 0 }));
    const period = this.ctx.db.get<{ a: string | null; b: string | null; n: number }>('SELECT MIN(created_at_utc) a, MAX(created_at_utc) b, COUNT(*) n FROM analyses');
    return {
      analyses: Number(period?.n ?? 0),
      period: { from: period?.a ?? null, to: period?.b ?? null },
      trades_by_state: byState,
      settled: { n: done.length, pnl: pnl.toFixed(2), cost: cost.toFixed(2), roi: cost > 0 ? pnl / cost : null, hit_rate: done.length ? done.filter((t) => Number(t.pnl) > 0).length / done.length : null },
      distribution: dist,
      calibration: calibration(pts),
    };
  }
}
