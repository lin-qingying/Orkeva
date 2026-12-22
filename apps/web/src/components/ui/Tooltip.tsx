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

/** Pointer and keyboard tooltip. No native title competes with this popup. */
export function Tooltip({ content, children, decorative = false, disabled = false }: TooltipProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const hover = useRef(false);
  const popupHover = useRef(false);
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
    if (!anchorDocument) return;
    const win = anchorDocument.defaultView;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) close();
    };
    // Observe, do not consume: dialog/shortcut Escape remains usable.
    win?.addEventListener('keydown', escape, true);
    win?.addEventListener('blur', close);
    win?.addEventListener('resize', close);
    anchorDocument.addEventListener('scroll', close, true);
    return () => {
      win?.removeEventListener('keydown', escape, true);
      win?.removeEventListener('blur', close);
      win?.removeEventListener('resize', close);
      anchorDocument.removeEventListener('scroll', close, true);
    };
  }, [anchorDocument]);

  const visible = Boolean(anchor && content && !dismissed.current && anchor.isConnected);
  const trigger: TooltipTrigger = {
    'data-tooltip-content': content || undefined,
    'aria-describedby': visible && !decorative ? id : undefined,
    onPointerEnter: event => {
      if (event.pointerType === 'touch' || !content) return;
      clearTimer();
      hover.current = true;
      dismissed.current = false;
      setAnchor(event.currentTarget);
    },
    onPointerLeave: () => {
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
  const portalRef = useRef<HTMLDivElement>(null);
  useDialogOwnedPortal(portalRef, Boolean(rect && anchorDocument));
  const popup = rect && anchorDocument && createPortal(
    <div ref={portalRef} id={id} role="tooltip" aria-hidden={decorative || undefined}
      onPointerEnter={() => { clearTimer(); popupHover.current = true; }}
      onPointerLeave={() => { popupHover.current = false; maybeHide(true); }}
      style={{
        left: Math.max(margin, Math.min(rect.left + rect.width / 2, width - margin)),
        top: below ? rect.bottom + 6 : rect.top - 6,
        transform: below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      className="fixed z-[9999] max-w-[min(280px,calc(100vw_-_16px))] rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] leading-snug font-sans font-normal break-words text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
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
