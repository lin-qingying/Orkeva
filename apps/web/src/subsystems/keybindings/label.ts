import type { TranslationKey } from '../i18n';
import {
  formatCombo,
  formatComboPart,
  parseMouseCombo,
  parseSequenceCombo,
  tapComboParts,
  type MouseButtonName,
} from './registry';

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

const MOUSE_LABEL_KEYS: Record<MouseButtonName, TranslationKey> = {
  Middle: 'keybinding.mouse.middle',
  Right: 'keybinding.mouse.right',
  Back: 'keybinding.mouse.back',
  Forward: 'keybinding.mouse.forward',
};

/**
 * Human-readable shortcut label for combos, tap gestures and mouse bindings
 * (e.g. "Mod+K" → "Ctrl+K", "Tap:3:F" → "3× F", "Mouse:Back" → localized label).
 */
export function formatComboLabel(combo: string, t: Translate): string {
  if (!combo) return t('settings.keybindings.unbound');
  const sequence = parseSequenceCombo(combo);
  if (sequence) return sequence.map((step) => formatComboLabel(step, t)).join(' → ');
  const tap = tapComboParts(combo);
  if (tap) {
    const key = formatComboPart(tap.key);
    if (tap.count === 2) return t('keybinding.gesture.doubleTap', { key });
    return t('keybinding.gesture.multiTap', { key, count: tap.count });
  }
  const mouse = parseMouseCombo(combo);
  if (mouse) return t(MOUSE_LABEL_KEYS[mouse]);
  return formatCombo(combo);
}
