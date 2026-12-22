import { isGestureModifier, parseGestureExpression } from './gesture-expression';

export type FilePickerNativeFocus = { typing: boolean; activation: boolean };

type PickerKey = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
};

const nativeActivators = 'button, input[type="button"], input[type="submit"], input[type="reset"], ' +
  'input[type="checkbox"], input[type="radio"], [role="button"], a[href], summary';

/** Only the actual event target/focused element can own native activation. */
export function hasFilePickerNativeActivation(element: Element | null): boolean {
  return Boolean(element?.closest(nativeActivators));
}

/** The browser retains native dialog traversal, activation, and editing keys. */
export function filePickerNativeKey(event: PickerKey, focus: FilePickerNativeFocus): boolean {
  if (!event.altKey && !event.ctrlKey && !event.metaKey) {
    if (event.key === 'Tab') return true; // Includes Shift+Tab.
    return (event.key === 'Enter' || event.key === ' ' || event.key === 'Space') && focus.activation;
  }
  return focus.typing && !event.altKey && Boolean(event.ctrlKey || event.metaKey) && /^[acvxyz]$/i.test(event.key);
}

function knownLogicalKey(token: string): string | undefined {
  // These named navigation/activation keys don't depend on keyboard layout.
  // Do not infer a letter from Code:KeyA (or a logical digit from Numpad).
  if (/^(?:Code:)?(?:Tab|Enter|Space)$/i.test(token)) return token.replace(/^Code:/i, '');
  if (token === 'NumpadEnter' || token === 'Code:NumpadEnter') return 'Enter';
  return /^(?:Code:|Mouse:|Numpad)/.test(token) ? undefined : token;
}

function modifierFamily(token: string, platform: 'mac' | 'other'): string {
  if (token === 'Mod') return platform === 'mac' ? 'Meta' : 'Ctrl';
  const physical = /^Code:(Control|Alt|Meta|Shift)(?:Left|Right)$/i.exec(token)?.[1];
  if (physical) return physical.toLowerCase() === 'control' ? 'Ctrl' : physical;
  return token.replace(/^(?:Left|Right)/, '');
}

/** Prove that a gesture cannot execute in this focus frame without intercepting
 * native keys. A blocked sequence step invalidates the complete sequence.
 * Physical character bindings and alternate bases of a chord aren't guessed. */
export function filePickerNativeGesture(combo: string, focus: FilePickerNativeFocus, platform: 'mac' | 'other'): boolean {
  const gesture = parseGestureExpression(combo);
  if (!gesture) return false;
  const steps = gesture.kind === 'sequence' ? gesture.steps.map(step => step.tokens)
    : gesture.kind === 'tap' ? [[gesture.token]] : [gesture.chord.tokens];
  return steps.some(tokens => {
    const modifiers = tokens.filter(isGestureModifier).map(token => modifierFamily(token, platform));
    const flags = {
      ctrlKey: modifiers.includes('Ctrl'), metaKey: modifiers.includes('Meta'), altKey: modifiers.includes('Alt'),
    };
    const base = tokens.filter(token => !isGestureModifier(token)).map(knownLogicalKey);
    const native = (key: string | undefined) => key !== undefined && filePickerNativeKey({ key, ...flags }, focus);
    if (!flags.ctrlKey && !flags.metaKey && !flags.altKey) return base.some(native);
    // The engine may match another base as the triggering event in a multi-key
    // chord. Only classify as unreachable if every base event would be native.
    return base.length > 0 && base.every(native);
  });
}
