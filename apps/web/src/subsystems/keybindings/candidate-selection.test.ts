import { describe, expect, it } from 'vitest';
import { hasUnsafeTextPrefix, isDefinitelySystemReserved, selectShortcutBindings } from './candidate-selection';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

const ctx: WorkbenchShortcutContext = {
  values: { editorFocus: true, platform: 'linux', mode: 'normal' },
  preview: false, modal: false, typing: false, protectedInput: false, via: 'shortcut',
  scopes: ['component', 'canvas', 'global'],
};
const bind = (id: string, changes: Partial<EffectiveKeybinding> = {}): EffectiveKeybinding => ({
  id, commandId: id, combo: 'Ctrl+S', scope: 'global', sourceRank: 0, source: 'default', ...changes,
});

describe('shortcut binding resolution', () => {
  it('uses scope, source, priority, then stable ID independent of registration order', () => {
    const all = [
      bind('z'), bind('a'), bind('preferred', { priority: 100 }),
      bind('workspace', { sourceRank: 7, source: 'workspace' }),
      bind('canvas', { scope: 'canvas' }), bind('component', { scope: 'component' }),
    ];
    const order = ['component', 'canvas', 'workspace', 'preferred', 'a', 'z'];
    expect(selectShortcutBindings(all, ctx, () => true).active.map(x => x.id)).toEqual(order);
    expect(selectShortcutBindings([...all].reverse(), ctx, () => true).active.map(x => x.id)).toEqual(order);
  });

  it('explains condition mismatch, disabled commands, inactive scopes and malformed conditions', () => {
    const bindings = [bind('available'), bind('disabled'), bind('condition', { when: "mode == 'visual'" }),
      bind('malformed', { when: 'mode =' }), bind('unfocused', { scope: 'terminal' })];
    const result = selectShortcutBindings(bindings, ctx, b => b.id !== 'disabled', true);
    expect(result.active.map(x => x.id)).toEqual(['available']);
    expect(result.traces.map(x => x.reason)).toEqual(['eligible', 'command unavailable', 'condition false', 'invalid condition', 'inactive scope']);
  });

  it('keeps explicitly configured ordinary Escape sequences out of modal frames without masking modified Escape', () => {
    const bindings = [
      bind('logical', { combo: 'Seq:Mod+K>>Escape', allowWithModal: true }),
      bind('physical', { combo: 'Seq:Mod+K>>Code:Escape', allowWithModal: true }),
      bind('modified', { combo: 'Seq:Mod+K>>Mod+Escape', allowWithModal: true }),
      bind('other', { combo: 'Seq:Mod+K>>F8', allowWithModal: true }),
    ];
    const modal = selectShortcutBindings(bindings, { ...ctx, modal: true }, () => true, true);
    expect(modal.active.map(b => b.id)).toEqual(['modified', 'other']);
    expect(modal.traces.slice(0, 2).map(trace => trace.reason)).toEqual(['native dialog Escape', 'native dialog Escape']);
    expect(selectShortcutBindings(bindings, ctx, () => true).active).toHaveLength(4);
  });

  it('protects printable key prefixes even if allowed while editing, and detects known reservations', () => {
    expect(hasUnsafeTextPrefix('Seq:K>>C')).toBe(true);
    expect(hasUnsafeTextPrefix('Code:KeyX')).toBe(true);
    expect(hasUnsafeTextPrefix('Seq:Mod+K>>C')).toBe(false);
    expect(hasUnsafeTextPrefix('Tap:2:Shift')).toBe(false);
    expect(isDefinitelySystemReserved('Alt+Ctrl+Delete', 'other')).toBe(true);
    expect(isDefinitelySystemReserved('Mod+Q', 'mac')).toBe(true);
    expect(isDefinitelySystemReserved('Mod+Q', 'other')).toBe(false);
    const editable = { ...ctx, typing: true };
    expect(selectShortcutBindings([bind('bare', { combo: 'K', allowWhileTyping: true })], editable, () => true).active).toEqual([]);
  });
});
