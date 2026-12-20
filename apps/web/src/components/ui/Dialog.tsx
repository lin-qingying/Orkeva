import { useEffect, useId, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react';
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

interface DialogProps {
  open: boolean;
  onClose: () => void;
  onEscape?: (event: KeyboardEvent) => void;
  layerRef?: Ref<DialogLayer>;
  title?: string;
  description?: string;
  maxWidthClass?: string;
  children: ReactNode;
  hideHeader?: boolean;
}

export function Dialog({
  open,
  onClose,
  onEscape,
  layerRef,
  title,
  description,
  maxWidthClass = 'max-w-[540px]',
  children,
  hideHeader = false,
}: DialogProps) {
  const id = useId();
  const handlers = useRef({ onClose, onEscape });
  handlers.current = { onClose, onEscape };
  useImperativeHandle(layerRef, () => ({ isTopmost: () => ownsEscape(id) }), [id]);

  useEffect(() => {
    if (!open) return;
    dialogStack.push(id);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && ownsEscape(id)) {
        // Recording a shortcut owns Escape (cancel recording), not dialog closing.
        if (isShortcutCaptureActive()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const current = handlers.current;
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
  }, [id, open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/48 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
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
