import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';
import { macroBindingId, presentCommandMacro } from './macro-presentation';

describe('one stable macro presentation', () => {
  it.each(['en-US', 'zh-CN'] as const)('allows identical names but differentiates immutable IDs in %s', locale => {
    const t = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate(locale, key, vars);
    const macro = { id: 'id.1', name: 'Review', steps: [{ id: 'toggleSidebar' }] };
    const a = presentCommandMacro(macro, t), b = presentCommandMacro({ ...macro, id: 'id.2' }, t);
    expect(a.name).toBe(b.name);
    expect(a.label).not.toBe(b.label);
    expect(a.label).toContain(a.identity);
    expect(a.identity).toContain(macro.id);
    expect(macroBindingId({ commandId: 'shortcut.runMacro', args: { id: macro.id } })).toBe(macro.id);
    expect(macroBindingId({ commandId: 'toggleSidebar', args: { id: macro.id } })).toBeUndefined();
    expect(macroBindingId({ commandId: 'shortcut.runMacro', args: { id: 7 } })).toBeUndefined();
  });
});
