import { applyBook, normalizeBook, normalizeEventSummary, normalizeMarketDetail, normalizePriceHistory } from '../connectors/normalize';
import type { EventFilter } from '../connectors/polymarket';
import { diffRules, rulesHash, suggestPassages, verifyPassages, canConfirm, type InterpretationDraft } from '../rules/rules';
import type { EventPage, MarketDetail, OrderBook, PriceHistory, QualityFlag } from '../shared/contracts';
import { Cache, nowIso, type ServiceContext } from './context';

type Raw = Record<string, unknown>;

export interface RulesSnapshotRow {
  id: string;
  market_id: string;
  captured_at_utc: string;
  source_url: string | null;
  text: string;
  resolution_source: string | null;
  clarifications: string;
  content_hash: string;
  source: string;
}

export interface MarketView {
  detail: MarketDetail;
  books: OrderBook[];
  rules_snapshot: RulesSnapshotRow | null;
  rules_changed: boolean;
  rules_diff?: { added: string[]; removed: string[] };
  previous_snapshot_at_utc?: string;
  in_watchlist: boolean;
  notes: { id: string; body: string; created_at_utc: string; updated_at_utc: string }[];
  fetch_info: { from_cache: boolean; stale: boolean; fetched_at_utc: string; expires_at_utc: string; error?: string; book_error?: string };
}

export class MarketService {
  readonly cache: Cache;
  /** Última vista obtenida por mercado: el analizador calcula SIEMPRE con estos datos, no con datos del renderer. */
  readonly lastViews = new Map<string, MarketView>();

  constructor(private ctx: ServiceContext) {
    this.cache = new Cache(ctx);
  }

  async searchEvents(f: EventFilter): Promise<EventPage> {
    const key = `events:${JSON.stringify(f)}`;
    const r = await this.cache.fetch(key, 60, () => this.ctx.provider.listEvents(f));
    return {
      items: r.data.events.map(normalizeEventSummary),
      next_cursor: r.data.next_cursor,
      captured_at_utc: r.fetched_at_utc,
      source: this.ctx.provider.source,
      from_cache: r.from_cache,
      cache_expires_at_utc: r.expires_at_utc,
      ...(r.stale ? { stale: true, error: r.error } : {}),
    } as EventPage;
  }

