import { isGestureModifier, parseGestureExpression } from './gesture-expression';

export type NativeKey = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
};
type Platform = 'mac' | 'other';

/** Keep the browser's text selection, caret, deletion and edit commands.
 * An explicit non-editing command (for example Ctrl+K or Mod+Enter) can
 * still run while typing; the setting isn't silently ignored wholesale. */
export function nativeEditorKey(event: NativeKey, platform: Platform): boolean {
  const { ctrlKey, metaKey, altKey, key } = event;
  const command = Boolean(ctrlKey || metaKey);
  if (ctrlKey && metaKey || command && altKey) return false;
  if (!altKey && command && /^[acvxyz]$/i.test(key)) return true;
  if (/^(?:PageUp|PageDown)$/.test(key)) return !altKey && !command;
  if (!/^(?:ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|Backspace|Delete)$/.test(key)) return false;
  return !altKey || platform === 'mac';
}

function knownLogicalKey(token: string): string | undefined {
  // Named navigation/activation keys are independent of layout. A physical
  // character such as Code:KeyA must be decided from the actual event instead.
  if (/^(?:Code:)?(?:Tab|Enter|Space|Backspace|Delete|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/i.test(token)) {
    return token.replace(/^Code:/i, '');
  }
  if (token === 'NumpadEnter' || token === 'Code:NumpadEnter') return 'Enter';
  return /^(?:Code:|Mouse:|Numpad)/.test(token) ? undefined : token;
}

function modifierFamily(token: string, platform: Platform): string {
  if (token === 'Mod') return platform === 'mac' ? 'Meta' : 'Ctrl';
  const physical = /^Code:(Control|Alt|Meta|Shift)(?:Left|Right)$/i.exec(token)?.[1];
  if (physical) return physical.toLowerCase() === 'control' ? 'Ctrl' : physical;
  return token.replace(/^(?:Left|Right)/, '');
}

/** Derive context-accurate presentation from the same native key contract as
 * runtime. Do not infer physical character layout or assume every alternate
 * base of a modified multi-key chord must produce a native event. */
export function gestureUsesNativeKey(combo: string, platform: Platform, owns: (event: NativeKey) => boolean): boolean {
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
    const native = (key: string | undefined) => key !== undefined && owns({ key, ...flags });
    if (!flags.ctrlKey && !flags.metaKey && !flags.altKey) return base.some(native);
    return base.length > 0 && base.every(native);
  });
}

export function nativeEditorGesture(combo: string, platform: Platform): boolean {
  return gestureUsesNativeKey(combo, platform, event => nativeEditorKey(event, platform));
}
