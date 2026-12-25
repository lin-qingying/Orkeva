import { useSyncExternalStore } from 'react';
import { suppressRawRepeatedButtonClick, takeSuppressedButtonClick } from '../../components/ui/native-activation';
import { selectShortcutBindings } from './candidate-selection';
import { areShortcutDiagnosticsEnabled, publishShortcutDiagnostics } from './diagnostics';
import { gestureConflictKind } from './gesture-expression';
import { filePickerNativeKey } from './file-picker-native-input';
import { nativeEditorKey } from './native-editor-input';
import { nativeReadingScrollKey } from './native-reading-scroll';
import { createInputEngine, shortcutKeyEventId, shortcutKeyFromEvent, type ShortcutEventKey, type InputEvent as ShortcutInputEvent, type InputResult } from './input-engine';
import type { EffectiveKeybinding } from './keymap';
import { isShortcutCaptureActive, isWorkbenchShortcutInputSuspended } from './recording';
import type { WorkbenchShortcutContext } from './runtime';

const empty: readonly string[] = Object.freeze([]);
let pendingHints = empty;
const listeners = new Set<() => void>();
function publishPending(value: readonly string[]) {
  if (value.length === pendingHints.length && value.every((step, i) => step === pendingHints[i])) return;
  pendingHints = value;
  for (const listener of listeners) listener();
}
export function useShortcutPending() {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => pendingHints, () => empty);
}

export function shortcutFocusedElement(event: Event | undefined, doc: Document): Element | null {
  const ElementCtor = doc.defaultView?.Element;
  if (event && ElementCtor) {
    const first = event.composedPath().find(element => element instanceof ElementCtor);
    if (first instanceof ElementCtor) return first;
  }
  let element = doc.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

export function shortcutInputKind(element: Element | null) {
  const el = element?.closest('input,textarea,select,[contenteditable],[role="textbox"]');
  const protectedInput = Boolean(element?.closest('[data-shortcut-sensitive],input[type="password"],input[autocomplete="one-time-code"]'));
  const isEditable = Boolean(el && (el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]),textarea,select,[role="textbox"]') ||
    (el instanceof HTMLElement && el.isContentEditable)));
  return { typing: isEditable, protectedInput };
}

interface BrowserContext {
  epoch: string;
  context: WorkbenchShortcutContext;
  bindings: readonly EffectiveKeybinding[];
}

interface BrowserShortcutOptions {
  win: Window;
  platform: 'mac' | 'other';
  tapTimeoutMs: number;
  snapshot(element: Element | null): BrowserContext;
  isEnabled(binding: EffectiveKeybinding, context: WorkbenchShortcutContext): boolean;
  execute(binding: EffectiveKeybinding, context: WorkbenchShortcutContext): void;
  onResetNeeded?(reset: () => void): () => void;
}

function flags(e: KeyboardEvent | MouseEvent) {
  return {
    shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey,
    altGraph: typeof e.getModifierState === 'function' && e.getModifierState('AltGraph'),
  };
}

// Local non-native controls may ask the existing key dispatcher to perform a
// default action only after the actual shortcut engine has declined the event.
// A weak token follows one native event; no listener, redispatch or delay.
const localActivationFallbacks = new WeakMap<KeyboardEvent, () => void>();
export function deferUnclaimedKeyboardActivation(event: KeyboardEvent, activate: () => void) {
  if (!event.defaultPrevented && event.type === 'keydown') localActivationFallbacks.set(event, activate);
}

