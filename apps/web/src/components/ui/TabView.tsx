import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './Button';

export interface TabViewOption<T extends string> {
  id: T;
  label: string;
  count?: number;
}

export function nextTabPosition(key: string, index: number, length: number, rtl = false): number | null {
  if (length < 2) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const direction = (key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
    return (index + direction + length) % length;
  }
  return null;
}

/** Horizontal, automatically activating tabs. One native Tab stop and one
 * focusable active panel; hidden panels retain valid control relationships but
 * do not mount their page content or enter the accessibility/focus trees. */
export function TabView<T extends string>({ value, options, onChange, ariaLabel, children, panelClassName = '' }: {
  value: T;
  options: readonly TabViewOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  children: ReactNode;
  panelClassName?: string;
}) {
  const prefix = useId();
  const buttons = useRef(new Map<T, HTMLButtonElement>());
  const tabId = (id: T) => prefix + '-tab-' + encodeURIComponent(id);
  const panelId = (id: T) => prefix + '-panel-' + encodeURIComponent(id);
  if (options.length < 2) return <div className={panelClassName}>{children}</div>;
  const active = options.find(option => option.id === value) ?? options[0]!;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const next = nextTabPosition(event.key, index, options.length, rtl);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const target = options[next]!;
    onChange(target.id);
    buttons.current.get(target.id)?.focus({ preventScroll: true });
  };
  return <>
    <div role="tablist" aria-label={ariaLabel} className="flex shrink-0 border-b border-[var(--border-subtle)] px-2">
      {options.map((option, index) => {
        const selected = option.id === active.id;
        return <Button key={option.id} variant="plain" role="tab"
          ref={element => { if (element) buttons.current.set(option.id, element); else buttons.current.delete(option.id); }}
          id={tabId(option.id)} aria-controls={panelId(option.id)} aria-selected={selected} tabIndex={selected ? 0 : -1}
          onClick={() => onChange(option.id)} onKeyDown={event => onKeyDown(event, index)}
          className={`relative flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 py-2 text-ui-11-5px font-medium transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] ${
            selected ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
          }`}>
          <span>{option.label}</span>
          {option.count != null && option.count > 0 && <span className="tabular-nums font-mono text-ui-10px text-[var(--text-muted)]">{option.count}</span>}
          {selected && <span aria-hidden="true" className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent)]" />}
        </Button>;
      })}
    </div>
    {options.map(option => {
      const selected = option.id === active.id;
      return <div key={option.id} role="tabpanel" id={panelId(option.id)} aria-labelledby={tabId(option.id)}
        hidden={!selected} tabIndex={selected ? 0 : undefined}
        className={selected ? panelClassName + ' min-h-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]' : 'hidden'}>
        {selected ? children : null}
      </div>;
    })}
  </>;
}
