import type { TranslationKey } from '../i18n';
import { parseGestureExpression } from './gesture-expression';
import { formatComboPart, getComboSeparator, type MouseButtonName } from './registry';

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

const MOUSE_LABEL_KEYS: Record<MouseButtonName, TranslationKey> = {
  Middle: 'keybinding.mouse.middle',
  Right: 'keybinding.mouse.right',
  Back: 'keybinding.mouse.back',
  Forward: 'keybinding.mouse.forward',
};

/** One token description, independent of the keycap layout or command owner. */
function gestureTokenLabel(token: string, t: Translate): string {
  if (token.startsWith('Mouse:')) return t(MOUSE_LABEL_KEYS[token.slice(6) as MouseButtonName]);
  const physical = token.startsWith('Code:');
  const key = physical ? token.slice(5) : token;
  const modifier = /^(?:(Left|Right)(Ctrl|Shift|Alt|Meta)|(Control|Shift|Alt|Meta)(Left|Right))$/.exec(key);
  if (modifier) {
    const side = modifier[1] || modifier[4];
    const modifierName = (modifier[2] || modifier[3])!;
    const name = modifierName === 'Control' ? 'Ctrl' : modifierName;
    return t(side === 'Left' ? 'keybinding.gesture.left' : 'keybinding.gesture.right', { key: name });
  }
  if (key.startsWith('Numpad')) return `Numpad ${key.slice(6)}`;
  const label = formatComboPart(physical ? key.replace(/^(Key|Digit)(?=[A-Z0-9]$)/, '') : key);
  // Keep physical and logical printable keys recognizably distinct.
  return physical ? t('keybinding.gesture.physical', { key: label }) : label;
}

/** Shared presentation of the explicit gesture. It never decides whether a binding can execute. */
export interface GestureLabel {
  steps: readonly (readonly string[])[];
  chordSeparator: string;
  phaseBadge?: string;
  label: string;
}

export function describeGestureLabel(combo: string, t: Translate): GestureLabel | null {
  const parsed = parseGestureExpression(combo);
  if (!parsed) return null;
  const steps = (parsed.kind === 'sequence' ? parsed.steps.map(step => step.tokens)
    : parsed.kind === 'tap' ? [[parsed.token]] : [parsed.chord.tokens])
    .map(step => step.map(token => gestureTokenLabel(token, t)));
  const chordSeparator = getComboSeparator();
  const keys = steps.map(step => step.join(chordSeparator)).join(' → ');
  switch (parsed.kind) {
    case 'tap': return {
      steps, chordSeparator, phaseBadge: `×${parsed.count}`,
      label: parsed.count === 2 ? t('keybinding.gesture.doubleTap', { key: keys }) :
        t('keybinding.gesture.multiTap', { key: keys, count: parsed.count }),
    };
    case 'hold': return {
      steps, chordSeparator, phaseBadge: t('keybinding.gesture.hold', { ms: parsed.ms }),
      label: t('keybinding.gesture.holdLabel', { key: keys, ms: parsed.ms }),
    };
    case 'up': return { steps, chordSeparator, phaseBadge: t('keybinding.gesture.up'),
      label: t('keybinding.gesture.upLabel', { key: keys }) };
    case 'repeat': return { steps, chordSeparator, phaseBadge: t('keybinding.gesture.repeat'),
      label: t('keybinding.gesture.repeatLabel', { key: keys }) };
    default: return { steps, chordSeparator, label: keys };
  }
}

/** Accessible/tooltip/search label uses the exact same tokens and stages as keycaps. */
export function formatComboLabel(combo: string, t: Translate): string {
  if (!combo) return t('settings.keybindings.unbound');
  return describeGestureLabel(combo, t)?.label ?? combo;
}
