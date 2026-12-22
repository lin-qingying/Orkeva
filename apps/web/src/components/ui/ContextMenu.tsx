import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../subsystems/i18n';
import { MenuSurface, type MenuSurfaceItem } from './MenuSurface';

export type ContextMenuItem = Omit<MenuSurfaceItem, 'separatorBefore'> & { dividerAbove?: boolean };
export type ContextMenuGroup = { id: string; label: string; items: readonly ContextMenuItem[] };
type ContextMenuContents =
  | { items: readonly ContextMenuItem[]; groups?: never }
  | { groups: readonly ContextMenuGroup[]; items?: never };

export type ContextMenuOpening = {
  x: number;
  y: number;
  openingEvent: Event;
  returnFocus?: HTMLElement | null;
};

interface ContextMenuPanelProps {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  openingEvent?: Event;
  returnFocus?: HTMLElement | null;
  keepOpenOnTrigger?: boolean;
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
  Omit<ContextMenuPanelProps, 'label'> & { label?: string } & ContextMenuOpening & ContextMenuContents) {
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

export function ContextMenuPanel({ x, y, openingEvent, returnFocus, label, items, groups, onClose, keepOpenOnTrigger }:
  ContextMenuPanelProps & ContextMenuContents) {
  const menuItem = ({ dividerAbove, ...item }: ContextMenuItem): MenuSurfaceItem => ({ ...item, separatorBefore: dividerAbove });
  const contents = groups ? { groups: groups.map(group => ({ ...group, items: group.items.map(menuItem) })) }
    : { items: items.map(menuItem) };
  return <MenuSurface {...contents} x={x} y={y} label={label} openingEvent={openingEvent} returnFocus={returnFocus}
    keepOpenOnTrigger={keepOpenOnTrigger} onDismiss={onClose} />;
}
