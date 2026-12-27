import { useEffect, useRef } from 'react';

interface ResizeHandleProps {
  onResize: (deltaX: number) => void;
  onValueChange: (value: number) => void;
  controls: string;
  label: string;
  range: { min: number; max: number; initial: number; step: number };
  value: number;
  valueText: string;
  primarySide: 'left' | 'right';
  className?: string;
}

export function VerticalResizeHandle({
  onResize,
  onValueChange, controls, label, range, value, valueText, primarySide,
  className = '',
}: ResizeHandleProps) {
  const draggingRef = useRef(false);
  const lastXRef = useRef(0);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    cleanupRef.current?.();
    draggingRef.current = true;
    lastXRef.current = e.clientX;
    const { cursor, userSelect } = document.body.style;
    const { pointerId } = e;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current || ev.pointerId !== pointerId) return;
      const dx = ev.clientX - lastXRef.current;
      lastXRef.current = ev.clientX;
      if (dx !== 0) onResize(dx);
    };

    const endPointer = (ev: PointerEvent) => { if (ev.pointerId === pointerId) cleanup(); };
    const cleanup = () => {
      draggingRef.current = false;
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', endPointer);
      window.removeEventListener('pointercancel', endPointer);
      window.removeEventListener('blur', cleanup);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', endPointer);
    window.addEventListener('pointercancel', endPointer);
    window.addEventListener('blur', cleanup);
  };

  return (
    <div
      role="separator" tabIndex={0} aria-orientation="vertical" aria-controls={controls}
      aria-label={label} aria-valuemin={range.min} aria-valuemax={range.max}
      aria-valuenow={value} aria-valuetext={valueText}
      onPointerDown={handlePointerDown}
      onDoubleClick={() => onValueChange(range.initial)}
      onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const direction = primarySide === 'left' ? 1 : -1;
        let next: number;
        switch (event.key) {
          case 'ArrowLeft': next = value - direction * range.step; break;
          case 'ArrowRight': next = value + direction * range.step; break;
          case 'Home': next = range.min; break;
          case 'End': next = range.max; break;
          case 'Enter': next = range.initial; break;
          default: return;
        }
        event.preventDefault();
        onValueChange(Math.max(range.min, Math.min(range.max, next)));
      }}
      className={`group relative z-20 w-[5px] shrink-0 cursor-col-resize touch-none select-none focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-[-2px] ${className}`}
    >
      <div className="mx-auto h-full w-px bg-[var(--border-subtle)] transition-colors group-hover:w-[2px] group-hover:bg-[var(--accent)]" />
    </div>
  );
}
