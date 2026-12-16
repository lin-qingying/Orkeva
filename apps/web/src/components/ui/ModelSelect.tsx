import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain, Check, ChevronDown, ChevronUp, Search } from 'lucide-react';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useModelCatalog, type CatalogModelOption } from '../../subsystems/providers/useModelCatalog';
import { popPopoverLayer, pushPopoverLayer } from './Dialog';

interface ModelGroup {
  providerId: string;
  providerName: string;
  items: CatalogModelOption[];
}

export interface ModelPickerPanelProps {
  value: string;
  options?: CatalogModelOption[];
  onSelect: (modelId: string) => void;
  allowUnset?: boolean;
  unsetLabel?: string;
  maxListHeight?: number;
  onConfigureClick?: () => void;
}

/**
 * Searchable, provider-grouped model picker card.
 */
export function ModelPickerPanel({
  value,
  options: providedOptions,
  onSelect,
  allowUnset = false,
  unsetLabel,
  maxListHeight = 280,
  onConfigureClick,
}: ModelPickerPanelProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const catalog = useModelCatalog();
  const options = providedOptions ?? catalog.options;
  const openSettings = useLayoutStore((s) => s.openSettings);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, []);

  const filteredGroups = useMemo<ModelGroup[]>(() => {
    const q = query.trim().toLowerCase();
    const matched = q
      ? options.filter(
          (m) =>
            m.label.toLowerCase().includes(q) ||
            m.value.toLowerCase().includes(q) ||
            m.providerName.toLowerCase().includes(q),
        )
      : options;

    const map = new Map<string, ModelGroup>();
    for (const m of matched) {
      let group = map.get(m.providerId);
      if (!group) {
        group = {
          providerId: m.providerId,
          providerName: m.providerName,
          items: [],
        };
        map.set(m.providerId, group);
      }
      group.items.push(m);
    }
    return Array.from(map.values());
  }, [options, query]);

  const flatValues = useMemo<string[]>(() => {
    const list: string[] = [];
    if (allowUnset && !query.trim() && options.length > 0) {
      list.push('');
    }
    for (const g of filteredGroups) {
      for (const item of g.items) {
        list.push(item.value);
      }
    }
    return list;
  }, [allowUnset, filteredGroups, options.length, query]);

  useEffect(() => {
    const idx = flatValues.indexOf(value);
    setActiveIdx(idx >= 0 ? idx : 0);
  }, [flatValues, value]);

  useEffect(() => {
    itemRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && flatValues.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatValues.length);
    } else if (e.key === 'ArrowUp' && flatValues.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + flatValues.length) % flatValues.length);
    } else if (e.key === 'Enter' && flatValues.length > 0) {
      e.preventDefault();
      const target = flatValues[activeIdx];
      if (target !== undefined) onSelect(target);
    }
  };

  let flatCursor = 0;

  return (
    <div className="orkeva-pop-in w-[272px] overflow-hidden rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dropdown)]">
      {/* Clean search header */}
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isZh ? '搜索模型...' : 'Search models...'}
          className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
        />
      </div>

      {/* Scrollable grouped model list */}
      <div style={{ maxHeight: maxListHeight }} className="overflow-y-auto px-1.5 py-1.5">
        {options.length === 0 ? (
          <div className="px-3 py-5 text-center">
            <p className="text-[12px] text-[var(--text-muted)]">{t('composer.noModelConfigured')}</p>
            <button
              type="button"
              onClick={() => {
                onConfigureClick?.();
                openSettings('providers');
              }}
              className="mt-2.5 inline-flex cursor-pointer items-center rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--accent)] transition hover:brightness-105"
            >
              {t('composer.configureModel')}
            </button>
          </div>
        ) : flatValues.length === 0 ? (
          <div className="px-3 py-5 text-center text-[12px] text-[var(--text-muted)]">
            {isZh ? '未找到匹配模型' : 'No matching models'}
          </div>
        ) : (
          <>
            {allowUnset && !query.trim() && (
              (() => {
                const idx = flatCursor++;
                const active = idx === activeIdx;
                const selected = value === '';
                return (
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => onSelect('')}
                    className={`mb-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition ${
                      selected
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                        : active
                          ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">{unsetLabel ?? (isZh ? '跟随默认模型' : 'Inherit default')}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                  </button>
                );
              })()
            )}

            {filteredGroups.map((group, groupIdx) => (
              <div key={group.providerId} className={groupIdx === 0 ? 'pt-0.5' : 'pt-2.5'}>
                <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                  {group.providerName}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const idx = flatCursor++;
                    const active = idx === activeIdx;
                    const selected = item.value === value;
                    return (
                      <button
                        key={item.value}
                        ref={(el) => {
                          itemRefs.current[idx] = el;
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => onSelect(item.value)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] transition ${
                          selected
                            ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                            : active
                              ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{item.label}</span>
                          {item.reasoning && (
                            <Brain className="h-3 w-3 shrink-0 text-[var(--accent)]/80" />
                          )}
                        </span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

interface ModelSelectProps {
  value: string;
  options?: CatalogModelOption[];
  onChange: (modelId: string) => void;
  allowUnset?: boolean;
  unsetLabel?: string;
  size?: 'xs' | 'sm';
  align?: 'left' | 'right';
  variant?: 'field' | 'ghost';
  className?: string;
}

export function ModelSelect({
  value,
  options: providedOptions,
  onChange,
  allowUnset = false,
  unsetLabel,
  size = 'xs',
  align = 'right',
  variant = 'field',
  className = '',
}: ModelSelectProps) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const catalog = useModelCatalog();
  const options = providedOptions ?? catalog.options;

  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    maxListHeight: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const current = useMemo(() => options.find((m) => m.value === value), [options, value]);

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = 272;
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const openUp = spaceBelow < 240 && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxListHeight = Math.max(120, Math.min(280, Math.floor(available - 56)));
    const rawLeft = align === 'right' ? rect.right - menuWidth : rect.left;
    const left = Math.max(10, Math.min(rawLeft, window.innerWidth - menuWidth - 10));

    if (openUp) {
      setPos({ left, bottom: window.innerHeight - rect.top + gap, maxListHeight });
    } else {
      setPos({ left, top: rect.bottom + gap, maxListHeight });
    }
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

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
      }
    };

    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      popPopoverLayer(popoverId);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, popoverId, updatePosition]);

  const displayLabel =
    current?.label ??
    (allowUnset && value === '' && unsetLabel
      ? unsetLabel
      : isZh
        ? '请选择模型'
        : 'Select model');

  const isGhost = variant === 'ghost';

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={
          isGhost
            ? `inline-flex h-8 max-w-full cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12.5px] transition outline-none ${
                open
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : current
                    ? 'font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]'
              }`
            : `flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-lg border bg-[var(--bg-input)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition outline-none ${
                open
                  ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
                  : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
              } ${size === 'xs' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'}`
        }
      >
        <span className={`truncate ${current ? '' : 'text-[var(--text-muted)]'}`}>
          {displayLabel}
        </span>
        {isGhost ? (
          <ChevronUp
            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
              open ? '' : 'rotate-180'
            }`}
          />
        ) : (
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
          />
        )}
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
            }}
            className="fixed z-[9998]"
          >
            <ModelPickerPanel
              options={options}
              value={value}
              allowUnset={allowUnset}
              unsetLabel={unsetLabel}
              maxListHeight={pos.maxListHeight}
              onConfigureClick={() => setOpen(false)}
              onSelect={(id) => {
                onChange(id);
                setOpen(false);
              }}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