  async getMarket(marketId: string, force = false): Promise<MarketView> {
    if (force) this.ctx.db.run('DELETE FROM http_cache WHERE key LIKE ?', [`%|market:${marketId}`]);
    const r = await this.cache.fetch(`market:${marketId}`, 30, async () => {
      const m = await this.ctx.provider.getMarket(marketId);
      let clar: Raw[] = [];
      try {
        clar = await this.ctx.provider.getClarifications(marketId);
      } catch (e) {
        this.ctx.log('warn', `Aclaraciones no disponibles para ${marketId}: ${(e as Error).message}`);
      }
      return { m, clar };
    });
    const detail = normalizeMarketDetail(r.data.m as Raw, undefined, r.data.clar as Raw[], r.fetched_at_utc, this.ctx.provider.source);
    const flags = new Set<QualityFlag>(detail.quality_flags);
    if (r.from_cache) flags.add('from_cache');
    if (r.stale) flags.add('stale');

    // Libro por token (siempre que haya tokens). Fallo de libro no impide mostrar la ficha.
    let books: OrderBook[] = [];
    let bookError: string | undefined;
    const tokens = detail.outcomes.map((o) => o.outcome_token_id).filter(Boolean);
    if (tokens.length && detail.status === 'open') {
      try {
        const br = await this.cache.fetch(`books:${tokens.join(',')}`, 10, () => this.ctx.provider.getBooks(tokens));
        books = (br.data as Raw[]).map((b) => normalizeBook(b, String(b.asset_id ?? ''), br.fetched_at_utc, this.ctx.provider.source === 'gamma-api' ? 'clob' : this.ctx.provider.source));
        if (br.stale) flags.add('stale');
      } catch (e) {
        bookError = (e as Error).message;
        flags.add('missing_book');
      }
    }
    detail.outcomes = detail.outcomes.map((o) => applyBook(o, books.find((b) => b.token_id === o.outcome_token_id)));
    if (tokens.length && books.length === 0 && detail.status === 'open') flags.add('missing_book');
    if (books.some((b) => b.bids[0] && b.asks[0] && Number(b.bids[0].price) > Number(b.asks[0].price))) flags.add('crossed_book');

    // Instantánea de reglas: nueva sólo si cambió el contenido.
    let snap: RulesSnapshotRow | null = null;
    let changed = false;
    let diff: MarketView['rules_diff'];
    let prevAt: string | undefined;
    if (detail.description) {
      const content = { text: detail.description, resolution_source: detail.resolution_source, clarifications: detail.clarifications.map((c) => c.content) };
      const hash = rulesHash(content);
      const latest = this.latestRules(marketId);
      if (!latest || latest.content_hash !== hash) {
        const id = this.ctx.newId();
        this.ctx.db.run('INSERT INTO rules_snapshots(id, market_id, captured_at_utc, source_url, text, resolution_source, clarifications, content_hash, source) VALUES (?,?,?,?,?,?,?,?,?)', [
          id, marketId, r.fetched_at_utc, detail.url ?? null, detail.description, detail.resolution_source ?? null, JSON.stringify(content.clarifications), hash, this.ctx.provider.source,
        ]);
        if (latest) {
          changed = true;
          prevAt = latest.captured_at_utc;
          const d = diffRules(latest.text + '\n' + JSON.parse(latest.clarifications).join('\n'), detail.description + '\n' + content.clarifications.join('\n'));
          diff = { added: d.added, removed: d.removed };
          flags.add('rules_changed');
          this.ctx.log('warn', `Reglas cambiaron en mercado ${marketId}`);
        }
      }
      snap = this.latestRules(marketId) ?? null;
      // Cambio detectado en una visita anterior y aún no revisado (hay más de una instantánea y no la vimos antes).
      if (!changed) {
        const two = this.ctx.db.all<RulesSnapshotRow>('SELECT * FROM rules_snapshots WHERE market_id = ? ORDER BY captured_at_utc DESC LIMIT 2', [marketId]);
        if (two.length === 2) {
          prevAt = two[1]!.captured_at_utc;
          const d = diffRules(two[1]!.text, two[0]!.text);
          diff = { added: d.added, removed: d.removed };
        }
      }
    }
    detail.quality_flags = [...flags];
    const view: MarketView = {
      detail,
      books,
      rules_snapshot: snap,
      rules_changed: changed,
      rules_diff: diff,
      previous_snapshot_at_utc: prevAt,
      in_watchlist: !!this.ctx.db.get('SELECT 1 FROM watchlist WHERE market_id = ?', [marketId]),
      notes: this.ctx.db.all('SELECT id, body, created_at_utc, updated_at_utc FROM notes WHERE market_id = ? ORDER BY created_at_utc DESC', [marketId]),
      fetch_info: { from_cache: r.from_cache, stale: r.stale, fetched_at_utc: r.fetched_at_utc, expires_at_utc: r.expires_at_utc, error: r.error, book_error: bookError },
    };
    this.lastViews.set(marketId, view);
    return view;
  }

  latestRules(marketId: string): RulesSnapshotRow | undefined {
    return this.ctx.db.get<RulesSnapshotRow>('SELECT * FROM rules_snapshots WHERE market_id = ? ORDER BY captured_at_utc DESC, rowid DESC LIMIT 1', [marketId]);
  }

  async priceHistory(tokenId: string, interval: '1d' | '1w' | '1m' | 'max'): Promise<PriceHistory> {
    const bucket = { '1d': 300, '1w': 3600, '1m': 14400, max: 43200 }[interval];
    const r = await this.cache.fetch(`hist:${tokenId}:${interval}`, 300, () => this.ctx.provider.getPriceHistory(tokenId, interval, bucket));
    const h = normalizePriceHistory(r.data as Raw);
    return {
      token_id: tokenId,
      interval,
      points: h.points,
      captured_at_utc: r.fetched_at_utc,
      source: this.ctx.provider.source === 'gamma-api' ? 'data-api' : this.ctx.provider.source,
      note: h.points.length < 2 ? 'Histórico insuficiente para este resultado en la fuente.' : r.stale ? 'Histórico desde caché vencida (sin conexión).' : undefined,
    };
  }

  // ---- Watchlist y notas ----
  watchlist() {
    return this.ctx.db.all<{ market_id: string; event_id: string | null; question: string; added_at_utc: string; pinned: number }>('SELECT * FROM watchlist ORDER BY pinned DESC, added_at_utc DESC');
  }

  pinWatch(marketId: string, pinned: boolean) {
    this.ctx.db.run('UPDATE watchlist SET pinned = ? WHERE market_id = ?', [pinned ? 1 : 0, marketId]);
    return pinned;
  }

