import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type ButtonTooltipProps = Pick<ButtonHTMLAttributes<HTMLButtonElement>,
  'title' | 'aria-describedby' | 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>;

interface TooltipProps {
  content: string;
  children: ReactNode | ((triggerProps: ButtonTooltipProps) => ReactNode);
}

/**
 * Portal-based desktop tooltip with automatic top/bottom flip and horizontal viewport clamping.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);

  const show = (anchor: HTMLElement | null) => {
    const rect = anchor?.getBoundingClientRect();
    if (!rect) return;
    const below = rect.top < 42;
    const x = Math.max(96, Math.min(rect.left + rect.width / 2, window.innerWidth - 96));
    setPos({ x, y: below ? rect.bottom + 6 : rect.top - 6, below });
  };
  const hide = () => setPos(null);
  const visible = Boolean(pos && content);
  const popup = pos && visible && typeof document !== 'undefined' && createPortal(
    <div
      id={id}
      role="tooltip"
      style={{
        left: pos.x,
        top: pos.y,
        transform: pos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      className="pointer-events-none fixed z-[9999] max-w-[280px] rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] leading-snug font-sans font-normal break-words text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
    >
      {content}
    </div>,
    document.body,
  );

  if (typeof children === 'function') {
    return <>
      {children({
        // Native fallback for noninteractive/disabled triggers. Hide it while
        // the styled tooltip is shown to avoid competing hover text.
        title: visible ? undefined : content,
        'aria-describedby': visible ? id : undefined,
        onMouseEnter: e => show(e.currentTarget),
        onMouseLeave: hide,
        onFocus: e => { if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget); },
        onBlur: hide,
      })}
      {popup}
    </>;
  }

  return (
    <span
      ref={anchorRef}
      onMouseEnter={() => show(anchorRef.current)}
      onMouseLeave={hide}
      onFocus={() => show(anchorRef.current)}
      onBlur={hide}
      className="inline-flex items-center"
    >
      {children}
      {popup}
    </span>
  );
}
