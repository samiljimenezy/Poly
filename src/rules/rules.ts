/**
 * Lector de reglas: instantáneas fechadas con hash, detección de cambios, sugerencia automática
 * de pasajes (NO es IA; heurística de palabras clave, siempre "interpretación no verificada")
 * y validación antes de confirmar una interpretación humana.
 */
import crypto from 'node:crypto';

export interface RulesContent {
  text: string;
  resolution_source?: string;
  clarifications: string[];
}

export function rulesHash(c: RulesContent): string {
  const norm = (s: string) => s.replace(/\r\n/g, '\n').trim();
  const payload = JSON.stringify({ t: norm(c.text), r: norm(c.resolution_source ?? ''), c: c.clarifications.map(norm) });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const KEYWORDS: { re: RegExp; reason: string }[] = [
  { re: /\bresolv(e|es|ed|erá|era|ción)|resoluci[oó]n/i, reason: 'condición de resolución' },
  { re: /\b(yes|s[ií])\b/i, reason: 'resultado YES' },
  { re: /\bno\b/i, reason: 'resultado NO' },
  { re: /\b(source|fuente)\b/i, reason: 'fuente primaria' },
  { re: /50\s*[-/]\s*50|cancel|void|anulad/i, reason: 'cancelación / 50-50' },
  { re: /\b(before|after|by|antes|despu[eé]s|deadline|cierre|ET|UTC)\b/i, reason: 'fecha / plazo' },
  { re: /\b(revis|clarif|aclar|ambig)/i, reason: 'ambigüedad / aclaración' },
];

export interface SuggestedPassage {
  text: string;
  reasons: string[];
}

/** Sugiere pasajes relevantes. Resultado marcado SIEMPRE como interpretación no verificada. */
export function suggestPassages(text: string, max = 8): SuggestedPassage[] {
  const out: SuggestedPassage[] = [];
  for (const s of splitSentences(text)) {
    const reasons = KEYWORDS.filter((k) => k.re.test(s)).map((k) => k.reason);
    if (reasons.length) out.push({ text: s, reasons: [...new Set(reasons)] });
    if (out.length >= max) break;
  }
  return out;
}

export interface RulesDiff {
  added: string[];
  removed: string[];
  changed: boolean;
}

export function diffRules(oldText: string, newText: string): RulesDiff {
  const a = new Set(splitSentences(oldText));
  const b = new Set(splitSentences(newText));
  const added = [...b].filter((s) => !a.has(s));
  const removed = [...a].filter((s) => !b.has(s));
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}

export interface InterpretationDraft {
  origin: 'manual' | 'auto';
  yes_condition: string;
  no_condition: string;
  exact_condition: string;
  primary_source: string;
  close_rule: string;
  ambiguities: string;
  cancellation: string;
  special_cases: string;
  passages: string[];
}

/** Comprueba que cada pasaje citado existe literalmente en el texto fuente. */
export function verifyPassages(passages: string[], source: RulesContent): { ok: string[]; missing: string[] } {
  const hay = [source.text, ...(source.clarifications ?? [])].join('\n').replace(/\s+/g, ' ');
  const ok: string[] = [];
  const missing: string[] = [];
  for (const p of passages) {
    const n = p.replace(/\s+/g, ' ').trim();
    if (n && hay.includes(n)) ok.push(p);
    else missing.push(p);
  }
  return { ok, missing };
}

/** Requisitos para marcar una interpretación como confirmada (revisión humana explícita). */
export function canConfirm(d: InterpretationDraft, source: RulesContent, humanReviewed: boolean): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!humanReviewed) errors.push('Falta la confirmación de revisión humana.');
  if (!d.yes_condition.trim()) errors.push('Falta la condición de YES.');
  if (!d.no_condition.trim()) errors.push('Falta la condición de NO.');
  if (!d.primary_source.trim()) errors.push('Falta la fuente primaria (o indicar "no especificada").');
  if (d.passages.length === 0) errors.push('Adjunta al menos un pasaje literal del texto original.');
  const v = verifyPassages(d.passages, source);
  if (v.missing.length) errors.push(`${v.missing.length} pasaje(s) no aparecen literalmente en el texto original.`);
  return { ok: errors.length === 0, errors };
}