  toggleWatch(marketId: string, question: string, eventId?: string) {
    if (this.ctx.db.get('SELECT 1 FROM watchlist WHERE market_id = ?', [marketId])) {
      this.ctx.db.run('DELETE FROM watchlist WHERE market_id = ?', [marketId]);
      return false;
    }
    this.ctx.db.run('INSERT INTO watchlist(market_id, event_id, question, added_at_utc) VALUES (?,?,?,?)', [marketId, eventId ?? null, question, nowIso(this.ctx)]);
    return true;
  }

  saveNote(marketId: string, body: string, id?: string) {
    const now = nowIso(this.ctx);
    if (id) {
      this.ctx.db.run('UPDATE notes SET body = ?, updated_at_utc = ? WHERE id = ?', [body, now, id]);
      return id;
    }
    const nid = this.ctx.newId();
    this.ctx.db.run('INSERT INTO notes(id, market_id, body, created_at_utc, updated_at_utc) VALUES (?,?,?,?,?)', [nid, marketId, body, now, now]);
    return nid;
  }

  deleteNote(id: string) {
    this.ctx.db.run('DELETE FROM notes WHERE id = ?', [id]);
  }

  // ---- Reglas ----
  rulesHistory(marketId: string) {
    return this.ctx.db.all<RulesSnapshotRow>('SELECT * FROM rules_snapshots WHERE market_id = ? ORDER BY captured_at_utc DESC', [marketId]);
  }

  interpretations(marketId: string) {
    return this.ctx.db.all('SELECT * FROM rules_interpretations WHERE market_id = ? ORDER BY updated_at_utc DESC', [marketId]).map((r) => ({ ...r, passages: JSON.parse(String(r.passages)) }));
  }

  suggest(snapshotId: string) {
    const s = this.ctx.db.get<RulesSnapshotRow>('SELECT * FROM rules_snapshots WHERE id = ?', [snapshotId]);
    if (!s) throw new Error('Instantánea de reglas no encontrada');
    return { label: 'INTERPRETACIÓN NO VERIFICADA — sugerencia automática por palabras clave; requiere revisión humana.', passages: suggestPassages(s.text) };
  }

  saveInterpretation(snapshotId: string, draft: InterpretationDraft, confirm: boolean, humanReviewed: boolean, id?: string) {
    const s = this.ctx.db.get<RulesSnapshotRow>('SELECT * FROM rules_snapshots WHERE id = ?', [snapshotId]);
    if (!s) throw new Error('Instantánea de reglas no encontrada');
    const source = { text: s.text, resolution_source: s.resolution_source ?? undefined, clarifications: JSON.parse(s.clarifications) as string[] };
    const v = verifyPassages(draft.passages, source);
    if (v.missing.length) throw new Error(`Pasajes que no aparecen literalmente en el texto original: ${v.missing.map((m) => `"${m.slice(0, 60)}"`).join(', ')}`);
    if (confirm) {
      const c = canConfirm(draft, source, humanReviewed);
      if (!c.ok) throw new Error(c.errors.join(' '));
    }
    const now = nowIso(this.ctx);
    const status = confirm ? 'confirmada' : 'borrador';
    const vals = [draft.yes_condition, draft.no_condition, draft.exact_condition, draft.primary_source, draft.close_rule, draft.ambiguities, draft.cancellation, draft.special_cases, JSON.stringify(draft.passages)];
    if (id) {
      this.ctx.db.run(`UPDATE rules_interpretations SET status=?, origin=?, yes_condition=?, no_condition=?, exact_condition=?, primary_source=?, close_rule=?, ambiguities=?, cancellation=?, special_cases=?, passages=?, reviewed_at_utc=?, updated_at_utc=?, rules_snapshot_id=? WHERE id=?`,
        [status, draft.origin, ...vals, confirm ? now : null, now, snapshotId, id]);
      return id;
    }
    const nid = this.ctx.newId();
    this.ctx.db.run(`INSERT INTO rules_interpretations(id, market_id, rules_snapshot_id, origin, status, yes_condition, no_condition, exact_condition, primary_source, close_rule, ambiguities, cancellation, special_cases, passages, reviewed_at_utc, created_at_utc, updated_at_utc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [nid, s.market_id, snapshotId, draft.origin, status, ...vals, confirm ? now : null, now, now]);
    return nid;
  }
}
