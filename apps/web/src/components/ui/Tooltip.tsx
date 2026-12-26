import {
  useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useDialogOwnedPortal } from './dialog-layer';

export type TooltipTrigger = Pick<HTMLAttributes<HTMLElement>,
  'aria-describedby' | 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'> & {
  'data-tooltip-content'?: string;
};

interface TooltipProps {
  content: string;
  children: ReactNode | ((triggerProps: TooltipTrigger) => ReactNode);
  /** The trigger already announces this content as its name or shortcut. */
  decorative?: boolean;
  disabled?: boolean;
}

const hoverGraceMs = 110;
type HoverRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

/** The actual tooltip plus the small gap between its edge and the trigger. */
export function inTooltipHoverRegion(anchor: HoverRect, popup: HoverRect, x: number, y: number): boolean {
  if (x >= popup.left && x <= popup.right && y >= popup.top && y <= popup.bottom) return true;
  const above = popup.bottom < anchor.top;
  if (!above && anchor.bottom >= popup.top) return false;
  const [top, bottom] = above ? [popup, anchor] : [anchor, popup];
  if (y < top.bottom || y > bottom.top) return false;
  const progress = (y - top.bottom) / (bottom.top - top.bottom);
  const left = top.left + (bottom.left - top.left) * progress;
  const right = top.right + (bottom.right - top.right) * progress;
  return x >= left && x <= right;
}

/** Pointer and keyboard tooltip. No native title competes with this popup. */
export function Tooltip({ content, children, decorative = false, disabled = false }: TooltipProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const hover = useRef(false);
  const popupHover = useRef(false);
  const portalRef = useRef<HTMLDivElement>(null);
  const focus = useRef(false);
  const dismissed = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchorDocument = anchor?.ownerDocument;

  const clearTimer = () => {
    if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  };
  const close = () => {
    clearTimer();
    hover.current = popupHover.current = focus.current = false;
    dismissed.current = true;
    setAnchor(null);
  };
  const maybeHide = (grace = false) => {
    clearTimer();
    if (hover.current || focus.current || popupHover.current) return;
    if (!grace) setAnchor(null);
    else closeTimer.current = setTimeout(() => {
      if (!hover.current && !focus.current && !popupHover.current) setAnchor(null);
    }, hoverGraceMs);
  };

  useEffect(() => {
    if (disabled) {
      focus.current = false;
      maybeHide();
    }
  }, [disabled]);

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (!anchor) return;
    const doc = anchor.ownerDocument;
    const win = doc.defaultView;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) close();
    };
    const trackHover = (event: PointerEvent) => {
      const popup = portalRef.current;
      if (!popup || event.pointerType === 'touch' || hover.current) return;
      const inside = inTooltipHoverRegion(anchor.getBoundingClientRect(), popup.getBoundingClientRect(),
        event.clientX, event.clientY);
      if (inside === popupHover.current) return;
      popupHover.current = inside;
      if (inside) clearTimer();
      else maybeHide(true);
    };
    const leaveDocument = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.relatedTarget !== null) return;
      hover.current = popupHover.current = false;
      maybeHide();
    };
    const leaveTrigger = (event: Event) => {
      if (!event.composedPath().includes(anchor)) close();
    };
    // The overlay never receives input. Observe the geometry without
    // consuming, replaying or moving focus on the underlying event.
    win?.addEventListener('keydown', escape, true);
    win?.addEventListener('blur', close);
    win?.addEventListener('resize', close);
    doc.addEventListener('scroll', close, true);
    doc.addEventListener('pointermove', trackHover, { capture: true, passive: true });
    doc.addEventListener('pointerout', leaveDocument, { capture: true, passive: true });
    doc.addEventListener('pointerdown', leaveTrigger, { capture: true, passive: true });
    doc.addEventListener('focusin', leaveTrigger, true);
    return () => {
      win?.removeEventListener('keydown', escape, true);
      win?.removeEventListener('blur', close);
      win?.removeEventListener('resize', close);
      doc.removeEventListener('scroll', close, true);
      doc.removeEventListener('pointermove', trackHover, true);
      doc.removeEventListener('pointerout', leaveDocument, true);
      doc.removeEventListener('pointerdown', leaveTrigger, true);
      doc.removeEventListener('focusin', leaveTrigger, true);
    };
  }, [anchor]);

  const visible = Boolean(anchor && content && !dismissed.current && anchor.isConnected);
  const trigger: TooltipTrigger = {
    'data-tooltip-content': content || undefined,
    'aria-describedby': visible && !decorative ? id : undefined,
    onPointerEnter: event => {
      if (event.pointerType === 'touch' || !content) return;
      clearTimer();
      hover.current = true;
      popupHover.current = false;
      dismissed.current = false;
      setAnchor(event.currentTarget);
    },
    onPointerLeave: event => {
      if (event.pointerType === 'touch') return;
      hover.current = false;
      maybeHide(true);
    },
    onFocus: event => {
      if (disabled || !content || !event.target.matches(':focus-visible')) return;
      clearTimer();
      focus.current = true;
      dismissed.current = false;
      setAnchor(event.currentTarget);
    },
    onBlur: event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      focus.current = false;
      maybeHide();
    },
  };
  const rect = visible ? anchor?.getBoundingClientRect() : undefined;
  const width = anchorDocument?.defaultView?.innerWidth ?? 0;
  const below = rect !== undefined && rect.top < 42;
  const margin = Math.min(148, width / 2);
  useDialogOwnedPortal(portalRef, Boolean(rect && anchorDocument));
  const popup = rect && anchorDocument && createPortal(
    <div ref={portalRef} id={id} role="tooltip" aria-hidden={decorative || undefined}
      style={{
        left: Math.max(margin, Math.min(rect.left + rect.width / 2, width - margin)),
        top: below ? rect.bottom + 6 : rect.top - 6,
        transform: below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      className="pointer-events-none fixed z-[9999] max-w-[min(280px,calc(100vw_-_16px))] rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-ui-11px leading-snug font-sans font-normal break-words text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
    >
      {content}
    </div>, anchorDocument.body,
  );

  return <>
    {typeof children === 'function' ? children(trigger) :
      <span className="inline-flex items-center" {...trigger}>{children}</span>}
    {popup}
  </>;
}
