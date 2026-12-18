import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  dividerAbove?: boolean;
  onSelect: () => void;
}

export type ContextMenuOpening = {
  x: number;
  y: number;
  openingEvent: Event;
};

interface ContextMenuPanelProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function dismissContextMenu<Opening extends ContextMenuOpening>(current: Opening | null, opening: Opening): Opening | null {
  return current === opening ? null : current;
}

type ContextMenuClose = { openingEvent: Event; onClose: () => void };

export function closeCurrentContextMenu(openingEvent: Event, current: ContextMenuClose) {
  if (current.openingEvent === openingEvent) current.onClose();
}

export function listenForContextMenuDismissal(target: EventTarget, openingEvent: Event, onClose: () => void) {
  const onPointerDismiss = (event: Event) => {
    // React can commit the menu and run its effect before the native opener
    // reaches window. Other clicks and contextmenu events still close it.
    if (event !== openingEvent) onClose();
  };
  const onKey = (event: Event) => {
    if ((event as KeyboardEvent).key === 'Escape') onClose();
  };
  target.addEventListener('click', onPointerDismiss);
  target.addEventListener('contextmenu', onPointerDismiss);
  target.addEventListener('keydown', onKey);
  return () => {
    target.removeEventListener('click', onPointerDismiss);
    target.removeEventListener('contextmenu', onPointerDismiss);
    target.removeEventListener('keydown', onKey);
  };
}

export function ContextMenu({ x, y, openingEvent, items, onClose }: ContextMenuPanelProps & ContextMenuOpening) {
  const latestClose = useRef({ openingEvent, onClose });
  useLayoutEffect(() => {
    latestClose.current = { openingEvent, onClose };
  }, [openingEvent, onClose]);
  // Shell can synchronously update the selection during Escape. Keep the
  // listener for this opening mounted through that re-render, but never let
  // an old listener close a replacement waiting for effect cleanup.
  useEffect(() => listenForContextMenuDismissal(window, openingEvent,
    () => closeCurrentContextMenu(openingEvent, latestClose.current)), [openingEvent]);

  if (typeof document === 'undefined') return null;

  const estHeight = items.length * 34 + 24;
  const left = Math.max(8, Math.min(x, window.innerWidth - 208));
  const top = Math.max(8, Math.min(y, window.innerHeight - estHeight));

  return createPortal(
    <ContextMenuPanel x={left} y={top} items={items} onClose={onClose} />,
    document.body,
  );
}

export function ContextMenuPanel({ x, y, items, onClose }: ContextMenuPanelProps) {
  return (
    <div
      style={{ left: x, top: y }}
      className="fixed z-[9995] min-w-[184px] rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)] backdrop-blur-xl"
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((item) => (
        <div key={item.id}>
          {item.dividerAbove && <div className="my-1 h-px bg-[var(--border-subtle)]" />}
          <button
            type="button"
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition ${
              item.danger
                ? 'text-rose-500 dark:text-rose-300 hover:bg-rose-500/12'
                : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {item.icon && <span className="opacity-75">{item.icon}</span>}
            <span>{item.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
