import { useEffect, useRef, useState, type CompositionEvent, type FocusEvent, type KeyboardEvent as ReactKeyEvent } from 'react';
import { useEditorComposition } from './editor-composition';
import { fixedConfirmationModifier, fixedEditorConfirmation, fixedEditorConfirmationDecision, fixedPlainEditorConfirmation, type FixedEditorShortcut } from './fixed-editor-shortcut';

type Editor = HTMLInputElement | HTMLTextAreaElement;
type Modifier = NonNullable<ReturnType<typeof fixedConfirmationModifier>>;

function usable(element: Editor) {
  const doc = element.ownerDocument;
  return element.isConnected && doc.activeElement === element && !doc.hidden && doc.hasFocus() && !element.closest('[inert]');
}

/** One field owns both the local shortcut and its presentation. Only the owning field’s activation/held state is observed. */
export function useFixedEditorConfirmation<T extends Editor>(enabled: boolean,
  mode: 'command' | 'plain' = 'command', ownsLayer: () => boolean = () => true) {
  const compose = useEditorComposition();
  const claimedEnter = useRef(false);
  const [owner, setOwner] = useState<T | null>(null);
  const [available, setAvailable] = useState(false);
  const [held, setHeld] = useState<Modifier | undefined>();
  const [heldEnter, setHeldEnter] = useState(false);
  useEffect(() => {
    if (!owner) return;
    const doc = owner.ownerDocument;
    const win = doc.defaultView;
    const reset = () => { claimedEnter.current = false; setHeld(undefined); setHeldEnter(false); setAvailable(false); };
    const sync = () => { setHeld(undefined); setHeldEnter(false); setAvailable(usable(owner) && !compose.isActive(owner)); };
    win?.addEventListener('blur', reset);
    win?.addEventListener('focus', sync);
    doc.addEventListener('visibilitychange', sync);
    return () => {
      win?.removeEventListener('blur', reset);
      win?.removeEventListener('focus', sync);
      doc.removeEventListener('visibilitychange', sync);
    };
  }, [owner]);
  useEffect(() => { if (!enabled) { setHeld(undefined); setHeldEnter(false); } }, [enabled]);

  const reflect = (event: ReactKeyEvent<T>, down: boolean) => {
    const native = event.nativeEvent;
    const ownerAvailable = usable(event.currentTarget) && !compose.isProtected(event) && ownsLayer();
    const canHint = enabled && ownerAvailable;
    if (mode === 'plain') {
      setAvailable(ownerAvailable);
      setHeldEnter(canHint && down && fixedPlainEditorConfirmation.decision(native) !== 'pass');
      return;
    }
    const modifier = /^(Control|Meta|OS|Alt|Shift)$/.test(native.key);
    setHeld(canHint && (!down || modifier || native.key === 'Enter') ? fixedConfirmationModifier(native) : undefined);
  };
  const shortcut: FixedEditorShortcut | undefined = enabled && available && owner && usable(owner) && ownsLayer()
    ? mode === 'plain'
      ? heldEnter ? { ...fixedPlainEditorConfirmation, matched: [0] } : fixedPlainEditorConfirmation
      : held ? { ...fixedEditorConfirmation, combo: held + '+Enter', matched: [0] } : fixedEditorConfirmation
    : undefined;
  const bind = (activate: () => void, other?: (event: ReactKeyEvent<T>) => void) => ({
    onFocus: (event: FocusEvent<T>) => { setOwner(event.currentTarget); setAvailable(usable(event.currentTarget)); },
    onBlur: (event: FocusEvent<T>) => {
      claimedEnter.current = false; compose.bindings.onBlur(event); setOwner(null); setHeld(undefined); setHeldEnter(false); setAvailable(false);
    },
    onCompositionStart: (event: CompositionEvent<T>) => {
      claimedEnter.current = false; compose.bindings.onCompositionStart(event); setHeld(undefined); setHeldEnter(false); setAvailable(false);
    },
    onCompositionEnd: (event: CompositionEvent<T>) => {
      compose.bindings.onCompositionEnd(event); setHeld(undefined); setHeldEnter(false); setAvailable(usable(event.currentTarget));
    },
    onKeyUp: (event: ReactKeyEvent<T>) => {
      if (event.key === 'Enter') claimedEnter.current = false;
      reflect(event, false);
    },
    onKeyDown: (event: ReactKeyEvent<T>) => {
      reflect(event, true);
      if (event.defaultPrevented || compose.isProtected(event) || !usable(event.currentTarget) || !ownsLayer()) return;
      const decision = mode === 'plain' ? compose.plainEnterDecision(event) : fixedEditorConfirmationDecision(event.nativeEvent);
      if (decision === 'pass' || (!enabled && !(claimedEnter.current && decision === 'repeat'))) {
        other?.(event); return;
      }
      event.preventDefault();
      if (decision === 'activate') {
        claimedEnter.current = true;
        activate();
      }
    },
  });
  return { shortcut, bind, composition: compose };
}
