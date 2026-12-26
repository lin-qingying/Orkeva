import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { plainPopoverKey, useAnchoredPopover } from './anchored-popover';
import { EmptyChoiceAction } from './EmptyChoiceAction';
import { useFieldControlLabels } from './field-control-labels';
import { consumeRepeatedNativeActivation } from './native-activation';

export interface SelectOption {
  value: string;
  label: string;
  hint?: string;
  group?: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  emptyAction?: { label: string; onClick: () => void };
  onChange: (value: string) => void;
  disabled?: boolean;
  prefix?: ReactNode;
  size?: 'xs' | 'sm';
  align?: 'left' | 'right';
  className?: string;
}

export function Select({
  value, options, placeholder = 'Select…', ariaLabel, emptyAction, onChange, prefix,
  size = 'sm', align = 'left', className = '', disabled = false,
}: SelectProps) {
  const id = useId();
  const listId = id + '-choices';
  const valueId = id + '-value';
  const { labelledBy, describedBy } = useFieldControlLabels();
  const [opened, setOpen] = useState(false);
  const open = opened && !disabled;
  useLayoutEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const [activeValue, setActiveValue] = useState<string>();
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const emptyActionRef = useRef<HTMLButtonElement>(null);
  const current = options.find(option => option.value === value);
  const selectedIndex = options.findIndex(option => option.value === value);
  const transientIndex = options.findIndex(option => option.value === activeValue);
  const activeIndex = transientIndex >= 0 ? transientIndex : Math.max(selectedIndex, 0);
  const optionId = (idx: number) => listId + '-' + idx;

  const updatePosition = useCallback(() => {
    const control = trigger.current;
    const win = control?.ownerDocument.defaultView;
    if (!control || !win) return;
    const rect = control.getBoundingClientRect();
    const width = Math.min(Math.max(200, rect.width), Math.max(0, win.innerWidth - 20));
    const spaceBelow = win.innerHeight - rect.bottom;
    const openUp = spaceBelow < 240 && rect.top > spaceBelow;
    const rawLeft = align === 'right' ? rect.right - width : rect.left;
    const left = Math.max(10, Math.min(rawLeft, win.innerWidth - width - 10));
    setPos(openUp ? { left, bottom: win.innerHeight - rect.top + 6, width }
      : { left, top: rect.bottom + 6, width });
  }, [align]);
  const popup = useAnchoredPopover({ id, open, mounted: Boolean(open && pos), trigger, panel,
    onClose: () => setOpen(false), position: updatePosition });
  useLayoutEffect(() => {
    if (open && pos && options[activeIndex]) trigger.current?.ownerDocument.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
  }, [open, Boolean(pos), activeIndex, listId, options.length]);

  const launch = (index = Math.max(selectedIndex, 0)) => {
    if (disabled) return;
    trigger.current?.focus({ preventScroll: true });
    setPos(null);
    setActiveValue(options[index]?.value);
    setOpen(true);
  };
  const choose = (next: string) => { if (!disabled && popup.close(true)) onChange(next); };
  const advance = (delta: number, index: number) => options.length ? (index + delta + options.length) % options.length : -1;

  return (
    <div className={'relative inline-block ' + className}>
      <button ref={trigger} type="button" role="combobox" disabled={disabled} aria-haspopup="listbox"
        aria-label={labelledBy ? undefined : ariaLabel} aria-labelledby={labelledBy}
        aria-describedby={[labelledBy || ariaLabel ? valueId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
        aria-expanded={open} aria-controls={open && pos ? listId : undefined}
        aria-activedescendant={open && pos && options[activeIndex] ? optionId(activeIndex) : undefined}
        onClick={() => { if (open) popup.close(true); else launch(); }}
        onKeyDown={event => {
          if (disabled) return;
          const native = event.nativeEvent;
          if (!plainPopoverKey(native) || (event.shiftKey && event.key !== 'Tab')) return;
          if (event.key === 'Tab' && open && popup.ownsKey(native)) {
            event.stopPropagation(); // Browser still performs native tab traversal.
            if (!event.shiftKey && !options.length && emptyActionRef.current) {
              event.preventDefault(); emptyActionRef.current.focus();
            } else popup.close();
            return;
          }
          const choice = event.key === 'ArrowDown' ? (open ? advance(1, activeIndex) : advance(1, selectedIndex))
            : event.key === 'ArrowUp' ? (open ? advance(-1, activeIndex) : selectedIndex < 0 ? options.length - 1 : advance(-1, selectedIndex))
              : event.key === 'Home' && open ? 0 : event.key === 'End' && open ? options.length - 1 : -1;
          if (choice >= 0 && (!open || popup.ownsKey(native))) {
            event.preventDefault(); event.stopPropagation();
            if (open) setActiveValue(options[choice]?.value); else launch(choice);
            return;
          }
          if (event.key === 'Enter' || event.key === ' ') {
            if (consumeRepeatedNativeActivation(event)) return;
            if (!open) { event.stopPropagation(); return; } // Let the native button click open it.
            if (!popup.ownsKey(native)) return;
            event.preventDefault(); event.stopPropagation();
            const option = options[activeIndex];
            if (option) choose(option.value);
            else emptyActionRef.current?.focus();
          }
        }}
        className={`flex w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 items-center justify-between gap-1.5 rounded-lg border bg-[var(--bg-input)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
          open ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
            : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
        } ${size === 'xs' ? 'h-7 px-2.5 text-ui-11-5px' : 'h-8 px-2.5 text-ui-12px'}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {prefix}
          <span id={valueId} className={`truncate ${current ? '' : 'text-[var(--text-muted)]'}`}>{current?.label ?? placeholder}</span>
        </span>
        <ChevronDown aria-hidden className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && pos && typeof document !== 'undefined' && createPortal(
        <div ref={panel} style={pos}
          className="fixed z-[9998] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 shadow-[var(--shadow-dropdown)]"
          onKeyDown={event => {
            if (event.key !== 'Tab' || !popup.ownsKey(event.nativeEvent)) return;
            event.stopPropagation();
            if (event.shiftKey && event.target === emptyActionRef.current) {
              event.preventDefault(); trigger.current?.focus({ preventScroll: true });
            } else popup.close(true);
          }}
        >
          <div id={listId} role="listbox" aria-label={labelledBy ? undefined : ariaLabel ?? placeholder}
            aria-labelledby={labelledBy} className="max-h-60 overflow-y-auto">
            {options.map((opt, idx) => {
              const selected = opt.value === value;
              const highlighted = idx === activeIndex;
              return (
                <button key={opt.value} id={optionId(idx)} type="button" role="option" aria-selected={selected} tabIndex={-1}
                  onMouseDown={event => event.preventDefault()}
                  onMouseEnter={() => setActiveValue(opt.value)}
                  onClick={() => choose(opt.value)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-12px transition ${
                    highlighted ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  } ${selected ? 'font-medium text-[var(--text-primary)]' : ''}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{opt.label}</span>
                    {opt.hint && <span className="block truncate text-ui-10-5px text-[var(--text-muted)]">{opt.hint}</span>}
                  </span>
                  {selected && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
          {!options.length && <div className="p-2 text-center">
            <p role="status" className="text-ui-11-5px text-[var(--text-muted)]">{placeholder}</p>
            {emptyAction && <EmptyChoiceAction ref={emptyActionRef} label={emptyAction.label} layout="block"
              onClick={() => { if (popup.close(true)) emptyAction.onClick(); }} />}
          </div>}
        </div>, document.body,
      )}
    </div>
  );
}
