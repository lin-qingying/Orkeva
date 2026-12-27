import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { isTopPopoverLayer, popPopoverLayer, pushPopoverLayer, restoreOwningDialogVisibleFocus, useDialogOwnedPortal } from './dialog-layer';
import { isVisibleOnScreen, observeAnchorVisibility, restoreVisibleFocus } from './focus-visibility';

import { isProtectedEditorKey } from './editor-composition';
import { consumeOwnedEscape } from './native-activation';

const noPosition = () => {};

export function plainPopoverKey(event: KeyboardEvent, composing = false): boolean {
  return !event.defaultPrevented && !isProtectedEditorKey(event, composing) &&
    !event.altKey && !event.ctrlKey && !event.metaKey;
}

/** Shared lifecycle for anchored listboxes/comboboxes. Navigation and activation
 * are handled by the controls, never a window Enter/arrow handler. */
export function useAnchoredPopover({
  id, open, mounted, trigger, panel, onClose, onEscape, position = noPosition, focusOnOpen = false, returnFocusFallback,
}: {
  id: string; open: boolean; mounted: boolean; trigger: RefObject<HTMLElement | null>; panel: RefObject<HTMLElement | null>;
  onClose: () => void; onEscape?: () => boolean; position?: () => void; focusOnOpen?: boolean;
  returnFocusFallback?: RefObject<HTMLElement | null>;
}) {
  useDialogOwnedPortal(panel, mounted);
  const closing = useRef(false);
  const composing = useRef<EventTarget | null>(null);
  const latest = useRef({ open, onClose, onEscape, position });
  latest.current = { open, onClose, onEscape, position };
  const owns = useCallback((target: EventTarget | null) => target instanceof Node &&
    Boolean(trigger.current?.contains(target) || panel.current?.contains(target)), [trigger, panel]);
  const close = useCallback((restoreFocus = false) => {
    if (!latest.current.open || closing.current) return false;
    closing.current = true;
    const control = trigger.current;
    const surface = panel.current;
    const active = (control ?? surface)?.ownerDocument.activeElement ?? null;
    const anchorVisible = !restoreFocus || Boolean(control && isVisibleOnScreen(control));
    if (restoreFocus && owns(active) && isTopPopoverLayer(id)) {
      if (!restoreVisibleFocus(anchorVisible ? control : null, returnFocusFallback?.current)) {
        restoreOwningDialogVisibleFocus(surface);
      }
    }
    latest.current.onClose();
    // Selection callers must not accept an action from a stale portal that
    // closed only because its original trigger became unavailable.
    return anchorVisible;
  }, [id, owns, panel, returnFocusFallback, trigger]);
  const ownsFocus = useCallback(() => {
    const control = trigger.current;
    return Boolean(latest.current.open && !closing.current && isTopPopoverLayer(id) &&
      control && owns(control.ownerDocument.activeElement));
  }, [id, owns, trigger]);
  const hasLiveAnchor = useCallback(() => {
    const control = trigger.current;
    if (control && isVisibleOnScreen(control)) return true;
    close(true);
    return false;
  }, [close, trigger]);
  const ownsKey = useCallback((event: KeyboardEvent) =>
    ownsFocus() && owns(event.target) && plainPopoverKey(event, composing.current === event.target) &&
    hasLiveAnchor(), [ownsFocus, owns, hasLiveAnchor]);

  useLayoutEffect(() => {
    if (!open) {
      closing.current = false;
      composing.current = null;
      return;
    }
    if (hasLiveAnchor()) latest.current.position();
  }, [open, position, hasLiveAnchor]);

  useLayoutEffect(() => {
    const control = trigger.current;
    const surface = panel.current;
    const doc = control?.ownerDocument;
    const win = doc?.defaultView;
    if (!mounted || !control || !surface || !doc || !win || closing.current) return;
    if (!hasLiveAnchor()) return;
    composing.current = null;
    pushPopoverLayer(id, surface);
    if (focusOnOpen && owns(doc.activeElement)) {
      surface.querySelector<HTMLElement>('[data-popup-initial-focus]')?.focus({ preventScroll: true });
    }
    const outside = (event: Event) => { if (!owns(event.target)) close(); };
    const preflightPointer = (event: Event) => {
      if (!(event.target instanceof Node) || !surface.contains(event.target)) return;
      if (event instanceof PointerEvent && event.type === 'pointermove' &&
          !(event.target instanceof Element && event.target.hasPointerCapture(event.pointerId))) return;
      if (closing.current || !hasLiveAnchor()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const blur = () => close();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.shiftKey || !ownsKey(event)) return;
      if (consumeOwnedEscape(event) && latest.current.onEscape?.() !== true) close(true);
    };
    const beginInput = (event: CompositionEvent) => { if (owns(event.target)) composing.current = event.target; };
    const endInput = (event: CompositionEvent) => { if (composing.current === event.target) composing.current = null; };
    const reposition = (event: Event) => {
      if (!(event.target instanceof Node) || !surface.contains(event.target)) {
        if (hasLiveAnchor()) latest.current.position();
      }
    };
    const stopObserving = observeAnchorVisibility(control, () => close(true));
    doc.addEventListener('pointerdown', preflightPointer, true);
    doc.addEventListener('click', preflightPointer, true);
    surface.addEventListener('pointermove', preflightPointer, true);
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside);
    doc.addEventListener('compositionstart', beginInput, true);
    doc.addEventListener('compositionend', endInput, true);
    win.addEventListener('keydown', escape, true);
    win.addEventListener('blur', blur);
    win.addEventListener('resize', reposition);
    win.addEventListener('scroll', reposition, true);
    win.visualViewport?.addEventListener('resize', reposition);
    win.visualViewport?.addEventListener('scroll', reposition);
    return () => {
      stopObserving();
      popPopoverLayer(id);
      doc.removeEventListener('pointerdown', preflightPointer, true);
      doc.removeEventListener('click', preflightPointer, true);
      surface.removeEventListener('pointermove', preflightPointer, true);
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside);
      doc.removeEventListener('compositionstart', beginInput, true);
      doc.removeEventListener('compositionend', endInput, true);
      win.removeEventListener('keydown', escape, true);
      win.removeEventListener('blur', blur);
      win.removeEventListener('resize', reposition);
      win.removeEventListener('scroll', reposition, true);
      win.visualViewport?.removeEventListener('resize', reposition);
      win.visualViewport?.removeEventListener('scroll', reposition);
    };
  }, [id, mounted, trigger, panel, focusOnOpen, owns, ownsKey, close, hasLiveAnchor]);
  return { close, ownsFocus, ownsKey };
}
