import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';
import { macroBindingId, presentCommandMacro, presentMacroRunResult } from './macro-presentation';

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
  it.each([
    ['en-US', ['Completed', 'Cancelled', 'Command not found', 'Command unavailable', 'Execution failed']],
    ['zh-CN', ['已完成', '已取消', '找不到命令', '命令当前不可用', '执行失败']],
  ] as const)('announces the actual outcome, never raw dispatch values, in %s', (locale, labels) => {
    const t = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate(locale, key, vars);
    const macro = { id: 'id.1', name: 'Macro', steps: [{ id: 'toggleSidebar' }] };
    const prefix = presentCommandMacro(macro, t).label + ' · ';
    const statuses = ['completed', 'cancelled', 'missing', 'disabled', 'failed'] as const;
    for (const [i, status] of statuses.entries())
      expect(presentMacroRunResult(macro, { status: 'completed', value: { status } }, t)).toBe(prefix + labels[i]);
    expect(presentMacroRunResult(macro, { status: 'disabled' }, t)).toBe(prefix + labels[3]);
    expect(presentMacroRunResult(macro, { status: 'failed', error: Error('internal text') }, t)).toBe(prefix + labels[4]);
    for (const value of [null, {status:'unrecognized'}, {status:'__proto__'}])
      expect(presentMacroRunResult(macro, { status: 'completed', value }, t)).toBe(prefix + labels[4]);
  });
});
