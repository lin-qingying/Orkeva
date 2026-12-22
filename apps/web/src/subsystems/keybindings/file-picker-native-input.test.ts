import { describe, expect, it } from 'vitest';
import { filePickerNativeGesture, filePickerNativeKey } from './file-picker-native-input';
import { selectShortcutBindings } from './candidate-selection';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';
import { projectHeldShortcutBindings, shortcutPresentationIndex } from './shortcut-presentation';
import { shortcutKeyFromEvent } from './input-engine';

const list = { typing: false, activation: false };
const field = { typing: true, activation: false };
const button = { typing: false, activation: true };

const key = (id: string, combo: string, priority = 0): EffectiveKeybinding => ({
  id, commandId: 'filePicker.refresh', combo, scope: 'file-picker', priority,
  allowWhileTyping: true, sourceRank: 5, source: 'user',
});
const context: WorkbenchShortcutContext = {
  values: { platform: 'linux' }, scopes: ['file-picker'], typing: false, modal: true,
  preview: false, protectedInput: false, via: 'shortcut', filePickerSessionId: 1,
};

describe('picker-owned native input', () => {
  it('uses real event flags for native edit commands and preserves shortcuts on the list', () => {
    for (const logical of ['a', 'C', 'v', 'X', 'y', 'Z']) {
      expect(filePickerNativeKey({ key: logical, ctrlKey: true }, field)).toBe(true);
      expect(filePickerNativeKey({ key: logical, metaKey: true }, field)).toBe(true);
      expect(filePickerNativeKey({ key: logical, ctrlKey: true }, list)).toBe(false);
      expect(filePickerNativeKey({ key: logical, ctrlKey: true, altKey: true }, field)).toBe(false);
    }
    expect(filePickerNativeKey({ key: 'Enter' }, button)).toBe(true);
    expect(filePickerNativeKey({ key: ' ' }, button)).toBe(true);
    expect(filePickerNativeKey({ key: 'Enter' }, list)).toBe(false);
    expect(filePickerNativeKey({ key: 'Enter', ctrlKey: true }, button)).toBe(false);
    expect(filePickerNativeKey({ key: 'Tab' }, list)).toBe(true);
  });

  it('excludes wholly native sequences, taps and phases without assuming physical letter layouts', () => {
    for (const combo of ['Ctrl+A', 'Command+V', 'LeftCtrl+X', 'Code:ControlRight+C', 'Mod+Y',
      'Seq:F2>>Ctrl+C', 'Up:Ctrl+A', 'Repeat:Ctrl+V', 'Hold:120:Ctrl+X', 'Shift+Mod+Z']) {
      expect(filePickerNativeGesture(combo, field, 'other'), combo).toBe(true);
      expect(filePickerNativeGesture(combo, list, 'other'), combo).toBe(false);
    }
    expect(filePickerNativeGesture('Mod+A', field, 'mac')).toBe(true);
    expect(filePickerNativeGesture('Tab', list, 'other')).toBe(true);
    expect(filePickerNativeGesture('Seq:F2>>Shift+Code:Tab', field, 'other')).toBe(true);
    expect(filePickerNativeGesture('Tap:2:Tab', button, 'other')).toBe(true);
    for (const combo of ['Enter', 'Shift+Space', 'Seq:F2>>NumpadEnter', 'Up:Code:Space']) {
      expect(filePickerNativeGesture(combo, button, 'other'), combo).toBe(true);
      expect(filePickerNativeGesture(combo, list, 'other'), combo).toBe(false);
    }
    for (const combo of ['Ctrl+Code:KeyA', 'Ctrl+A+F7', 'Ctrl+Alt+A', 'Mod+Enter', 'Mod+K', 'Ctrl+Tab']) {
      expect(filePickerNativeGesture(combo, field, 'other'), combo).toBe(false);
    }
  });

  it('switches hover/ARIA/held source to a viable alternative before ranking', () => {
    const primary = key('filePicker.refresh', 'Ctrl+A', 500);
    const alternate = key('filePicker.refresh.alternate', 'Ctrl+F8', 0);
    const bindings = [primary, alternate];
    const enabled = () => true;
    const browsing = shortcutPresentationIndex({ context, bindings }, enabled);
    const editable = { ...context, typing: true };
    const composingLocation = shortcutPresentationIndex({ context: editable, bindings }, enabled);
    const held = [shortcutKeyFromEvent({ key: 'Control', code: 'ControlLeft' }, false)];
    expect(browsing.active.get(primary.commandId)?.[0]).toBe(primary);
    expect(composingLocation.active.get(primary.commandId)).toEqual([alternate]);
    expect(projectHeldShortcutBindings(composingLocation.ranked, held, 'other').get(primary.commandId)
      ?.map(({ binding }) => binding)).toEqual([alternate]);
    expect(selectShortcutBindings(bindings, editable, enabled, true).traces.map(trace => trace.reason))
      .toEqual(['native picker input', 'eligible']);
    expect(shortcutPresentationIndex({ context: editable, bindings: [primary] }, enabled).active.has(primary.commandId)).toBe(false);
  });
});
