import { describe, expect, it } from 'vitest';
import { nativeEditorGesture, nativeEditorKey } from './native-editor-input';
import { selectShortcutBindings, hasUnsafeTextPrefix } from './candidate-selection';
import { shortcutPresentationIndex } from './shortcut-presentation';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

const makeBinding = (id: string, combo: string): EffectiveKeybinding => ({
  id, combo, commandId: 'openSettings', source: 'user', sourceRank: 5, scope: 'settings', allowWhileTyping: true,
});
const context: WorkbenchShortcutContext = {
  values: { platform: 'linux' }, scopes: ['settings'], modal: true, preview: false, typing: true, protectedInput: false, via: 'shortcut',
};
describe('native editor ownership', () => {
  it('protects deterministic navigation/deletion and edit commands without exclusively reserving all modified gestures', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Backspace', 'Delete']) {
      expect(nativeEditorKey({ key }, 'other'), key).toBe(true);
      expect(nativeEditorKey({ key, ctrlKey: true }, 'other'), key).toBe(true);
      expect(nativeEditorKey({ key, metaKey: true }, 'mac'), key).toBe(true);
      expect(nativeEditorKey({ key, altKey: true }, 'mac'), key).toBe(true);
      expect(nativeEditorKey({ key, altKey: true, ctrlKey: true }, 'other'), key).toBe(false);
    }
    expect(nativeEditorKey({ key: 'ArrowLeft', altKey: true }, 'other')).toBe(false);
    for (const key of ['a', 'c', 'v', 'x', 'y', 'z']) expect(nativeEditorKey({ key, ctrlKey: true }, 'other')).toBe(true);
    expect(nativeEditorKey({ key: 'k', ctrlKey: true }, 'other')).toBe(false);
    expect(nativeEditorKey({ key: 'Enter', ctrlKey: true }, 'other')).toBe(false);
    expect(nativeEditorKey({ key: 'F7', ctrlKey: true }, 'other')).toBe(false);
  });

  it('derives eligibility for actual named physical editing keys, modified navigation, and every blocked sequence step', () => {
    for (const combo of ['Code:Backspace', 'Code:Delete', 'Shift+Code:ArrowLeft', 'Ctrl+Home',
      'Mod+A', 'LeftCtrl+X', 'Repeat:Ctrl+Backspace', 'Hold:120:Code:Delete', 'Seq:Mod+K>>Ctrl+A']) {
      expect(nativeEditorGesture(combo, 'other'), combo).toBe(true);
    }
    for (const combo of ['Mod+K', 'Ctrl+F7', 'Mod+Enter', 'Ctrl+Code:KeyA', 'Ctrl+A+F7', 'Ctrl+Alt+ArrowLeft']) {
      expect(nativeEditorGesture(combo, 'other'), combo).toBe(false);
    }
    for (const combo of ['Code:Backspace', 'Code:Delete', 'Code:Enter', 'Code:Tab', 'Code:NumpadEnter']) {
      expect(hasUnsafeTextPrefix(combo), combo).toBe(true);
    }
  });

  it('omits impossible native edit shortcuts from hints only while the actual focus owns text', () => {
    const edits = ['Code:Backspace', 'Code:Delete', 'Shift+ArrowLeft', 'Mod+A'].map(combo => makeBinding(combo, combo));
    const available = makeBinding('valid', 'Ctrl+F7');
    const bindings = [...edits, available];
    const enabled = () => true;
    expect(selectShortcutBindings(bindings, context, enabled).active).toEqual([available]);
    expect(shortcutPresentationIndex({ context, bindings }, enabled).active.get('openSettings')).toEqual([available]);
    expect(selectShortcutBindings(bindings, { ...context, typing: false }, enabled).active).toHaveLength(5);
  });
});
