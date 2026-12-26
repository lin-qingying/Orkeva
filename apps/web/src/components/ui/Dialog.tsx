import { useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useI18n } from '../../subsystems/i18n';
import { IconButton } from './ActionButton';
import { focusWithinSurface, restoreVisibleFocus } from './focus-visibility';
import { consumeOwnedEscape } from './native-activation';
import { isShortcutCaptureActive } from '../../subsystems/keybindings/recording';

import {
  DialogFocusScope, isOwnedDialogPortal, isTopDialog, offerDialogFocusHandoff, ownsDialogEscape, registerDialogLayer,
  takeDialogFocusHandoff, topDialogFor,
} from './dialog-layer';

export {
  hasOpenDialogs, hasOpenPopovers, isTopPopoverLayer, ownsDialogFocus, popPopoverLayer, pushPopoverLayer, useDialogOwnedPortal,
} from './dialog-layer';
export type { DialogLayer } from './dialog-layer';
import type { DialogLayer } from './dialog-layer';

const focusable = 'button, [href], input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';

function isPresentFocusTarget(node: HTMLElement) {
  return node.isConnected && !node.closest('[inert],[hidden]') && node.getClientRects().length > 0;
}

function isDisabledFocusTarget(node: HTMLElement) {
  return node.matches(':disabled,[aria-disabled="true"]');
}

function isVisibleFocusTarget(node: HTMLElement) {
  return isPresentFocusTarget(node) && !isDisabledFocusTarget(node);
}

function visibleTabStops(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>(focusable)]
    .filter(node => node.tabIndex >= 0 && isVisibleFocusTarget(node));
}

type DialogName =
  | { hideHeader?: false; title: string; ariaLabel?: string }
  | { hideHeader: true; title?: never; ariaLabel: string };

type DialogProps = DialogName & {
  open: boolean;
  onClose: () => void;
  onEscape?: (event: KeyboardEvent) => void;
  /** Leave Escape to a scoped shortcut owner; the surface remains modal. */
  delegateEscape?: boolean;
  layerRef?: Ref<DialogLayer>;
  /** Redirect focus of the bare panel, never of one of its controls. */
  panelFocusTarget?: RefObject<HTMLElement | null>;
  description?: string;
  /** Reference body text when it provides the short accessible description. */
  descriptionId?: string;
  maxWidthClass?: string;
  children: ReactNode;
  closeLabel?: string;
  /** A pending non-cancellable action retains modal ownership without advertising dismissal. */
  dismissDisabled?: boolean;
  /** System context name for modal-specific command eligibility, not a user-facing label. */
  focusScopeName?: string;
  nested?: boolean;
  returnFocus?: HTMLElement | null;
  /** An explicit navigation may focus its current destination after this panel is removed.
   *  A missing/ineligible destination retains the ordinary opener/fallback policy. */
  resolveExitFocus?: (doc: Document) => HTMLElement | null;
  /** Give an explicit pending opener one paint to enable after an async controller settles. */
  returnFocusAfterCommit?: boolean;
  /** Both presentations have the same modal semantics and foreground policy. */
  presentation?: 'center' | 'drawer';
};

