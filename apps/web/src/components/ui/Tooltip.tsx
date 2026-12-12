import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface TooltipProps {
  content: string;
  children: ReactNode;
}

/**
 * Portal-based desktop tooltip with automatic top/bottom flip and horizontal viewport clamping.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);

  const show = () => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = rect.top < 42;
    const x = Math.max(96, Math.min(rect.left + rect.width / 2, window.innerWidth - 96));
    const y = below ? rect.bottom + 6 : rect.top - 6;
    setPos({ x, y, below });
  };

  const hide = () => setPos(null);

  return (
    <span
      ref={anchorRef}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      className="inline-flex items-center"
    >
      {children}
      {pos &&
        content &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{
              left: pos.x,
              top: pos.y,
              transform: pos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            }}
            className="pointer-events-none fixed z-[9999] max-w-[280px] rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] leading-snug font-sans font-normal whitespace-nowrap text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
          >
            {content}
          </div>,
          document.body,
        )}
    </span>
  );
}
