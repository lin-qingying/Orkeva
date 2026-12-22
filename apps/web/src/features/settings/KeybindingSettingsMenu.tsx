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

export type ShortcutMenuAnchor = { x: number; y: number; focus: HTMLElement; alignEnd?: boolean };

export function menuAnchor(button: HTMLButtonElement, alignEnd = true): ShortcutMenuAnchor {
  const rect = button.getBoundingClientRect();
  return { x: alignEnd ? rect.right : rect.left, y: rect.bottom + 4, focus: button, alignEnd };
}

export function ShortcutSettingsMenu({ anchor, label, items, onDismiss }: {
  anchor: ShortcutMenuAnchor; label: string; items: ShortcutMenuItem[]; onDismiss: () => void;
}) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <MenuSurface x={anchor.x} y={anchor.y} alignEnd={anchor.alignEnd} returnFocus={anchor.focus} label={label}
      reserveIconSpace items={items.map(({ selected, separator, action, ...item }) =>
        ({ ...item, checked: selected, separatorBefore: separator, onSelect: action }))} onDismiss={onDismiss} />,
    document.body,
  );
}