export function Dialog({
  open,
  onClose,
  onEscape,
  delegateEscape = false,
  layerRef,
  panelFocusTarget,
  title,
  description,
  descriptionId,
  maxWidthClass = 'max-w-[540px]',
  children,
  hideHeader = false,
  ariaLabel,
  closeLabel,
  dismissDisabled = false,
  focusScopeName,
  nested = false,
  returnFocus,
  resolveExitFocus,
  returnFocusAfterCommit = false,
  presentation = 'center',
}: DialogProps) {
  const { t } = useI18n();
  const id = useId();
  const parentScope = useContext(DialogFocusScope);
  const childScope = useMemo(() => [...parentScope, id], [id, parentScope]);
  const panelRef = useRef<HTMLDivElement>(null);
  const exitFocus = useRef(resolveExitFocus);
  exitFocus.current = resolveExitFocus;
  const backdropPointer = useRef<number | null>(null);
  const opening = useRef<{ panel: HTMLElement; opener: HTMLElement | null; awaitOpener: boolean; handoff?: boolean }>(null);
  const logicalFocusEvent = useRef<FocusEvent | undefined>(undefined);
  const ownedPortalFocus = useRef<HTMLElement | null>(null);
  const recentFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const doc = panel.ownerDocument;
    const win = doc.defaultView;
    const active = doc.activeElement;
    if (opening.current?.panel !== panel) {
      const handoff = takeDialogFocusHandoff(doc, panel);
      opening.current = { panel, opener: returnFocus ?? handoff?.opener ?? (active instanceof HTMLElement ? active : null),
        awaitOpener: returnFocus ? returnFocusAfterCommit : Boolean(handoff?.awaitOpener) };
    }
    const { opener, awaitOpener } = opening.current;
    const first = () => {
      const preferred = panel.querySelector<HTMLElement>('[data-dialog-initial-focus]');
      return preferred && isVisibleFocusTarget(preferred) ? preferred : visibleTabStops(panel)[0] ?? panel;
    };
    const restoreInside = () => {
      const last = recentFocus.current;
      (last && panel.contains(last) && isVisibleFocusTarget(last) ? last : first()).focus({ preventScroll: true });
    };
    const restoreVisibleInside = () => {
      const last = recentFocus.current;
      return restoreVisibleFocus(
        last && panel.contains(last) ? last : null,
        panel.querySelector<HTMLElement>('[data-dialog-initial-focus]'),
        ...visibleTabStops(panel),
        panelFocusTarget ? panelFocusTarget.current : panel,
      );
    };
    const unregister = registerDialogLayer({ id, name: focusScopeName, ancestors: parentScope, panel,
      baseZ: presentation === 'drawer' ? 40 : 50, refocus: restoreInside, refocusVisible: restoreVisibleInside });
    if (isTopDialog(id) && !panel.contains(active)) first().focus({ preventScroll: true });
    let recoveryFrame: number | undefined;
    const focusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!isTopDialog(id) || !(target instanceof HTMLElement)) return;
      if (panel.contains(target)) {
        recentFocus.current = target;
        ownedPortalFocus.current = null;
      } else if (logicalFocusEvent.current === event || isOwnedDialogPortal(id, target)) {
        ownedPortalFocus.current = target;
      } else restoreInside();
    };
    const focusOut = (event: FocusEvent) => {
      // Never focus a fallback in the middle of a native focus transfer.
      const target = event.target;
      // Portal teardown may unregister its root before native focusout.
      // Only the exact element already observed by this Dialog still counts.
      if (event.relatedTarget || !win || !isTopDialog(id) || !(target instanceof Node) ||
          (target !== ownedPortalFocus.current && !panel.contains(target) && !isOwnedDialogPortal(id, target))) return;
      if (recoveryFrame !== undefined) win.cancelAnimationFrame(recoveryFrame);
      recoveryFrame = win.requestAnimationFrame(() => {
        recoveryFrame = undefined;
        if (panel.isConnected && doc.hasFocus() && isTopDialog(id) && doc.activeElement === doc.body) restoreInside();
      });
    };
    const portalTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !isTopDialog(id) || ownedPortalFocus.current !== doc.activeElement) return;
      // A menu may handle Tab itself. Do not traverse from a separate DOM subtree.
      event.preventDefault();
      const tabs = visibleTabStops(panel);
      focusWithinSurface(event.shiftKey ? tabs.at(-1) ?? panel : tabs[0] ?? panel, panel);
    };
    doc.addEventListener('focusin', focusIn);
    doc.addEventListener('focusout', focusOut);
    doc.addEventListener('keydown', portalTab);
    return () => {
      doc.removeEventListener('focusin', focusIn);
      doc.removeEventListener('focusout', focusOut);
      doc.removeEventListener('keydown', portalTab);
      if (recoveryFrame !== undefined) win?.cancelAnimationFrame(recoveryFrame);
      unregister();
      if (opener && opening.current?.panel === panel && opening.current.handoff) {
        opening.current.handoff = false;
        offerDialogFocusHandoff(panel, opener, awaitOpener);
      }
      recentFocus.current = ownedPortalFocus.current = null;
      // StrictMode can reattach the effect without removing the panel. Never
      // jump to the old trigger if another control intentionally gained focus.
      let returnLayer: ReturnType<typeof topDialogFor> | null = null;
      const restoreAfterRemoval = (frame = 0) => {
        const nextFrame = () => win?.requestAnimationFrame(() => restoreAfterRemoval(frame + 1));
        if (panel.isConnected) {
          if (frame === 0) nextFrame();
          return;
        }
        if (frame > 0 && !doc.hasFocus()) return;
        const focus = doc.activeElement;
        if (focus && focus !== doc.body && !panel.contains(focus)) return;
        const top = topDialogFor(doc);
        if (returnLayer === null) returnLayer = top;
        else if (returnLayer !== top) return;
        // An explicitly requested destination is eligible only after the
        // foreground layer is gone. Never move focus that someone already owns.
        const destination = doc.hasFocus() ? exitFocus.current?.(doc) : null;
        if (destination && (!top || top.panel.contains(destination) || isOwnedDialogPortal(top.id, destination)) &&
            restoreVisibleFocus(destination)) return;
        if (opener && isPresentFocusTarget(opener) &&
            (!top || top.panel.contains(opener) || isOwnedDialogPortal(top.id, opener))) {
          // A confirmed native action may temporarily be ARIA-disabled
          // while its receipt is pending. Restore its exact existing focus
          // rather than treating it like a natively disabled/missing button.
          // Initial focus and Tab traversal still exclude disabled actions.
          const pendingOpener = opener.matches('[aria-busy="true"][aria-disabled="true"]:not(:disabled)');
          if (!isDisabledFocusTarget(opener) || pendingOpener) {
            opener.focus({ preventScroll: true });
            // A real focus() can be ignored during a just-revealed layout.
            // Retry only while the same eligible opener still leaves focus on body.
            if (doc.activeElement === doc.body && doc.hasFocus() && win && frame < 2) {
              nextFrame();
              return;
            }
          } else if (awaitOpener && frame === 0 && win) {
            // The chooser's async caller gets one frame to re-enable its opener.
            nextFrame();
            return;
          }
        }
        if (doc.activeElement === doc.body) top?.refocus();
      };
      queueMicrotask(restoreAfterRemoval);
    };
  }, [id, open, focusScopeName, parentScope, presentation, panelFocusTarget]);
  const handlers = useRef({ onClose, onEscape, delegateEscape, dismissDisabled });
  handlers.current = { onClose, onEscape, delegateEscape, dismissDisabled };
  useImperativeHandle(layerRef, () => ({
    isTopmost: () => ownsDialogEscape(id),
    handoffReturnFocus: () => {
      if (ownsDialogEscape(id) && opening.current) opening.current.handoff = true;
    },
  }), [id]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab' && isTopDialog(id) && panelRef.current) {
        const panel = panelRef.current;
        const tabs = visibleTabStops(panel);
        const active = document.activeElement;
        if (active === ownedPortalFocus.current) return;
        const first = tabs[0];
        const last = tabs.at(-1);
        if (!first || !last || !panel.contains(active) ||
            (active instanceof HTMLElement && !tabs.includes(active)) ||
            (e.shiftKey ? active === first : active === last)) {
          e.preventDefault();
          focusWithinSurface(e.shiftKey ? last ?? panel : first ?? panel, panel);
        }
        return;
      }
      if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ownsDialogEscape(id)) {
        // Recording a shortcut owns Escape (cancel recording), not dialog closing.
        const current = handlers.current;
        if (isShortcutCaptureActive() || current.delegateEscape) return;
        if (!consumeOwnedEscape(e) || current.dismissDisabled) return;
        if (current.onEscape) current.onEscape(e);
        else current.onClose();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [id, open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className={presentation === 'drawer'
        ? 'fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[2px]'
        : `fixed inset-0 z-50 flex items-center justify-center p-4 ${nested ? 'bg-black/34' : 'bg-black/48 backdrop-blur-[2px]'}`}
      onPointerDownCapture={e => {
        // Record ownership before a portaled menu's outside handler dismisses.
        backdropPointer.current = e.isPrimary && e.button === 0 && e.target === e.currentTarget && ownsDialogEscape(id)
          ? e.pointerId : null;
      }}
      onPointerUpCapture={e => {
        if (e.pointerId !== backdropPointer.current || e.target !== e.currentTarget) backdropPointer.current = null;
      }}
      onPointerCancel={() => { backdropPointer.current = null; }}
      onClick={e => {
        const completedBackdropPress = backdropPointer.current !== null;
        backdropPointer.current = null;
        // Keep the workbench inert for the complete pointer gesture.
        if (!dismissDisabled && completedBackdropPress && e.target === e.currentTarget && ownsDialogEscape(id)) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : id + '-title'}
        aria-describedby={descriptionId ?? (!hideHeader && description ? id + '-description' : undefined)}
        tabIndex={-1}
        onFocusCapture={event => { logicalFocusEvent.current = event.nativeEvent; }}
        onFocus={panelFocusTarget ? event => {
          const panel = event.currentTarget;
          const target = panelFocusTarget.current;
          if (event.target === panel && target && target !== panel && panel.contains(target) &&
              !target.matches(':disabled,[aria-disabled="true"]')) target.focus({ preventScroll: true });
        } : undefined}
        className={presentation === 'drawer'
          ? `orkeva-panel-in flex h-full w-full ${maxWidthClass} flex-col border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl`
          : `orkeva-dialog-in w-full ${maxWidthClass} overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dialog)]`}
      >
        {!hideHeader && (
          <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div className="min-w-0">
              {title && (
                <h2 id={id + '-title'} className="truncate text-ui-14-5px font-semibold text-[var(--text-primary)]">
                  {title}
                </h2>
              )}
              {description && (
                <p id={id + '-description'} className="mt-0.5 truncate text-ui-12px text-[var(--text-muted)]">
                  {description}
                </p>
              )}
            </div>
            <IconButton label={closeLabel ?? t('common.close')} size="xs" disabled={dismissDisabled}
              icon={<X className="h-4 w-4" />} onClick={onClose} />
          </div>
        )}
        <DialogFocusScope.Provider value={childScope}>{children}</DialogFocusScope.Provider>
      </div>
    </div>,
    document.body,
  );
}
