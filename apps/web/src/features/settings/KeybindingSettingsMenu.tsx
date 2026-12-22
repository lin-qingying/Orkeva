import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MenuSurface } from '../../components/ui/MenuSurface';

export type ShortcutMenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  selected?: boolean;
  separator?: boolean;
  disabled?: boolean;
  danger?: boolean;
  action: () => void;
};

export type ShortcutMenuAnchor = { focus: HTMLElement; openingEvent?: Event } &
  ({ kind: 'trigger'; alignEnd: boolean } | { kind: 'pointer'; x: number; y: number });

export function menuAnchor(focus: HTMLElement, alignEnd = true, openingEvent?: Event): ShortcutMenuAnchor {
  return { kind: 'trigger', focus, alignEnd, openingEvent };
}

export function ShortcutSettingsMenu({ id, anchor, fallbackFocus, label, items, onDismiss }: {
  id?: string; anchor: ShortcutMenuAnchor; fallbackFocus?: HTMLElement | null;
  label: string; items: ShortcutMenuItem[]; onDismiss: () => void;
}) {
  if (typeof document === 'undefined') return null;
  const placement = anchor.kind === 'trigger'
    ? { anchor: anchor.focus, alignEnd: anchor.alignEnd }
    : { x: anchor.x, y: anchor.y, dismissOnScroll: true };
  return createPortal(
    <MenuSurface {...placement} id={id} openingEvent={anchor.openingEvent}
      returnFocus={anchor.focus} returnFocusFallback={fallbackFocus} label={label}
      reserveIconSpace items={items.map(({ selected, separator, action, ...item }) =>
        ({ ...item, checked: selected, separatorBefore: separator, onSelect: action }))} onDismiss={onDismiss} />,
    document.body,
  );
}
