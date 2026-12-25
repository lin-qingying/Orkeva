import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { translate, type ResolvedLocale } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { getHeldShortcutMatch } from '../../subsystems/keybindings/reveal';
import { shortcutKeyFromEvent } from '../../subsystems/keybindings/input-engine';
import { ShortcutKeycap } from './ShortcutHint';

describe('shared gesture keycaps', () => {
  const tx = (locale: ResolvedLocale) => (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate(locale, key, vars);
  it('provides localized phase descriptions rather than literal expression syntax', () => {
    expect(formatComboLabel('Hold:500:Alt+J', tx('en-US'))).toBe('Alt+J, hold 500 ms');
    expect(formatComboLabel('Hold:500:Alt+J', tx('zh-CN'))).toBe('Alt+J，长按 500 毫秒');
    expect(formatComboLabel('Up:Alt+J', tx('en-US'))).toBe('Alt+J, on release');
    expect(formatComboLabel('Repeat:J', tx('zh-CN'))).toBe('J，重复时');
  });
  it('styles the matched token even for phase and sequence expressions', () => {
    const hold = renderToStaticMarkup(<ShortcutKeycap combo="Hold:500:Alt+J" matched={[0]} />);
    expect(hold).toMatch(/font-semibold[^>]*>Alt</);
    expect(hold).not.toContain('Hold:');
    const sequence = renderToStaticMarkup(<ShortcutKeycap combo="Seq:Ctrl+J>>Ctrl+K" matched={[0]} />);
    expect(sequence.match(/font-semibold/g)).toHaveLength(1);
    expect(sequence).toMatch(/font-semibold[^>]*>Ctrl</);
    expect(sequence).not.toContain('Seq:');
  });
  it('treats simultaneous chord keys as one-to-one matches, independent of base key order', () => {
    const j = shortcutKeyFromEvent({key: 'j', code: 'KeyJ'}, false);
    const k = shortcutKeyFromEvent({key: 'k', code: 'KeyK'}, false);
    expect(getHeldShortcutMatch('J+K', [k])).toEqual([1]);
    expect(getHeldShortcutMatch('J+K', [k, j])).toEqual([0, 1]);
    expect(getHeldShortcutMatch('Seq:J>>K', [k])).toBeNull();
    expect(getHeldShortcutMatch('Seq:J>>K', [j, k])).toBeNull();
  });
});
