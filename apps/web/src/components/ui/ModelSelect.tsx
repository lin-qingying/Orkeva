import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain, Check, ChevronDown, ChevronUp, Search } from 'lucide-react';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProviderStore } from '../../stores/providerStore';
import { providerResourceLabels } from '../../subsystems/providers/ProviderResourceFeedback';
import { useI18n } from '../../subsystems/i18n';
import { useModelCatalog, type CatalogModelOption } from '../../subsystems/providers/useModelCatalog';
import { plainPopoverKey, useAnchoredPopover } from './anchored-popover';
import { useEditorComposition } from './editor-composition';
import { consumeRepeatedNativeActivation } from './native-activation';
import { useFieldControlLabels } from './field-control-labels';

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
  ownsKey?: (event: KeyboardEvent) => boolean;
  onTabExit?: () => void;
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
  onConfigureClick, ownsKey = plainPopoverKey, onTabExit,
}: ModelPickerPanelProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const catalog = useModelCatalog();
  const providerRead = useProviderStore(s => s.reads.providers);
  const retryProviders = useProviderStore(s => s.retryProviderResource);
  const resourceLabels = providerResourceLabels('providers', isZh);
  const options = providedOptions ?? catalog.options;
  const openSettings = useLayoutStore((s) => s.openSettings);

  const listId = useId();
  const searchLabel = isZh ? '搜索模型' : 'Search models';
  const composition = useEditorComposition();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const configureRef = useRef<HTMLButtonElement>(null);
  const optionId = (idx: number) => listId + '-' + idx;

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
    if (allowUnset && !query.trim()) {
      list.push('');
    }
    for (const g of filteredGroups) {
      for (const item of g.items) {
        list.push(item.value);
      }
    }
    return list;
  }, [allowUnset, filteredGroups, query]);

  const selectedIndex = flatValues.indexOf(value);
  const [activeIdx, setActiveIdx] = useState(() => selectedIndex >= 0 ? selectedIndex : 0);
  const unavailable = Boolean(value && !options.some(item => item.value === value));

  useEffect(() => {
    const idx = flatValues.indexOf(value);
    setActiveIdx(idx >= 0 ? idx : 0);
  }, [flatValues, value]);

  useEffect(() => {
    itemRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, flatValues]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composition.isProtected(e) || !ownsKey(e.nativeEvent) || e.shiftKey) return;
    if (e.key === 'ArrowDown' && flatValues.length > 0) {
      e.stopPropagation();
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatValues.length);
    } else if (e.key === 'ArrowUp' && flatValues.length > 0) {
      e.preventDefault(); e.stopPropagation();
      setActiveIdx((i) => (i - 1 + flatValues.length) % flatValues.length);
    } else if (e.key === 'Enter' && flatValues.length > 0) {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      const target = flatValues[activeIdx];
      if (target !== undefined) onSelect(target);
    }
  };

  let flatCursor = 0;

  return (
    <div className="orkeva-pop-in w-[min(272px,calc(100vw-20px))] overflow-hidden rounded-[18px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-dropdown)]"
      onKeyDown={event => {
        if (event.key !== 'Tab' || !onTabExit || !ownsKey(event.nativeEvent)) return;
        event.stopPropagation();
        if (!event.shiftKey && event.target === inputRef.current && configureRef.current) {
          event.preventDefault(); configureRef.current.focus();
        } else if (event.shiftKey && event.target === configureRef.current) {
          event.preventDefault(); inputRef.current?.focus();
        } else onTabExit();
      }}>
      {/* Clean search header */}
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          data-popup-initial-focus=""
          aria-label={searchLabel}
          aria-expanded={true}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={flatValues[activeIdx] !== undefined ? optionId(activeIdx) : undefined}
          value={query}
          onChange={(e) => { setActiveIdx(0); setQuery(e.target.value); }}
          {...composition.bindings}
          onKeyDown={handleKeyDown}
          placeholder={isZh ? '搜索模型...' : 'Search models...'}
          className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
        />
      </div>

      {unavailable && <p role="status" className="break-all px-3.5 py-2 text-[11.5px] text-[var(--text-muted)]">
        {providerRead.confirmed ? t('common.modelUnavailable', { reference: value }) :
          (isZh ? '模型尚未确认：' + value : 'Model not verified: ' + value)}
      </p>}
      {options.length === 0 && !providerRead.confirmed ? (
        <div className="px-3 py-5 text-center">
          <p role={providerRead.phase === 'error' ? 'alert' : 'status'} className="text-[12px] text-[var(--text-muted)]">
            {providerRead.phase === 'error' ? resourceLabels.error : resourceLabels.loading}
          </p>
          {providerRead.phase === 'error' && <button ref={configureRef} type="button"
            onClick={() => { inputRef.current?.focus(); void retryProviders('providers'); }}
            className="mt-2.5 inline-flex cursor-pointer items-center rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--accent)]">{resourceLabels.retry}</button>}
        </div>
      ) : options.length === 0 ? (
        <div className="px-3 py-5 text-center">
          <p role="status" className="text-[12px] text-[var(--text-muted)]">{t('composer.noModelConfigured')}</p>
          <button ref={configureRef} type="button"
            onClick={() => { onConfigureClick?.(); openSettings('providers'); }}
            className="mt-2.5 inline-flex cursor-pointer items-center rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--accent)] transition hover:brightness-105">
            {t('composer.configureModel')}
          </button>
        </div>
      ) : flatValues.length === 0 && (
        <div role="status" className="px-3 py-5 text-center text-[12px] text-[var(--text-muted)]">
          {isZh ? '未找到匹配模型' : 'No matching models'}
        </div>
      )}
      {/* Search controls this listbox; configuration is a separate button. */}
      <div id={listId} role="listbox" aria-label={isZh ? '匹配模型' : 'Matching models'}
        style={{ maxHeight: maxListHeight }} className="overflow-y-auto px-1.5 py-1.5 empty:hidden">
        {flatValues.length > 0 && (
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
                    id={optionId(idx)}
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    onMouseDown={event => event.preventDefault()}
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
                    {selected && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                  </button>
                );
              })()
            )}

            {filteredGroups.map((group, groupIdx) => (
              <div key={group.providerId} role="group" aria-labelledby={listId + '-provider-' + groupIdx}
                className={groupIdx === 0 ? 'pt-0.5' : 'pt-2.5'}>
                <div id={listId + '-provider-' + groupIdx} className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                  {group.providerName}
                </div>
                <div role="none" className="space-y-0.5">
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
                        id={optionId(idx)}
                        role="option"
                        aria-selected={selected}
                        tabIndex={-1}
                        onMouseDown={event => event.preventDefault()}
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
                            <Brain aria-hidden className="h-3 w-3 shrink-0 text-[var(--accent)]/80" />
                          )}
                        </span>
                        {selected && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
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
  ariaLabel?: string;
  ariaDescribedBy?: string;
  ariaBusy?: boolean;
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
  ariaLabel,
  ariaDescribedBy,
  ariaBusy,
  options: providedOptions,
  onChange,
  allowUnset = false,
  unsetLabel,
  size = 'xs',
  align = 'right',
  variant = 'field',
  className = '',
}: ModelSelectProps) {
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const catalog = useModelCatalog();
  const providerRead = useProviderStore(s => s.reads.providers);
  const options = providedOptions ?? catalog.options;

  const popoverId = useId();
  const valueId = popoverId + '-value';
  const { labelledBy, describedBy } = useFieldControlLabels();
  const popupLabel = isZh ? '选择模型' : 'Select model';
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
    const control = triggerRef.current;
    const rect = control?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = Math.min(272, Math.max(0, window.innerWidth - 20));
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

  const popup = useAnchoredPopover({
    id: popoverId, open, mounted: Boolean(open && pos), trigger: triggerRef, panel: menuRef,
    position: updatePosition, onClose: () => setOpen(false), focusOnOpen: true,
  });

  const displayLabel = current?.label ?? (value
    ? (providerRead.confirmed ? t('common.modelUnavailable', { reference: value }) : (isZh ? '模型尚未确认：' + value : 'Model not verified: ' + value))
    : allowUnset ? unsetLabel ?? t('common.inherit') : isZh ? '请选择模型' : 'Select model');

  const isGhost = variant === 'ghost';

  return (
    <div className={`relative inline-block min-w-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={[labelledBy || ariaLabel ? valueId : undefined, describedBy, ariaDescribedBy].filter(Boolean).join(' ') || undefined}
        aria-busy={ariaBusy || undefined}
        aria-expanded={open}
        aria-controls={open && pos ? popoverId : undefined}
        onClick={event => {
          if (open) { popup.close(true); return; }
          event.currentTarget.focus({ preventScroll: true });
          setPos(null); setOpen(true);
        }}
        onKeyDown={event => {
          if (!plainPopoverKey(event.nativeEvent) || event.shiftKey) return;
          if (event.key === 'Enter' || event.key === ' ') {
            if (!consumeRepeatedNativeActivation(event)) event.stopPropagation(); // Keep the first native launcher click.
            return;
          }
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault(); event.stopPropagation();
            setPos(null); setOpen(true);
          }
        }}
        className={
          isGhost
            ? `inline-flex h-8 max-w-full cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12.5px] transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                open
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : current
                    ? 'font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]'
              }`
            : `flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-lg border bg-[var(--bg-input)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                open
                  ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
                  : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
              } ${size === 'xs' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'}`
        }
      >
        <span id={valueId} className={`truncate ${current ? '' : 'text-[var(--text-muted)]'}`}>
          {displayLabel}
        </span>
        {isGhost ? (
          <ChevronUp aria-hidden
            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
              open ? '' : 'rotate-180'
            }`}
          />
        ) : (
          <ChevronDown aria-hidden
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
            id={popoverId}
            role="dialog"
            aria-label={popupLabel}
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
              ownsKey={popup.ownsKey}
              onTabExit={() => popup.close(true)}
              onConfigureClick={() => popup.close(true)}
              onSelect={(id) => { if (popup.close(true)) onChange(id); }}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
