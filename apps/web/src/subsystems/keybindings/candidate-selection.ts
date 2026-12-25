import { compileWhen } from './context';
import type { ShortcutCandidateTrace } from './diagnostics';
import { filePickerNativeGesture } from './file-picker-native-input';
import { nativeEditorGesture } from './native-editor-input';
import { nativeReadingScrollGesture } from './native-reading-scroll';
import { FILE_PICKER_SCOPE } from './file-picker-shortcut-definitions';
import { gestureConflictKind, isGestureModifier, parseGestureExpression } from './gesture-expression';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

const protectedFields = new Set(['Space', 'Backspace', 'Delete', 'Enter', 'Tab', 'Plus']);
const reservedCache = new Map<string, boolean>();

function printableToken(token: string): boolean {
  return Array.from(token).length === 1 || protectedFields.has(token) ||
    /^Code:(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|NumpadEnter|Backspace|Delete|Enter|Tab|Space|Equal|Minus|BracketLeft|BracketRight|Slash|Comma|Period|Quote|Backquote|Backslash|Semicolon)$/.test(token) ||
    /^Numpad(?:[0-9]|Enter|Add|Subtract|Multiply|Divide|Decimal|Equal)$/.test(token);
}

/** Prevent capturing an ordinary edit/submit event even with allowWhileTyping.
 * Mod/Ctrl/Meta chords remain available when the binding explicitly allows it. */
export function hasUnsafeTextPrefix(combo: string): boolean {
  const expression = parseGestureExpression(combo);
  if (!expression) return false;
  if (expression.kind === 'tap') return printableToken(expression.token);
  const chord = expression.kind === 'sequence' ? expression.steps[0] : expression.chord;
  if (!chord) return false;
  const explicitCommandModifier = chord.tokens.some(t => /^(?:Mod|(?:Left|Right)?(?:Ctrl|Meta))$/.test(t));
  return !explicitCommandModifier && chord.tokens.some(printableToken);
}

/**
 * A native dialog/popover closes on unmodified Escape before the workbench
 * engine can receive it. Do not advertise a sequence whose stroke cannot
 * reach the engine there. Modified Escape gestures remain distinct.
 */
function sequenceNeedsNativeEscape(combo: string): boolean {
  const gesture = parseGestureExpression(combo);
  return gesture?.kind === 'sequence' && gesture.steps.some(step =>
    step.tokens.some(token => token === 'Escape' || token === 'Code:Escape') &&
    !step.tokens.some(isGestureModifier));
}

export function compareShortcutBindings(a: EffectiveKeybinding, b: EffectiveKeybinding, scopes: readonly string[]): number {
  return scopes.indexOf(a.scope) - scopes.indexOf(b.scope) ||
    b.sourceRank - a.sourceRank || (b.priority ?? 0) - (a.priority ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function isDefinitelySystemReserved(combo: string, platform: 'mac' | 'other' =
  typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform) ? 'mac' : 'other'): boolean {
  const id = platform + ':' + combo;
  let result = reservedCache.get(id);
  if (result === undefined) {
    const system = platform === 'mac' ? ['Meta+H', 'Meta+Q'] : ['Ctrl+Alt+Delete', 'Alt+F4'];
    result = system.some(existing => gestureConflictKind(combo, existing, platform) === 'exact');
    if (reservedCache.size >= 2048) reservedCache.delete(reservedCache.keys().next().value!);
    reservedCache.set(id, result);
  }
  return result;
}

export function selectShortcutBindings(
  bindings: readonly EffectiveKeybinding[],
  ctx: WorkbenchShortcutContext,
  isEnabled: (binding: EffectiveKeybinding) => boolean,
  trace = false,
) {
  const active: EffectiveKeybinding[] = [];
  const traces: ShortcutCandidateTrace[] = [];
  for (const binding of bindings) {
    let reason = 'eligible';
    const pickerScope = binding.scope === FILE_PICKER_SCOPE && ctx.filePickerSessionId !== undefined;
    const platform = ctx.values.platform === 'mac' ? 'mac' : 'other';
    if (!ctx.scopes.includes(binding.scope) || binding.scope === FILE_PICKER_SCOPE && !pickerScope) reason = 'inactive scope';
    else if (isDefinitelySystemReserved(binding.combo, platform)) reason = 'system-reserved';
    else if (ctx.protectedInput) reason = 'protected input';
    else if (pickerScope && filePickerNativeGesture(binding.combo, {
      typing: ctx.typing, activation: ctx.filePickerNativeActivation === true,
    }, platform)) reason = 'native picker input';
    else if (ctx.readingScrollAxes && nativeReadingScrollGesture(binding.combo, platform, ctx.readingScrollAxes)) reason = 'native reading scroll';
    else if (ctx.typing && (!binding.allowWhileTyping || hasUnsafeTextPrefix(binding.combo) || nativeEditorGesture(binding.combo, platform))) reason = 'text input owns this key';
    else if (ctx.modal && sequenceNeedsNativeEscape(binding.combo)) reason = 'native dialog Escape';
    else if (ctx.modal && !binding.allowWithModal && !pickerScope && !['modal', 'settings'].includes(binding.scope)) reason = 'modal owns input';
    else if (!binding.combo) reason = 'unbound';
    else if (!isEnabled(binding)) reason = 'command unavailable';
    else if (binding.when) {
      try {
        if (!compileWhen(binding.when).test(ctx.values)) reason = 'condition false';
      } catch { reason = 'invalid condition'; }
    }
    if (reason === 'eligible') active.push(binding);
    if (trace) {
      traces.push({
        id: binding.id, commandId: binding.commandId, combo: binding.combo,
        scope: binding.scope, source: binding.source, reason,
      });
    }
  }
  active.sort((a, b) => compareShortcutBindings(a, b, ctx.scopes));
  return { active, traces };
}
