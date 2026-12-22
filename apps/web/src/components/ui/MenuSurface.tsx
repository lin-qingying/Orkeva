import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { consumeOwnedEscape, consumeRepeatedNativeActivation } from './native-activation';
import { isTopPopoverLayer, popPopoverLayer, pushPopoverLayer, useDialogOwnedPortal } from './Dialog';

export interface MenuSurfaceItem {
  id: string;
  label: string;
  icon?: ReactNode;
  description?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export type MenuSurfaceGroup = { id: string; label: string; items: readonly MenuSurfaceItem[] };
type MenuSurfaceContents =
  | { items: readonly MenuSurfaceItem[]; groups?: never }
  | { groups: readonly MenuSurfaceGroup[]; items?: never };

export function menuPlacement(x: number, y: number, width: number, height: number,
  viewportWidth: number, viewportHeight: number, alignEnd: boolean) {
  return {
    x: Math.max(8, Math.min(alignEnd ? x - width : x, viewportWidth - width - 8)),
    y: Math.max(8, Math.min(y, viewportHeight - height - 8)),
  };
}

export function menuAnchorPlacement(anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, width: number, height: number,
  viewportWidth: number, viewportHeight: number, alignEnd: boolean) {
  const gap = 4;
  const below = viewportHeight - anchor.bottom - gap - 8;
  const above = anchor.top - gap - 8;
  const y = height > below && above > below ? anchor.top - height - gap : anchor.bottom + gap;
  return menuPlacement(alignEnd ? anchor.right : anchor.left, y, width, height, viewportWidth, viewportHeight, alignEnd);
}

export type MenuInitialFocus = 'first' | 'last' | 'checked';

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

type MenuBounds = Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>;
type MenuClip = { rect: MenuBounds; x: boolean; y: boolean };

/** Viewport and scroll panes both clip real anchors; layout alone is not visibility. */
export function hasVisibleMenuBounds(rect: MenuBounds, viewport: MenuBounds, clips: readonly MenuClip[]): boolean {
  let left = Math.max(rect.left, viewport.left);
  let top = Math.max(rect.top, viewport.top);
  let right = Math.min(rect.right, viewport.right);
  let bottom = Math.min(rect.bottom, viewport.bottom);
  for (const clip of clips) {
    if (clip.x) { left = Math.max(left, clip.rect.left); right = Math.min(right, clip.rect.right); }
    if (clip.y) { top = Math.max(top, clip.rect.top); bottom = Math.min(bottom, clip.rect.bottom); }
  }
  return right - left >= 1 && bottom - top >= 1;
}

function menuAnchorVisible(target: HTMLElement): boolean {
  const { ownerDocument: doc } = target;
  const win = doc.defaultView;
  if (!win || !target.isConnected || target.closest('[inert],[hidden]') || !target.getClientRects().length ||
      win.getComputedStyle(target).visibility !== 'visible') return false;
  const clips: MenuClip[] = [];
  const clipped = (overflow: string) => /^(?:auto|scroll|hidden|clip|overlay)$/.test(overflow);
  for (let parent = target.parentElement; parent && parent !== doc.documentElement; parent = parent.parentElement) {
    const { overflowX, overflowY } = win.getComputedStyle(parent);
    const x = clipped(overflowX);
    const y = clipped(overflowY);
    if (x || y) clips.push({ rect: parent.getBoundingClientRect(), x, y });
  }
  return hasVisibleMenuBounds(target.getBoundingClientRect(), { left: 0, top: 0,
    right: doc.documentElement.clientWidth, bottom: doc.documentElement.clientHeight }, clips);
}

export function restoreVisibleMenuTrigger(target?: HTMLElement | null, fallback?: HTMLElement | null) {
  const usable = (element?: HTMLElement | null): element is HTMLElement => Boolean(element &&
    element.tabIndex >= -1 && !element.matches(':disabled,[aria-disabled="true"]') && menuAnchorVisible(element));
  const next = usable(target) ? target : usable(fallback) ? fallback : null;
  next?.focus({ preventScroll: true });
}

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
  id: panelId, x = 0, y = 0, alignEnd = false, anchor, returnFocus, returnFocusFallback, dismissOnScroll, openingEvent, label, items, groups, onDismiss,
  initialFocus = 'first', reserveIconSpace = false, keepOpenOnTrigger = true,
}: {
  id?: string;
  x?: number;
  y?: number;
  alignEnd?: boolean;
  anchor?: HTMLElement;
  initialFocus?: MenuInitialFocus;
  returnFocus?: HTMLElement | null;
  /** Safe visible target for an opener that left its scroll pane. */
  returnFocusFallback?: HTMLElement | null;
  /** Point menus can close on an external scroll instead of following an anchor. */
  dismissOnScroll?: boolean;
  openingEvent?: Event;
  label: string;
  onDismiss: () => void;
  reserveIconSpace?: boolean;
  /** A canvas can be the return-focus region without making its whole area inside the menu. */
  keepOpenOnTrigger?: boolean;
} & MenuSurfaceContents) {
  const id = useId();
  const described = items?.some(item => Boolean(item.description)) ??
    groups?.some(group => group.items.some(item => Boolean(item.description)));
  const restoring = useRef(false);
  const closing = useRef(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogOwnedPortal(ref);
  const close = useRef(onDismiss);
  useLayoutEffect(() => { close.current = onDismiss; }, [onDismiss]);
  const restore = () => {
    const panel = ref.current;
    if (panel?.contains(panel.ownerDocument.activeElement)) {
      restoring.current = true;
      try { restoreVisibleMenuTrigger(returnFocus, returnFocusFallback); }
      finally { restoring.current = false; }
    }
  };
  const dismiss = (restoreFocus = false) => {
    if (closing.current) return false;
    closing.current = true;
    if (restoreFocus) restore();
    close.current();
    return true;
  };

  useLayoutEffect(() => {
    const panel = ref.current;
    const win = panel?.ownerDocument.defaultView;
    if (!panel || !win) return;
    closing.current = false;
    const position = () => {
      if (anchor && !menuAnchorVisible(anchor)) { dismiss(true); return false; }
      const { width, height } = panel.getBoundingClientRect();
      const placed = anchor ? menuAnchorPlacement(anchor.getBoundingClientRect(), width, height, win.innerWidth, win.innerHeight, alignEnd)
        : menuPlacement(x, y, width, height, win.innerWidth, win.innerHeight, alignEnd);
      panel.style.left = placed.x + 'px';
      panel.style.top = placed.y + 'px';
      return true;
    };
    if (!position()) return;
    pushPopoverLayer(id, panel);
    const options = enabledItems(panel);
    const first = initialFocus === 'last' ? options.at(-1)
      : initialFocus === 'checked' ? options.find(option => option.getAttribute('aria-checked') === 'true') ?? options[0]
      : options[0];
    (first ?? panel).focus({ preventScroll: true });
    const ownsFocus = () => panel.contains(panel.ownerDocument.activeElement);
    const inside = (target: EventTarget | null) => restoring.current || target instanceof Node &&
      (panel.contains(target) || keepOpenOnTrigger && Boolean(returnFocus?.contains(target)));
    const unlisten = listenForOutsideMenu(win, openingEvent, inside, () => dismiss());
    const escape = (event: KeyboardEvent) => {
      if (!ownsFocus() || !isTopPopoverLayer(id) || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (consumeOwnedEscape(event)) dismiss(true);
    };
    const resize = () => { if (anchor) position(); else dismiss(true); };
    const scroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panel.contains(target)) return;
      if (anchor) position();
      else if (dismissOnScroll && (target === win || target === panel.ownerDocument ||
        (target instanceof Node && returnFocus && target.contains(returnFocus)))) dismiss(true);
    };
    const observer = anchor && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) dismiss(true);
    }) : undefined;
    if (anchor) observer?.observe(anchor);
    win.addEventListener('keydown', escape, true);
    win.addEventListener('resize', resize);
    if (anchor || dismissOnScroll) win.addEventListener('scroll', scroll, true);
    return () => {
      observer?.disconnect();
      unlisten();
      win.removeEventListener('keydown', escape, true);
      win.removeEventListener('resize', resize);
      if (anchor || dismissOnScroll) win.removeEventListener('scroll', scroll, true);
      popPopoverLayer(id);
    };
  }, [x, y, alignEnd, anchor, returnFocus, returnFocusFallback, dismissOnScroll, openingEvent, initialFocus, id, keepOpenOnTrigger]);

  const renderItem = (item: MenuSurfaceItem, index: string) => {
    const labelId = id + '-label-' + index;
    const descriptionId = id + '-description-' + index;
    return (
      <div key={item.id} role="none">
        {item.separatorBefore && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />}
        <button type="button" data-menu-item="" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.checked} disabled={item.disabled} tabIndex={-1}
          aria-labelledby={item.description ? labelId : undefined}
          aria-describedby={item.description ? descriptionId : undefined}
          onClick={() => { if (dismiss(true)) item.onSelect(); }}
          className={'flex w-full cursor-pointer gap-2 rounded-lg px-2.5 text-left text-[12px] outline-none hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-active)] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-45 ' +
            (item.description ? 'items-start py-2 ' : 'items-center py-1.5 ') +
            (item.danger ? 'text-rose-500 dark:text-rose-300' : 'text-[var(--text-primary)]')}>
          {(reserveIconSpace || item.checked !== undefined || item.icon) &&
            <span aria-hidden="true" className={'grid size-3.5 shrink-0 place-items-center ' + (item.description ? 'mt-0.5 ' : '') +
              (item.checked && item.description ? 'text-[var(--accent)]' : '')}>
              {item.description && item.icon ? item.icon : item.checked === undefined ? item.icon : item.checked ? <Check size={13} /> : null}
            </span>}
          <span className="min-w-0 flex-1 break-words">
            <span id={item.description ? labelId : undefined} className={item.description ? 'block font-medium' : undefined}>{item.label}</span>
            {item.description && <span id={descriptionId} className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">{item.description}</span>}
          </span>
          {item.description && item.icon && item.checked && <Check aria-hidden="true" size={13} className="mt-0.5 shrink-0 text-[var(--accent)]" />}
        </button>
      </div>
    );
  };

  return (
    <div id={panelId} ref={ref} role="menu" aria-label={label} tabIndex={-1} style={{ left: x, top: y }}
      className={'fixed z-[9995] max-h-[calc(100dvh-16px)] min-w-[min(11rem,calc(100vw-16px))] max-w-[min(20rem,calc(100vw-16px))] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)] outline-none ' +
        (described ? 'w-[min(16.5rem,calc(100vw-16px))]' : 'w-max')}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (consumeRepeatedNativeActivation(event)) return;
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
      {groups ? groups.map((group, index) => {
        const groupLabelId = id + '-group-' + index;
        return <div key={group.id} role="group" aria-labelledby={groupLabelId}
          className={index ? 'mt-1 border-t border-[var(--border-subtle)] pt-1' : undefined}>
          <div id={groupLabelId} className="px-2.5 pt-1 pb-0.5 text-[11px] font-medium text-[var(--text-muted)]">{group.label}</div>
          {group.items.map((item, itemIndex) => renderItem(item, index + '-' + itemIndex))}
        </div>;
      }) : items?.map((item, index) => renderItem(item, String(index)))}
    </div>
  );
}
