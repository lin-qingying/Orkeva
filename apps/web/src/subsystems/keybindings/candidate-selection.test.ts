import { describe, expect, it } from 'vitest';
import { filePickerOwnedScopes, filePickerOwnsBinding } from './workbench-scope';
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

  it.each(['Code:ControlLeft', 'Code:ControlRight', 'Code:MetaLeft', 'Code:MetaRight', 'LeftCtrl', 'RightCtrl', 'Mod'])(
    'recognizes %s as a command family without weakening native editing or opt-in', modifier => {
      const command = bind('command', { combo: modifier + '+Code:KeyK', allowWhileTyping: true });
      const typing = { ...ctx, typing: true };
      expect(selectShortcutBindings([command], typing, () => true).active).toEqual([command]);
      expect(selectShortcutBindings([{ ...command, allowWhileTyping: false }], typing, () => true).active).toEqual([]);
      expect(selectShortcutBindings([command], { ...typing, protectedInput: true }, () => true).active).toEqual([]);
      for (const key of ['C', 'V', 'Z', 'A', 'Code:ArrowLeft']) {
        expect(selectShortcutBindings([{ ...command, combo: modifier + '+' + key }], typing, () => true).active).toEqual([]);
      }
    },
  );

  it.each(['Shift+GreaterThan', 'Shift+<', 'Plus', 'Shift+Code:Period', 'Code:IntlRo', 'Code:IntlYen',
    'Code:NumpadComma', 'NumpadComma', '中', '🌱', 'Code:ControlRight+Code:ShiftLeft+Code:ArrowLeft',
    'Code:ShiftRight+Code:KeyK', 'Code:AltLeft+Code:KeyK'])(
    'keeps %s owned by ordinary text editing even with the opt-in', combo => {
      const command = bind('edit', { combo, allowWhileTyping: true });
      expect(selectShortcutBindings([command], { ...ctx, typing: true }, () => true).active).toEqual([]);
      expect(selectShortcutBindings([command], ctx, () => true).active).toEqual([command]);
    },
  );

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

it('honors exclusive picker ownership when opened and closed, including spoofed plugin scope', () => {
  const refresh = bind('filePicker.refresh', { combo: 'F8', scope: 'file-picker' });
  const sidebar = bind('toggleSidebar', { combo: 'F8', scope: 'global', allowWithModal: true });
  const plugin = bind('plugin.command', { combo: 'F8', scope: 'file-picker', allowWithModal: true });
  const all = [refresh, sidebar, plugin];
  const candidates = (active: boolean, focusedId?: number) => {
    const owned = filePickerOwnedScopes(active, focusedId !== undefined);
    return selectShortcutBindings(owned ? all.filter(filePickerOwnsBinding) : all,
      { ...ctx, scopes: owned ?? ['file-picker', 'global'], modal: active, filePickerSessionId: focusedId }, () => true, true);
  };
  expect(candidates(false).active.map(b => b.id)).toEqual(['toggleSidebar']);
  expect(candidates(false).traces.find(trace => trace.id === plugin.id)?.reason).toBe('inactive scope');
  expect(candidates(true, 1).active.map(b => b.id)).toEqual(['filePicker.refresh']);
  expect(candidates(true).active).toEqual([]);
  expect(candidates(false).active.map(b => b.id)).toEqual(['toggleSidebar']);
});
