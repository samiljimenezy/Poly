import { describe, expect, it } from 'vitest';
import { canConfirm, diffRules, rulesHash, suggestPassages, verifyPassages } from '../src/rules/rules';

const text = 'This market will resolve to "Yes" if X happens by January 31, 2027. Otherwise, this market will resolve to "No". The primary resolution source will be the official registry.';

describe('lector de reglas', () => {
  it('el hash detecta cambios en texto, fuente o aclaraciones', () => {
    const a = rulesHash({ text, clarifications: [] });
    expect(rulesHash({ text, clarifications: [] })).toBe(a);
    expect(rulesHash({ text: text + ' Extra.', clarifications: [] })).not.toBe(a);
    expect(rulesHash({ text, clarifications: ['aclaración'] })).not.toBe(a);
    expect(rulesHash({ text: text.replace(/\n/g, '\r\n'), clarifications: [] })).toBe(a);
  });

  it('diff muestra frases añadidas y eliminadas', () => {
    const d = diffRules(text, text.replace('January 31', 'February 28'));
    expect(d.changed).toBe(true);
    expect(d.added[0]).toContain('February 28');
    expect(d.removed[0]).toContain('January 31');
  });

  it('sugerencias automáticas provienen literalmente del texto', () => {
    const s = suggestPassages(text);
    expect(s.length).toBeGreaterThan(0);
    expect(verifyPassages(s.map((x) => x.text), { text, clarifications: [] }).missing).toHaveLength(0);
  });

  it('no permite confirmar sin revisión humana ni con pasajes inventados', () => {
    const d = {
      origin: 'auto' as const, yes_condition: 'X antes del 31/1/2027', no_condition: 'otro caso', exact_condition: '', primary_source: 'registro oficial',
      close_rule: '', ambiguities: '', cancellation: '', special_cases: '', passages: ['Otherwise, this market will resolve to "No".'],
    };
    expect(canConfirm(d, { text, clarifications: [] }, false).ok).toBe(false);
    expect(canConfirm(d, { text, clarifications: [] }, true).ok).toBe(true);
    const fake = { ...d, passages: ['This market resolves Yes always.'] };
    const r = canConfirm(fake, { text, clarifications: [] }, true);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/no aparecen literalmente/);
  });
});
