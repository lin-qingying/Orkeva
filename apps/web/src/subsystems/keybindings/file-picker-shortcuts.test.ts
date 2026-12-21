import { describe, expect, it, vi } from 'vitest';
import { selectShortcutBindings } from './candidate-selection';
import { canonicalGestureExpression } from './gesture-expression';
import { FILE_PICKER_SCOPE, FILE_PICKER_SHORTCUT_DEFINITIONS } from './file-picker-shortcut-definitions';
import {
  canRunFilePickerShortcut, filePickerShortcutFrame, installFilePickerShortcutSession,
  runFilePickerShortcut, subscribeFilePickerShortcutSessions,
} from './file-picker-shortcuts';
import { EMPTY_KEYMAP, resolveKeymap } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

function rootThatContains(inside: Element) {
  return { contains: (element: Element) => element === inside } as unknown as HTMLElement;
}

describe('file picker command sessions and keymap', () => {
  it('routes only to the current owning picker and resets pending input across session changes', () => {
    const address = {} as Element;
    const outside = {} as Element;
    const other = {} as Element;
    const onChanged = vi.fn();
    const off = subscribeFilePickerShortcutSessions(onChanged);
    const firstAction = vi.fn();
    const secondAction = vi.fn();
    let firstOwnsKeyboard = true;
    const close = installFilePickerShortcutSession(rootThatContains(address), () => true, firstAction, () => firstOwnsKeyboard);
    try {
      const first = filePickerShortcutFrame(address).focusedSession;
      expect(first).toBeDefined();
      expect(filePickerShortcutFrame(outside)).toEqual({ active: true });
      firstOwnsKeyboard = false;
      expect(filePickerShortcutFrame(address)).toEqual({ active: true });
      expect(canRunFilePickerShortcut(first, 'filePicker.cancel')).toBe(false);
      runFilePickerShortcut(first, 'filePicker.cancel');
      expect(firstAction).not.toHaveBeenCalled();

      firstOwnsKeyboard = true;
      const closeSecond = installFilePickerShortcutSession(rootThatContains(other),
        action => action !== 'filePicker.confirm', secondAction, () => true);
      try {
        const second = filePickerShortcutFrame(other).focusedSession;
        expect(second).toBeDefined();
        expect(second).not.toBe(first);
        expect(filePickerShortcutFrame(address)).toEqual({ active: true });
        runFilePickerShortcut(first, 'filePicker.cancel');
        expect(firstAction).not.toHaveBeenCalled();
        runFilePickerShortcut(second, 'filePicker.confirm');
        expect(secondAction).not.toHaveBeenCalled();
        runFilePickerShortcut(second, 'filePicker.cancel');
        expect(secondAction).toHaveBeenCalledExactlyOnceWith('filePicker.cancel');
      } finally { closeSecond(); }

      runFilePickerShortcut(first, 'filePicker.cancel');
      expect(firstAction).toHaveBeenCalledExactlyOnceWith('filePicker.cancel');
      close();
      close();
      expect(filePickerShortcutFrame(address)).toEqual({ active: false });
      expect(onChanged).toHaveBeenCalledTimes(4);
    } finally { close(); off(); }
  });

  it('uses the ordinary profile/keymap layers, including replacement and explicit disable', () => {
    const base = resolveKeymap({ platform: 'windows' });
    const picker = base.filter(binding => binding.scope === FILE_PICKER_SCOPE);
    expect(picker.map(binding => binding.commandId)).toEqual(FILE_PICKER_SHORTCUT_DEFINITIONS.map(def => def.id));
    expect(picker.every(binding => canonicalGestureExpression(binding.combo))).toBe(true);

    const address = picker.find(binding => binding.id === 'filePicker.focusLocation')!;
    const { source, sourceRank, ...definition } = address;
    expect({ source, sourceRank }).toEqual({ source: 'default', sourceRank: 0 });
    const rebound = resolveKeymap({ platform: 'windows', settings: { ...EMPTY_KEYMAP, user: [
      { op: 'bind', binding: { ...definition, combo: 'F10', allowWithModal: false } },
      { op: 'disable', id: 'filePicker.cancel' },
    ] } });
    const context: WorkbenchShortcutContext = {
      values: { platform: 'windows' }, scopes: [FILE_PICKER_SCOPE], typing: true, modal: true,
      preview: false, via: 'shortcut', protectedInput: false, filePickerSessionId: 1,
    };
    const matching = selectShortcutBindings(rebound, context, () => true).active;
    expect(matching.find(binding => binding.id === address.id)).toMatchObject({ combo: 'F10', source: 'user' });
    expect(matching.find(binding => binding.id === 'filePicker.cancel')).toBeUndefined();
    expect(matching.find(binding => binding.id === 'filePicker.confirm')?.combo).toBe('Mod+Enter');
    expect(matching.find(binding => binding.id === 'filePicker.activate')).toBeUndefined();
    expect(selectShortcutBindings(rebound, { ...context, scopes: ['settings'] }, () => true).active)
      .not.toContainEqual(expect.objectContaining({ scope: FILE_PICKER_SCOPE }));
    expect(selectShortcutBindings(rebound, { ...context, filePickerSessionId: undefined }, () => true).active).toEqual([]);
  });
});