export function attachBrowserShortcuts(options: BrowserShortcutOptions): () => void {
  const { win } = options;
  const doc = win.document;
  const input = createInputEngine({ platform: options.platform, tapTimeoutMs: options.tapTimeoutMs });
  let timer: number | undefined;
  let preventedMouse: { button: number; until: number } | undefined;
  let epoch: string | undefined;
  let composing = false;
  const observedModifiers = new Map<string, ShortcutEventKey>();
  let observedFlags: ReturnType<typeof flags> | undefined;
  const modifierFlag = { Ctrl: 'ctrlKey', Meta: 'metaKey', Shift: 'shiftKey', Alt: 'altKey' } as const;
  const now = () => win.performance.now();
  const cancelTimer = () => {
    if (timer !== undefined) win.clearTimeout(timer);
    timer = undefined;
  };
  const reset = () => {
    input.cancel();
    observedModifiers.clear();
    observedFlags = undefined;
    cancelTimer();
    publishPending(empty);
    epoch = undefined;
    preventedMouse = undefined;
  };

  function observeFlags(event: KeyboardEvent | MouseEvent) {
    observedFlags = flags(event);
    for (const [id, key] of observedModifiers) {
      if (key.modifier && observedFlags[modifierFlag[key.modifier]] === false) observedModifiers.delete(id);
    }
  }
  function unsafeKeyboard(event: KeyboardEvent) {
    return event.isComposing || event.keyCode === 229 || /^(Dead|Process|Unidentified|AltGraph|Compose)$/i.test(event.key) ||
      event.getModifierState('AltGraph');
  }
  const inactive = () => isShortcutCaptureActive() || isWorkbenchShortcutInputSuspended() || composing || doc.visibilityState === 'hidden';

  // Read only modifier identity/flags during capture. Never run a binding,
  // prevent default, or store non-modifier keys in this listener. Native
  // owners still arbitrate every actual shortcut in the existing bubble path.
  const observePhysicalModifier = (event: KeyboardEvent) => {
    if (inactive() || unsafeKeyboard(event)) { reset(); return; }
    observeFlags(event);
    const key = shortcutKeyFromEvent(event, options.platform === 'mac');
    if (!key.modifier) return;
    if (options.snapshot(shortcutFocusedElement(event, doc)).context.protectedInput) { reset(); return; }
    const id = shortcutKeyEventId(event);
    if (event.type === 'keyup') observedModifiers.delete(id);
    else if (!event.repeat) observedModifiers.set(id, key);
  };
  function schedulePending(result: InputResult) {
    const pending = result.pending?.next ?? empty;
    publishPending(pending);
    cancelTimer();
    if (result.pending) timer = win.setTimeout(() => process(undefined), Math.max(1, Math.ceil(result.pending.expiresAt - now())));
  }

  function process(event: KeyboardEvent | MouseEvent | undefined, shortcut?: ShortcutInputEvent) {
    if (inactive()) { reset(); return; }
    const started = now();
    const focus = shortcutFocusedElement(event, doc);
    const frame = options.snapshot(focus);
    if (shortcut?.kind === 'key' && (frame.context.typing && nativeEditorKey(shortcut, options.platform) ||
      nativeReadingScrollKey(shortcut, frame.context.readingScrollAxes) ||
      frame.context.filePickerSessionId !== undefined && filePickerNativeKey(shortcut, {
        typing: frame.context.typing, activation: frame.context.filePickerNativeActivation === true,
      }, options.platform))) {
      reset(); return;
    }
    if (frame.context.protectedInput) {
      reset();
      if (areShortcutDiagnosticsEnabled()) publishShortcutDiagnostics({ context: {}, bindings: [], pending: [] });
      return;
    }
    if (epoch !== undefined && epoch !== frame.epoch) {
      reset();
      if (event && shortcut?.kind === 'key') observePhysicalModifier(event as KeyboardEvent);
    }
    epoch = frame.epoch;
    const trace = areShortcutDiagnosticsEnabled();
    const { active, traces } = selectShortcutBindings(frame.bindings, frame.context, binding => options.isEnabled(binding, frame.context), trace);
    const matchable = active.map(binding => ({ id: binding.id, expression: binding.combo }));
    if (event && shortcut?.kind === 'mouse') observeFlags(event);
    if (observedFlags) input.observeModifiers(observedModifiers, observedFlags,
      shortcut?.kind === 'key' && shortcut.phase === 'up' ? shortcutKeyEventId(shortcut) : undefined);
    const result = shortcut ? input.handle(shortcut, matchable) : input.advance(started, matchable);
    const pending = result.pending?.next ?? empty;
    schedulePending(result);
    if (event && result.consumed && event.cancelable) event.preventDefault();
    if (shortcut?.kind === 'mouse') {
      preventedMouse = result.consumed ? { button: shortcut.button, until: now() + 750 } : undefined;
    }
    executeResult(result, frame, active);
    // An unwrapped native button may otherwise repeat its browser click.
    // Only veto the default after the engine and the owning UI have had
    // their chance, never stopping propagation or redispatching input.
    if (event && shortcut?.kind === 'key' && 'repeat' in event && event.repeat) {
      suppressRawRepeatedButtonClick(event, focus);
    }
    if (trace) {
      const selected = active.find(binding => binding.id === result.matched.at(-1));
      publishShortcutDiagnostics({
        context: frame.context.values,
        pending, selectedId: selected?.id, durationMs: now() - started,
        bindings: traces.map(item => item.id === selected?.id ? { ...item, reason: 'selected' } :
          item.reason !== 'eligible' ? item :
          selected && gestureConflictKind(item.combo, selected.combo, options.platform) === 'exact' ? { ...item, reason: 'lower precedence' } :
          { ...item, reason: result.pending ? 'eligible; input pending' : 'eligible; different gesture' }),
      });
    }
    return !result.consumed && result.matched.length === 0 && !result.pending;
  }

  function executeResult(result: InputResult, frame: BrowserContext, active: readonly EffectiveKeybinding[]) {
    for (const id of result.matched) {
      const binding = active.find(candidate => candidate.id === id);
      if (binding) options.execute(binding, frame.context);
    }
  }

  const keyboard = (e: KeyboardEvent) => {
    const fallback = localActivationFallbacks.get(e);
    localActivationFallbacks.delete(e);
    if (unsafeKeyboard(e)) { reset(); return; }
    // Only the shared Button's native-click veto may coexist with an explicit
    // Repeat binding; input already owned by other components is still out.
    if (e.defaultPrevented && !takeSuppressedButtonClick(e)) {
      if (!shortcutKeyFromEvent(e, options.platform === 'mac').modifier || inactive()) { reset(); return; }
      const frame = options.snapshot(shortcutFocusedElement(e, doc));
      if (frame.context.protectedInput) { reset(); return; }
      if (epoch !== undefined && epoch !== frame.epoch) {
        reset();
        observePhysicalModifier(e); // The current press belongs to the new scope, older presses do not.
      }
      epoch = frame.epoch;
      // A native-owned modifier is a passive member of a later eligible
      // chord, never a dispatch trigger. Preserve sequence ownership while
      // cancelling any no-longer-valid hold/tap.
      if (observedFlags) schedulePending(input.observeModifiers(observedModifiers, observedFlags, undefined, true));
      return;
    }
    const shortcut = {
      kind: 'key' as const, phase: e.type === 'keydown' ? 'down' as const : 'up' as const, at: now(),
      key: e.key, code: e.code, location: e.location, repeat: e.repeat, ...flags(e),
    };
    const unclaimed = process(e, shortcut);
    if (unclaimed && fallback && !e.defaultPrevented) {
      if (input.ownsDeferredActivation(shortcut)) e.preventDefault();
      else fallback();
    }
  };
  const mouse = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button === 0) return;
    process(e, { kind: 'mouse', at: now(), button: e.button, ...flags(e) });
  };
  const afterMouse = (e: MouseEvent) => {
    if (preventedMouse && preventedMouse.until > now() && preventedMouse.button === e.button) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'auxclick') preventedMouse = undefined;
    }
  };
  const blur = () => { composing = false; reset(); };
  const composeStart = () => { composing = true; reset(); };
  const composeEnd = () => { composing = false; reset(); };
  const visibility = () => { if (doc.visibilityState === 'hidden') blur(); };
  const deactivate = options.onResetNeeded?.(reset);
  doc.addEventListener('keydown', observePhysicalModifier, true);
  doc.addEventListener('keyup', observePhysicalModifier, true);
  win.addEventListener('keydown', keyboard);
  win.addEventListener('keyup', keyboard);
  win.addEventListener('mousedown', mouse);
  win.addEventListener('contextmenu', afterMouse, true);
  win.addEventListener('auxclick', afterMouse, true);
  win.addEventListener('blur', blur);
  doc.addEventListener('focusin', reset, true);
  doc.addEventListener('compositionstart', composeStart, true);
  doc.addEventListener('compositionend', composeEnd, true);
  doc.addEventListener('visibilitychange', visibility);
  return () => {
    reset();
    deactivate?.();
    doc.removeEventListener('keydown', observePhysicalModifier, true);
    doc.removeEventListener('keyup', observePhysicalModifier, true);
    win.removeEventListener('keydown', keyboard);
    win.removeEventListener('keyup', keyboard);
    win.removeEventListener('mousedown', mouse);
    win.removeEventListener('contextmenu', afterMouse, true);
    win.removeEventListener('auxclick', afterMouse, true);
    win.removeEventListener('blur', blur);
    doc.removeEventListener('focusin', reset, true);
    doc.removeEventListener('compositionstart', composeStart, true);
    doc.removeEventListener('compositionend', composeEnd, true);
    doc.removeEventListener('visibilitychange', visibility);
  };
}
