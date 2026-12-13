import { useRef } from 'react';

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
  const draggingRef = useRef(false);
  const lastXRef = useRef(0);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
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

    const onUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onDoubleClick={onDoubleClick}
      className={`group relative z-20 w-[5px] shrink-0 cursor-col-resize select-none ${className}`}
      title="拖拽调整分栏宽度（双击恢复平分）"
    >
      <div className="mx-auto h-full w-px bg-[var(--border-subtle)] transition-colors group-hover:w-[2px] group-hover:bg-[var(--accent)]" />
    </div>
  );
}
