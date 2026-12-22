import { createContext, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useI18n } from '../../subsystems/i18n';
import { IconButton } from './ActionButton';
import { isShortcutCaptureActive } from '../../subsystems/keybindings/recording';

/**
 * Tracks nested open dialogs & popovers so pressing Escape ONLY closes the topmost
 * popover or dialog instead of slamming parent dialogs shut simultaneously.
 */
type DialogEntry = { id: string; name?: string; ancestors: readonly string[]; panel: HTMLDivElement; isolated: boolean };
type FocusScope = { isolated: boolean; ancestors: readonly string[] };
const emptyScope: FocusScope = { isolated: false, ancestors: [] };
const FocusScopeContext = createContext(emptyScope);
const dialogStack: DialogEntry[] = [];
const popoverStack: string[] = [];
const inertClaims = new WeakMap<HTMLElement, { previous: boolean; count: number }>();
const ownedPortals = new Map<string, Set<HTMLElement>>();

/** Bind a body portal to its React-owned dialog before the portal takes focus. */
export function useDialogOwnedPortal(ref: RefObject<HTMLElement | null>) {
  const scope = useContext(FocusScopeContext);
  const owner = scope.ancestors.at(-1);
  useLayoutEffect(() => {
    const portal = ref.current;
    if (!owner || !portal) return;
    const portals = ownedPortals.get(owner) ?? new Set<HTMLElement>();
    portals.add(portal);
    ownedPortals.set(owner, portals);
    return () => {
      portals.delete(portal);
      if (!portals.size && ownedPortals.get(owner) === portals) ownedPortals.delete(owner);
    };
  }, [owner, ref]);
}

export function hasOpenDialogs(): boolean {
  return dialogStack.length > 0;
}

export function pushPopoverLayer(id: string): void {
  if (!popoverStack.includes(id)) popoverStack.push(id);
}

export function popPopoverLayer(id: string): void {
  const idx = popoverStack.lastIndexOf(id);
  if (idx >= 0) popoverStack.splice(idx, 1);
}

export function hasOpenPopovers(): boolean {
  return popoverStack.length > 0;
}

export type DialogLayer = { isTopmost: () => boolean };

function isTopDialog(id: string) {
  return dialogStack.at(-1)?.id === id;
}

function ownsEscape(id: string) {
  return !hasOpenPopovers() && isTopDialog(id);
}

export function ownsDialogFocus(name: string, element: Element | null): boolean {
  const layer = dialogStack.at(-1);
  return Boolean(layer && layer.name === name && element && !hasOpenPopovers() && layer.panel.contains(element));
}

function isolateSiblings(panel: HTMLElement, id: string) {
  const overlay = panel.parentElement;
  const siblings = Array.from(panel.ownerDocument.body.children).filter((node): node is HTMLElement =>
    node instanceof HTMLElement && node !== overlay && !node.contains(panel) &&
    !node.dataset.dialogAncestors?.split(' ').includes(id));
  for (const sibling of siblings) {
    const claim = inertClaims.get(sibling);
    if (claim) claim.count++;
    else inertClaims.set(sibling, { previous: sibling.inert, count: 1 });
    sibling.inert = true;
  }
  return () => {
    for (const sibling of siblings) {
      const claim = inertClaims.get(sibling);
      if (claim && --claim.count === 0) {
        sibling.inert = claim.previous;
        inertClaims.delete(sibling);
      }
    }
  };
}

const focusable = 'button, [href], input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';

function isVisibleFocusTarget(node: HTMLElement) {
  return node.isConnected && !node.matches(':disabled,[aria-disabled="true"]') &&
    !node.closest('[inert],[hidden]') && node.getClientRects().length > 0;
}

function visibleTabStops(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>(focusable)]
    .filter(node => node.tabIndex >= 0 && isVisibleFocusTarget(node));
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
  onEscape?: (event: KeyboardEvent) => void;
  /** Leave Escape to a scoped shortcut owner; normal focus trapping still applies. */
  delegateEscape?: boolean;
  layerRef?: Ref<DialogLayer>;
  /** Redirect focus of the bare panel, never of one of its controls. */
  panelFocusTarget?: RefObject<HTMLElement | null>;
  title?: string;
  description?: string;
  maxWidthClass?: string;
  children: ReactNode;
  hideHeader?: boolean;
  ariaLabel?: string;
  closeLabel?: string;
  trapFocus?: boolean;
  /** Inert background plus focus recovery; dialogs owned by this subtree inherit it. */
  isolateFocus?: boolean;
  /** System context name for modal-specific command eligibility, not a user-facing label. */
  focusScopeName?: string;
  nested?: boolean;
  returnFocus?: HTMLElement | null;
}

