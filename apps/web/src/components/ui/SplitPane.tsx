import { useEffect, useRef } from 'react';
import { useI18n } from '../../subsystems/i18n';

interface ResizeHandleProps {
  onResize: (deltaX: number) => void;
  onDoubleClick?: () => void;
  className?: string;
}

export function VerticalResizeHandle({
  onResize,
  onDoubleClick,
  className = '',
}: ResizeHandleProps) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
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
    e.preventDefault();
    cleanupRef.current?.();
    draggingRef.current = true;
    lastXRef.current = e.clientX;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const dx = ev.clientX - lastXRef.current;
      lastXRef.current = ev.clientX;
      if (dx !== 0) onResize(dx);
    };

    const cleanup = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onDoubleClick={onDoubleClick}
      className={`group relative z-20 w-[5px] shrink-0 cursor-col-resize select-none ${className}`}
      title={
        isZh
          ? '拖拽调整分栏宽度（双击恢复平分）'
          : 'Drag to resize panes (double-click to reset)'
      }
    >
      <div className="mx-auto h-full w-px bg-[var(--border-subtle)] transition-colors group-hover:w-[2px] group-hover:bg-[var(--accent)]" />
    </div>
  );
}
