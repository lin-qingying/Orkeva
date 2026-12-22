import { useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../subsystems/i18n';
import { MenuSurface } from './MenuSurface';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  dividerAbove?: boolean;
  onSelect: () => void;
}

export type ContextMenuOpening = {
  x: number;
  y: number;
  openingEvent: Event;
  returnFocus?: HTMLElement | null;
};

interface ContextMenuPanelProps {
  x: number;
  y: number;
  items: readonly ContextMenuItem[];
  label: string;
  onClose: () => void;
  openingEvent?: Event;
  returnFocus?: HTMLElement | null;
}

export function dismissContextMenu<Opening extends ContextMenuOpening>(current: Opening | null, opening: Opening): Opening | null {
  return current === opening ? null : current;
}

export function isContextMenuKey(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.repeat && !event.isComposing && event.keyCode !== 229 &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.getModifierState('AltGraph') &&
    ((event.key === 'ContextMenu' && !event.shiftKey) || (event.key === 'F10' && event.shiftKey));
}

export function contextMenuOpening(event: MouseEvent | KeyboardEvent, trigger?: HTMLElement | null): ContextMenuOpening {
  if (event.type === 'keydown' && trigger) {
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + 8, y: rect.bottom + 4, openingEvent: event, returnFocus: trigger };
  }
  const pointer = event as MouseEvent;
  // Browsers can also dispatch a contextmenu MouseEvent from a keyboard/AT command.
  if (trigger && (!Number.isFinite(pointer.clientX) || (!pointer.clientX && !pointer.clientY))) {
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + 8, y: rect.bottom + 4, openingEvent: event, returnFocus: trigger };
  }
  return { x: pointer.clientX || 0, y: pointer.clientY || 0, openingEvent: event, returnFocus: trigger };
}

export function ContextMenu({ label, openingEvent, returnFocus, ...props }:
  Omit<ContextMenuPanelProps, 'label'> & { label?: string } & ContextMenuOpening) {
  const { t } = useI18n();
  const trigger = useMemo(() => {
    if (returnFocus !== undefined) return returnFocus;
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body && !active.closest('[role="menu"]') ? active : null;
  }, [openingEvent, returnFocus]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <ContextMenuPanel {...props} label={label ?? t('kb.actions')} openingEvent={openingEvent} returnFocus={trigger} />,
    document.body,
  );
}

export function ContextMenuPanel({ x, y, openingEvent, returnFocus, label, items, onClose }: ContextMenuPanelProps) {
  return <MenuSurface x={x} y={y} label={label} openingEvent={openingEvent} returnFocus={returnFocus}
    items={items.map(({ dividerAbove, ...item }) => ({ ...item, separatorBefore: dividerAbove }))} onDismiss={onClose} />;
}