export function Dialog({
  open,
  onClose,
  onEscape,
  delegateEscape = false,
  layerRef,
  panelFocusTarget,
  title,
  description,
  maxWidthClass = 'max-w-[540px]',
  children,
  hideHeader = false,
  ariaLabel,
  closeLabel,
  trapFocus = false,
  isolateFocus = false,
  focusScopeName,
  nested = false,
  returnFocus,
}: DialogProps) {
  const { t } = useI18n();
  const id = useId();
  const parentScope = useContext(FocusScopeContext);
  // The centralized file chooser can be semantically nested in Settings
  // while being mounted alongside it rather than beneath its React context.
  const isolated = isolateFocus || parentScope.isolated ||
    (nested && dialogStack.some(layer => layer.id !== id && layer.isolated));
  const shouldTrap = trapFocus || isolated;
  const childScope = useMemo(() => ({ isolated, ancestors: [...parentScope.ancestors, id] }),
    [id, isolated, parentScope.ancestors]);
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropPointer = useRef<number | null>(null);
  const opening = useRef<{ panel: HTMLElement; opener: HTMLElement | null }>(null);
  const logicalFocusEvent = useRef<FocusEvent | undefined>(undefined);
  const ownedPortalFocus = useRef<HTMLElement | null>(null);
  const recentFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const layer = { id, name: focusScopeName, ancestors: parentScope.ancestors, panel, isolated };
    // Layout effects run from children to parents on a simultaneous mount.
    // Keep an owned child ahead of its parent for both focus and Escape.
    const firstChild = dialogStack.findIndex(candidate => candidate.ancestors.includes(id));
    if (firstChild < 0) dialogStack.push(layer);
    else dialogStack.splice(firstChild, 0, layer);
    return () => {
      const index = dialogStack.indexOf(layer);
      if (index >= 0) dialogStack.splice(index, 1);
    };
  }, [id, open, focusScopeName, parentScope.ancestors, isolated]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !shouldTrap || !panel) return;
    const doc = panel.ownerDocument;
    const win = doc.defaultView;
    const active = doc.activeElement;
    if (opening.current?.panel !== panel) {
      opening.current = { panel, opener: returnFocus ?? (active instanceof HTMLElement ? active : null) };
    }
    const opener = opening.current.opener;
    const first = () => {
      const preferred = panel.querySelector<HTMLElement>('[data-dialog-initial-focus]');
      return preferred && isVisibleFocusTarget(preferred) ? preferred : visibleTabStops(panel)[0] ?? panel;
    };
    if (isTopDialog(id) && !panel.contains(active)) first().focus({ preventScroll: true });
    const releaseIsolation = isolated ? isolateSiblings(panel, id) : undefined;
    let recoveryFrame: number | undefined;
    const restoreInside = () => {
      const last = recentFocus.current;
      (last && panel.contains(last) && isVisibleFocusTarget(last) ? last : first()).focus({ preventScroll: true });
    };
    const focusIn = (event: FocusEvent) => {
      if (!isTopDialog(id) || !(event.target instanceof HTMLElement)) return;
      if (panel.contains(event.target)) {
        recentFocus.current = event.target;
        ownedPortalFocus.current = null;
      } else if (logicalFocusEvent.current === event || [...ownedPortals.get(id) ?? []].some(portal => portal.contains(event.target as Node))) {
        // React-owned menus can be portaled to body without being background.
        ownedPortalFocus.current = event.target;
      } else restoreInside();
    };
    const focusOut = (event: FocusEvent) => {
      // Moving from one menu item to another may temporarily report body.
      // Never focus a fallback in the middle of a native focus transfer.
      if (event.relatedTarget || !win) return;
      if (recoveryFrame !== undefined) win.cancelAnimationFrame(recoveryFrame);
      recoveryFrame = win.requestAnimationFrame(() => {
        recoveryFrame = undefined;
        if (panel.isConnected && doc.hasFocus() && isTopDialog(id) && doc.activeElement === doc.body) restoreInside();
      });
    };
    const portalTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !isTopDialog(id) || ownedPortalFocus.current !== doc.activeElement) return;
      // Nested menus may handle Tab themselves. Otherwise keep the next stop
      // in this modal (the browser sees a portal in a separate DOM subtree).
      event.preventDefault();
      const tabs = visibleTabStops(panel);
      (event.shiftKey ? tabs.at(-1) ?? panel : tabs[0] ?? panel).focus({ preventScroll: true });
    };
    if (isolated) {
      doc.addEventListener('focusin', focusIn);
      doc.addEventListener('focusout', focusOut);
      doc.addEventListener('keydown', portalTab);
    }
    return () => {
      doc.removeEventListener('focusin', focusIn);
      doc.removeEventListener('focusout', focusOut);
      doc.removeEventListener('keydown', portalTab);
      if (recoveryFrame !== undefined) win?.cancelAnimationFrame(recoveryFrame);
      releaseIsolation?.();
      recentFocus.current = ownedPortalFocus.current = null;
      // StrictMode may clean up and re-install this effect without removing the panel.
      // Restore only after the real close, and never jump out of another open dialog.
      const restoreAfterRemoval = () => {
        if (panel.isConnected) return false;
        const focus = doc.activeElement;
        if (opener?.isConnected && !opener.closest('[inert]') &&
            (!focus || focus === doc.body || panel.contains(focus))) {
          opener.focus({ preventScroll: true });
        }
        return true;
      };
      if (!isolated) win?.requestAnimationFrame(restoreAfterRemoval);
      else queueMicrotask(() => {
        if (!restoreAfterRemoval()) win?.requestAnimationFrame(restoreAfterRemoval);
      });
    };
  }, [id, open, isolated, shouldTrap]);
  const handlers = useRef({ onClose, onEscape, delegateEscape });
  handlers.current = { onClose, onEscape, delegateEscape };
  useImperativeHandle(layerRef, () => ({ isTopmost: () => ownsEscape(id) }), [id]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab' && shouldTrap && (isolated ? isTopDialog(id) : ownsEscape(id)) && panelRef.current) {
        const panel = panelRef.current;
        const tabs = visibleTabStops(panel);
        const active = document.activeElement;
        if (isolated && active === ownedPortalFocus.current) return;
        const first = tabs[0];
        const last = tabs.at(-1);
        if (!first || !last || !panel.contains(active) ||
            (isolated && active instanceof HTMLElement && !tabs.includes(active)) ||
            (e.shiftKey ? active === first : active === last)) {
          e.preventDefault();
          (e.shiftKey ? last ?? panel : first ?? panel).focus({ preventScroll: true });
        }
        return;
      }
      if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ownsEscape(id)) {
        // Recording a shortcut owns Escape (cancel recording), not dialog closing.
        const current = handlers.current;
        if (isShortcutCaptureActive() || current.delegateEscape) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (current.onEscape) current.onEscape(e);
        else current.onClose();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [id, open, isolated, shouldTrap]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      data-dialog-ancestors={parentScope.ancestors.join(' ')}
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${nested ? 'bg-black/34' : 'bg-black/48 backdrop-blur-[2px]'}`}
      onMouseDown={(e) => {
        if (!isolated && e.target === e.currentTarget) onClose();
      }}
      onPointerDownCapture={isolated ? e => {
        // Before a portaled menu's outside handler dismisses, remember
        // whether the backdrop owned this gesture at the initial press.
        backdropPointer.current = e.isPrimary && e.button === 0 && e.target === e.currentTarget && ownsEscape(id)
          ? e.pointerId : null;
      } : undefined}
      onPointerUpCapture={isolated ? e => {
        if (e.pointerId !== backdropPointer.current || e.target !== e.currentTarget) backdropPointer.current = null;
      } : undefined}
      onPointerCancel={isolated ? () => { backdropPointer.current = null; } : undefined}
      onClick={isolated ? e => {
        const completedBackdropPress = backdropPointer.current !== null;
        backdropPointer.current = null;
        // Consume the entire backdrop gesture before releasing inert, so its
        // release cannot hit the workbench or clear the restored focus.
        if (completedBackdropPress && e.target === e.currentTarget && ownsEscape(id)) onClose();
      } : undefined}
    >
      <div
        ref={panelRef}
        role={ariaLabel || isolated ? 'dialog' : undefined}
        aria-modal={ariaLabel || isolated ? true : undefined}
        aria-label={ariaLabel ?? (isolated ? title : undefined)}
        tabIndex={shouldTrap ? -1 : undefined}
        onFocusCapture={isolated ? event => { logicalFocusEvent.current = event.nativeEvent; } : undefined}
        onFocus={panelFocusTarget ? event => {
          const panel = event.currentTarget;
          const target = panelFocusTarget.current;
          if (event.target === panel && target && target !== panel && panel.contains(target) &&
              !target.matches(':disabled,[aria-disabled="true"]')) target.focus({ preventScroll: true });
        } : undefined}
        className={`orkeva-dialog-in w-full ${maxWidthClass} overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dialog)]`}
      >
        {!hideHeader && (
          <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div className="min-w-0">
              {title && (
                <h2 className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                  {title}
                </h2>
              )}
              {description && (
                <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                  {description}
                </p>
              )}
            </div>
            <IconButton label={closeLabel ?? t('common.close')} size="xs"
              icon={<X className="h-4 w-4" />} onClick={onClose} />
          </div>
        )}
        <FocusScopeContext.Provider value={childScope}>{children}</FocusScopeContext.Provider>
      </div>
    </div>,
    document.body,
  );
}
