import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { popPopoverLayer, pushPopoverLayer, useDialogOwnedPortal } from './Dialog';

export interface MenuSurfaceItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export function menuPlacement(x: number, y: number, width: number, height: number,
  viewportWidth: number, viewportHeight: number, alignEnd: boolean) {
  return {
    x: Math.max(8, Math.min(alignEnd ? x - width : x, viewportWidth - width - 8)),
    y: Math.max(8, Math.min(y, viewportHeight - height - 8)),
  };
}

export function nextMenuItemIndex(length: number, current: number, key: string): number {
  if (!length) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') return (current + 1) % length;
  if (key === 'ArrowUp') return current <= 0 ? length - 1 : current - 1;
  return -1;
}

const enabledItems = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLButtonElement>('button[data-menu-item]:not(:disabled)')];

const usableTrigger = (target?: HTMLElement | null) => target?.isConnected &&
  target.tabIndex >= -1 && !target.matches(':disabled,[aria-disabled="true"],[inert] *') ? target : null;

export function listenForOutsideMenu(
  win: EventTarget, openingEvent: Event | undefined, inside: (target: EventTarget | null) => boolean, onDismiss: () => void,
) {
  const onOutside = (event: Event) => {
    // The newly committed portal can observe the native event that opened it.
    if (event !== openingEvent && !inside(event.target)) onDismiss();
  };
  const events = ['pointerdown', 'click', 'contextmenu', 'focusin'] as const;
  for (const event of events) win.addEventListener(event, onOutside);
  return () => { for (const event of events) win.removeEventListener(event, onOutside); };
}

/** Shared command menu. Editable listboxes/comboboxes keep their own semantics. */
export function MenuSurface({
  x, y, alignEnd = false, returnFocus, openingEvent, label, items, onDismiss, reserveIconSpace = false,
}: {
  x: number;
  y: number;
  alignEnd?: boolean;
  returnFocus?: HTMLElement | null;
  openingEvent?: Event;
  label: string;
  items: readonly MenuSurfaceItem[];
  onDismiss: () => void;
  reserveIconSpace?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useDialogOwnedPortal(ref);
  const close = useRef(onDismiss);
  useLayoutEffect(() => { close.current = onDismiss; }, [onDismiss]);
  const restore = () => {
    const panel = ref.current;
    if (panel?.contains(panel.ownerDocument.activeElement)) {
      usableTrigger(returnFocus)?.focus({ preventScroll: true });
    }
  };
  const dismiss = (restoreFocus = false) => {
    if (restoreFocus) restore();
    close.current();
  };

  useLayoutEffect(() => {
    const panel = ref.current;
    const win = panel?.ownerDocument.defaultView;
    if (!panel || !win) return;
    const { width, height } = panel.getBoundingClientRect();
    const position = menuPlacement(x, y, width, height, win.innerWidth, win.innerHeight, alignEnd);
    panel.style.left = position.x + 'px';
    panel.style.top = position.y + 'px';
    pushPopoverLayer(id);
    (enabledItems(panel)[0] ?? panel).focus({ preventScroll: true });
    const ownsFocus = () => panel.contains(panel.ownerDocument.activeElement);
    const inside = (target: EventTarget | null) => target instanceof Node &&
      (panel.contains(target) || Boolean(returnFocus?.contains(target)));
    const unlisten = listenForOutsideMenu(win, openingEvent, inside, () => close.current());
    const escape = (event: KeyboardEvent) => {
      if (!ownsFocus() || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss(true);
    };
    const resize = () => dismiss(true);
    win.addEventListener('keydown', escape, true);
    win.addEventListener('resize', resize);
    return () => {
      unlisten();
      win.removeEventListener('keydown', escape, true);
      win.removeEventListener('resize', resize);
      popPopoverLayer(id);
    };
  }, [x, y, alignEnd, returnFocus, openingEvent, id]);

  return (
    <div ref={ref} role="menu" aria-label={label} tabIndex={-1} style={{ left: x, top: y }}
      className="fixed z-[9995] max-h-[calc(100dvh-16px)] w-max min-w-[min(11rem,calc(100vw-16px))] max-w-[min(20rem,calc(100vw-16px))] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)] outline-none"
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        const native = event.nativeEvent;
        if (event.defaultPrevented || native.isComposing || native.keyCode === 229 || native.getModifierState('AltGraph') ||
            event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Tab') {
          // Move back to the real entry point before the browser performs its
          // normal forward/backward traversal, instead of tabbing from the portal.
          event.stopPropagation();
          dismiss(true);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation(); // Keep native button activation, not a shell shortcut.
          return;
        }
        const buttons = enabledItems(event.currentTarget);
        const current = buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
        const next = nextMenuItemIndex(buttons.length, current, event.key);
        if (next < 0) return;
        event.preventDefault();
        event.stopPropagation();
        buttons[next]?.focus();
      }}>
      {items.map(item => (
        <div key={item.id} role="none">
          {item.separatorBefore && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />}
          <button type="button" data-menu-item="" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked} disabled={item.disabled} tabIndex={-1}
            onClick={() => { dismiss(true); item.onSelect(); }}
            className={'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] outline-none hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-active)] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-45 ' +
              (item.danger ? 'text-rose-500 dark:text-rose-300' : 'text-[var(--text-primary)]')}>
            {(reserveIconSpace || item.checked !== undefined || item.icon) &&
              <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center">
                {item.checked === undefined ? item.icon : item.checked ? <Check size={13} /> : null}
              </span>}
            <span className="min-w-0 break-words">{item.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
