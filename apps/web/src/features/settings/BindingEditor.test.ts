import { describe, expect, it } from 'vitest';
import { shortcutEditorExpression, shortcutEditorSteps } from './BindingEditor';

describe('shortcut editor gesture model', () => {
  it('preserves and edits existing single, hold, release and repeat expressions', () => {
    for (const expression of ['Mod+K', 'Hold:500:Space', 'Up:Enter', 'Repeat:ArrowDown', 'Tap:2:Shift']) {
      expect(shortcutEditorExpression(shortcutEditorSteps(expression))).toBe(expression);
    }
  });
  it('uses distinct slots for sequence strokes, supports special keys and refuses incomplete sequences', () => {
    expect(shortcutEditorSteps('Seq:Mod+K>>Mod+C')).toEqual(['Mod+K', 'Mod+C']);
    expect(shortcutEditorExpression(['Mod+K', 'Tab'])).toBe('Seq:Mod+K>>Tab');
    expect(shortcutEditorExpression(['Mod+K', ''])).toBeNull();
    expect(shortcutEditorExpression(['Tap:2:Shift', 'Enter'])).toBeNull();
    expect(shortcutEditorExpression([''])).toBeNull();
  });
});
