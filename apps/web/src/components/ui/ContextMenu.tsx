import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../subsystems/i18n';
import { MenuSurface, type MenuSurfaceItem } from './MenuSurface';

export type ContextMenuItem = Omit<MenuSurfaceItem, 'separatorBefore'> & { dividerAbove?: boolean };
export type ContextMenuGroup = { id: string; label: string; items: readonly ContextMenuItem[] };
type ContextMenuContents =
  | { items: readonly ContextMenuItem[]; groups?: never }
  | { groups: readonly ContextMenuGroup[]; items?: never };

type PointPosition = { x: number; y: number; anchor?: never; alignEnd?: never };
type AnchorPosition = { anchor: HTMLElement; alignEnd?: boolean; x?: never; y?: never };

export type ContextMenuOpening = PointPosition & { openingEvent: Event; returnFocus?: HTMLElement | null };
export type AnchoredContextMenuOpening = AnchorPosition & { openingEvent: Event; returnFocus: HTMLElement };

interface ContextMenuPresentation {
  id?: string;
  label: string;
  onClose: () => void;
  openingEvent?: Event;
  returnFocus?: HTMLElement | null;
  returnFocusFallback?: HTMLElement | null;
  dismissOnScroll?: boolean;
  keepOpenOnTrigger?: boolean;
}

export function dismissContextMenu<Opening>(current: Opening | null, opening: Opening): Opening | null {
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

export function anchoredContextMenuOpening(event: Event, anchor: HTMLElement): AnchoredContextMenuOpening {
  return { anchor, alignEnd: true, openingEvent: event, returnFocus: anchor };
}

export function ContextMenu({ label, openingEvent, returnFocus, ...props }:
  Omit<ContextMenuPresentation, 'label'> & { label?: string } &
  (ContextMenuOpening | AnchoredContextMenuOpening) & ContextMenuContents) {
  const { t } = useI18n();
  const trigger = useMemo(() => {
    if (returnFocus !== undefined) return returnFocus;
    if (props.anchor) return props.anchor;
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body && !active.closest('[role="menu"]') ? active : null;
  }, [openingEvent, returnFocus, props.anchor]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <ContextMenuPanel {...props} label={label ?? t('kb.actions')} openingEvent={openingEvent} returnFocus={trigger} />,
    document.body,
  );
}

export function ContextMenuPanel({
  id, x, y, anchor, alignEnd, openingEvent, returnFocus, returnFocusFallback, dismissOnScroll,
  label, items, groups, onClose, keepOpenOnTrigger,
}: ContextMenuPresentation & (PointPosition | AnchorPosition) & ContextMenuContents) {
  const menuItem = ({ dividerAbove, ...item }: ContextMenuItem): MenuSurfaceItem => ({ ...item, separatorBefore: dividerAbove });
  const contents = groups ? { groups: groups.map(group => ({ ...group, items: group.items.map(menuItem) })) }
    : { items: items.map(menuItem) };
  return <MenuSurface {...contents} id={id} x={x} y={y} anchor={anchor} alignEnd={alignEnd}
    label={label} openingEvent={openingEvent} returnFocus={returnFocus}
    returnFocusFallback={returnFocusFallback} dismissOnScroll={dismissOnScroll}
    keepOpenOnTrigger={keepOpenOnTrigger} onDismiss={onClose} />;
}
