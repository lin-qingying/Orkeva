import { useEffect, useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { popPopoverLayer, pushPopoverLayer } from '../../components/ui/Dialog';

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

export function ShortcutIconButton({ label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" title={label} aria-label={label}
    className={'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-45 ' + className}
    {...props} />;
}

export function ShortcutSettingsMenu({ anchor, label, items, onDismiss }: {
  anchor: ShortcutMenuAnchor; label: string; items: ShortcutMenuItem[]; onDismiss: (restoreFocus?: boolean) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onDismiss);
  close.current = onDismiss;

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(anchor.alignEnd ? anchor.x - width : anchor.x, window.innerWidth - width - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(anchor.y, window.innerHeight - height - 8)) + 'px';
    (el.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? el).focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    pushPopoverLayer(id);
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.focus.contains(event.target)) {
        close.current(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault(); event.stopImmediatePropagation(); close.current(true);
    };
    const dismiss = () => close.current(false);
    window.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', dismiss);
    return () => {
      popPopoverLayer(id);
      window.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [anchor.focus, id]);
  if (typeof document === 'undefined') return null;
  return createPortal(<div ref={panel} role="menu" aria-label={label} tabIndex={-1}
    className="fixed z-[9995] max-h-[calc(100dvh-16px)] min-w-44 max-w-[min(20rem,calc(100vw-16px))] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)] outline-none"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Tab') { event.preventDefault(); onDismiss(true); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
    {items.map(item => <div key={item.id}>
      {item.separator && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />}
      <button type="button" role={item.selected === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.selected}
        disabled={item.disabled} tabIndex={-1} onClick={() => { onDismiss(true); item.action(); }}
        className={'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] outline-none hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-45 ' + (item.danger ? 'text-rose-500 dark:text-rose-300' : 'text-[var(--text-primary)]')}>
        <span className="grid size-3.5 shrink-0 place-items-center text-[var(--text-muted)]">
          {item.selected === undefined ? item.icon : item.selected ? <Check size={13} /> : null}
        </span>
        <span className="break-words">{item.label}</span>
      </button>
    </div>)}
  </div>, document.body);
}
