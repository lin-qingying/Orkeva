import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { isShortcutCaptureActive } from '../../subsystems/keybindings/recording';

/**
 * Tracks nested open dialogs & popovers so pressing Escape ONLY closes the topmost
 * popover or dialog instead of slamming parent dialogs shut simultaneously.
 */
const dialogStack: string[] = [];
const popoverStack: string[] = [];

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

function ownsEscape(id: string) {
  return !hasOpenPopovers() && dialogStack[dialogStack.length - 1] === id;
}

const focusable = 'button, [href], input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';

function visibleTabStops(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>(focusable)]
    .filter(node => node.tabIndex >= 0 && !node.matches(':disabled,[aria-disabled="true"]') && node.getClientRects().length > 0);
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
  closeLabel = 'Close',
  trapFocus = false,
  nested = false,
  returnFocus,
}: DialogProps) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(returnFocus);
  useLayoutEffect(() => {
    if (!open || !trapFocus) return;
    const panel = panelRef.current;
    if (!panel) return;
    const active = document.activeElement;
    const previous = previousFocus.current ?? (active instanceof HTMLElement ? active : null);
    const first = panel.querySelector<HTMLElement>('[data-dialog-initial-focus]') ?? visibleTabStops(panel)[0] ?? panel;
    if (!panel.contains(active)) first.focus({ preventScroll: true });
    return () => {
      // StrictMode may clean up and re-install this effect without removing the panel.
      // Restore only after the real close, and never jump out of another open dialog.
      window.requestAnimationFrame(() => {
        const focus = document.activeElement;
        if (!panel.isConnected && previous?.isConnected && (!focus || focus === document.body || panel.contains(focus))) {
          previous.focus({ preventScroll: true });
        }
      });
    };
  }, [open, trapFocus]);
  const handlers = useRef({ onClose, onEscape, delegateEscape });
  handlers.current = { onClose, onEscape, delegateEscape };
  useImperativeHandle(layerRef, () => ({ isTopmost: () => ownsEscape(id) }), [id]);

  useEffect(() => {
    if (!open) return;
    dialogStack.push(id);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab' && trapFocus && ownsEscape(id) && panelRef.current) {
        const panel = panelRef.current;
        const tabs = visibleTabStops(panel);
        const active = document.activeElement;
        const first = tabs[0];
        const last = tabs.at(-1);
        if (!first || !last || !panel.contains(active) || (e.shiftKey ? active === first : active === last)) {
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
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const idx = dialogStack.lastIndexOf(id);
      if (idx >= 0) dialogStack.splice(idx, 1);
    };
  }, [id, open, trapFocus]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${nested ? 'bg-black/34' : 'bg-black/48 backdrop-blur-[2px]'}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role={ariaLabel ? 'dialog' : undefined}
        aria-modal={ariaLabel ? true : undefined}
        aria-label={ariaLabel}
        tabIndex={trapFocus ? -1 : undefined}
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
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="shrink-0 cursor-pointer rounded-lg p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}
