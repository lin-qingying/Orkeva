import { useEffect, useRef, useState, type CompositionEvent, type FocusEvent, type KeyboardEvent as ReactKeyEvent } from 'react';
import { useEditorComposition } from './editor-composition';
import { fixedConfirmationModifier, fixedEditorConfirmation, fixedEditorConfirmationDecision, type FixedEditorShortcut } from './fixed-editor-shortcut';

type Editor = HTMLInputElement | HTMLTextAreaElement;
type Modifier = NonNullable<ReturnType<typeof fixedConfirmationModifier>>;

function usable(element: Editor) {
  const doc = element.ownerDocument;
  return element.isConnected && doc.activeElement === element && !doc.hidden && doc.hasFocus() && !element.closest('[inert]');
}

/** One field owns both the local shortcut and its presentation. Only modifier state is observed. */
export function useFixedEditorConfirmation<T extends Editor>(enabled: boolean) {
  const compose = useEditorComposition();
  const claimedEnter = useRef(false);
  const [owner, setOwner] = useState<T | null>(null);
  const [available, setAvailable] = useState(false);
  const [held, setHeld] = useState<Modifier | undefined>();
  useEffect(() => {
    if (!owner) return;
    const doc = owner.ownerDocument;
    const win = doc.defaultView;
    const reset = () => { claimedEnter.current = false; setHeld(undefined); setAvailable(false); };
    const sync = () => { setHeld(undefined); setAvailable(usable(owner) && !compose.isActive(owner)); };
    win?.addEventListener('blur', reset);
    win?.addEventListener('focus', sync);
    doc.addEventListener('visibilitychange', sync);
    return () => {
      win?.removeEventListener('blur', reset);
      win?.removeEventListener('focus', sync);
      doc.removeEventListener('visibilitychange', sync);
    };
  }, [owner]);
  useEffect(() => { if (!enabled) setHeld(undefined); }, [enabled]);

  const reflect = (event: ReactKeyEvent<T>, down: boolean) => {
    const native = event.nativeEvent;
    const canHint = enabled && usable(event.currentTarget) && !compose.isProtected(event);
    const modifier = /^(Control|Meta|OS|Alt|Shift)$/.test(native.key);
    setHeld(canHint && (!down || modifier || native.key === 'Enter') ? fixedConfirmationModifier(native) : undefined);
  };
  const shortcut: FixedEditorShortcut | undefined = enabled && available && owner && usable(owner)
    ? held ? { ...fixedEditorConfirmation, combo: held + '+Enter', matched: [0] } : fixedEditorConfirmation
    : undefined;
  const bind = (activate: () => void, other?: (event: ReactKeyEvent<T>) => void) => ({
    onFocus: (event: FocusEvent<T>) => { setOwner(event.currentTarget); setAvailable(usable(event.currentTarget)); },
    onBlur: (event: FocusEvent<T>) => {
      claimedEnter.current = false; compose.bindings.onBlur(event); setOwner(null); setHeld(undefined); setAvailable(false);
    },
    onCompositionStart: (event: CompositionEvent<T>) => {
      claimedEnter.current = false; compose.bindings.onCompositionStart(event); setHeld(undefined); setAvailable(false);
    },
    onCompositionEnd: (event: CompositionEvent<T>) => {
      compose.bindings.onCompositionEnd(event); setHeld(undefined); setAvailable(usable(event.currentTarget));
    },
    onKeyUp: (event: ReactKeyEvent<T>) => {
      if (event.key === 'Enter') claimedEnter.current = false;
      reflect(event, false);
    },
    onKeyDown: (event: ReactKeyEvent<T>) => {
      reflect(event, true);
      if (event.defaultPrevented || compose.isProtected(event) || !usable(event.currentTarget)) return;
      const decision = fixedEditorConfirmationDecision(event.nativeEvent);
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
  return { shortcut, bind };
}
