import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { popPopoverLayer, pushPopoverLayer } from './Dialog';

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
  emptyAction?: { label: string; onClick: () => void };
  onChange: (value: string) => void;
  prefix?: ReactNode;
  size?: 'xs' | 'sm';
  align?: 'left' | 'right';
  className?: string;
}

export function Select({
  value,
  options,
  placeholder = 'Select…',
  emptyAction,
  onChange,
  prefix,
  size = 'sm',
  align = 'left',
  className = '',
}: SelectProps) {
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [pos, setPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePosition = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = Math.max(200, rect.width);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 240 && rect.top > spaceBelow;
    const rawLeft = align === 'right' ? rect.right - menuWidth : rect.left;
    const left = Math.max(10, Math.min(rawLeft, window.innerWidth - menuWidth - 10));
    setPos(
      openUp
        ? { left, bottom: window.innerHeight - rect.top + 6, width: menuWidth }
        : { left, top: rect.bottom + 6, width: menuWidth },
    );
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const idx = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    setActiveIndex(idx);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    pushPopoverLayer(popoverId);
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      } else if (e.key === 'ArrowDown' && options.length > 0) {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % options.length);
      } else if (e.key === 'ArrowUp' && options.length > 0) {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + options.length) % options.length);
      } else if (e.key === 'Enter' && options[activeIndex]) {
        e.preventDefault();
        onChange(options[activeIndex]!.value);
        setOpen(false);
      }
    };
    const onViewportChange = () => updatePosition();

    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      popPopoverLayer(popoverId);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [activeIndex, onChange, open, options, popoverId]);

  const current = options.find((o) => o.value === value);

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-lg border bg-[var(--bg-input)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] outline-none transition ${
          open
            ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
            : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
        } ${size === 'xs' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {prefix}
          <span className={`truncate ${current ? '' : 'text-[var(--text-muted)]'}`}>
            {current?.label ?? placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
              width: pos.width,
              boxShadow: 'var(--shadow-dropdown)',
            }}
            className="fixed z-[9998] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
          >
            {options.length === 0 ? (
              <div className="p-2 text-center">
                <p className="text-[11.5px] text-[var(--text-muted)]">{placeholder}</p>
                {emptyAction && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      emptyAction.onClick();
                    }}
                    className="mt-2 w-full cursor-pointer rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                  >
                    {emptyAction.label}
                  </button>
                )}
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto">
                {options.map((opt, idx) => {
                  const selected = opt.value === value;
                  const highlighted = idx === activeIndex;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition ${
                        selected
                          ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                          : highlighted
                            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{opt.label}</div>
                        {opt.hint && (
                          <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                            {opt.hint}
                          </div>
                        )}
                      </div>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
