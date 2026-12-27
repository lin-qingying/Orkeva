import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { plainPopoverKey, useAnchoredPopover } from '../../components/ui/anchored-popover';
import { useI18n } from '../../subsystems/i18n';
import { consumeRepeatedNativeActivation } from '../../components/ui/native-activation';

function formatEffortLabel(level: string, isZh: boolean): string {
  const key = level.trim().toLowerCase();
  if (!key) return isZh ? '默认' : 'Default';
  const zhMap: Record<string, string> = {
    none: '关',
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
  };
  const enMap: Record<string, string> = {
    none: 'Off',
    minimal: 'Min',
    low: 'Low',
    medium: 'Med',
    high: 'High',
    xhigh: 'XH',
    max: 'Max',
  };
  if (isZh) return zhMap[key] ?? level;
  return enMap[key] ?? level.charAt(0).toUpperCase() + level.slice(1);
}

export function effortIndexByKey(key: string, current: number, count: number): number | undefined {
  if (count < 2) return undefined;
  if (key === 'ArrowRight' || key === 'ArrowUp') return Math.min(count - 1, current + 1);
  if (key === 'ArrowLeft' || key === 'ArrowDown') return Math.max(0, current - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
}

interface ReasoningEffortPickerProps {
  levels: string[];
  value: string;
  defaultEffort?: string;
  onChange: (effort: string) => void;
}

/**
 * Minimal, precision-crafted Reasoning Effort slider placed immediately left of ModelSelect.
 * Harmonizes with the monochrome studio surface — zero shouting accents or redundant headings.
 */
export function ReasoningEffortPicker({
  levels,
  value,
  defaultEffort,
  onChange,
}: ReasoningEffortPickerProps) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';

  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragPointer = useRef<number | null>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const stops = useMemo<string[]>(() => Array.from(new Set(levels.filter(Boolean))), [levels]);

  const effectiveValue = useMemo(() => {
    if (value && stops.includes(value)) return value;
    if (defaultEffort && stops.includes(defaultEffort)) return defaultEffort;
    return stops[Math.floor(stops.length / 2)] ?? stops[0] ?? '';
  }, [defaultEffort, stops, value]);

  const activeIdx = useMemo(() => {
    const idx = stops.indexOf(effectiveValue);
    return idx >= 0 ? idx : 0;
  }, [effectiveValue, stops]);

  const cardWidth = Math.max(196, Math.min(256, stops.length * 46 + 24));
  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(cardWidth, Math.max(0, window.innerWidth - 20));
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
    const openUp = spaceBelow < 88 && rect.top > spaceBelow;
    const rawLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(10, Math.min(rawLeft, window.innerWidth - width - 10));

    if (openUp) {
      setPos({ left, bottom: window.innerHeight - rect.top + gap });
    } else {
      setPos({ left, top: rect.bottom + gap });
    }
  }, [cardWidth]);

  const popup = useAnchoredPopover({
    id: popoverId, open: open && stops.length >= 2, mounted: Boolean(open && pos && stops.length >= 2),
    trigger: triggerRef, panel: popoverRef, position: updatePosition, focusOnOpen: true,
    onClose: () => {
      const pointer = dragPointer.current;
      const track = trackRef.current;
      dragPointer.current = null;
      if (pointer !== null && track?.hasPointerCapture(pointer)) track.releasePointerCapture(pointer);
      setDragging(false);
      setOpen(false);
    },
  });

  const pickStopFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || stops.length < 2) return;
      const rect = el.getBoundingClientRect();
      const pad = 8;
      const usable = Math.max(1, rect.width - pad * 2);
      const rel = Math.max(0, Math.min(1, (clientX - rect.left - pad) / usable));
      const idx = Math.round(rel * (stops.length - 1));
      const next = stops[idx];
      if (next !== undefined && next !== effectiveValue) {
        onChange(next);
      }
    },
    [effectiveValue, onChange, stops],
  );

  if (stops.length < 2) return null;

  const handleTrackPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || dragPointer.current !== null) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    dragPointer.current = event.pointerId;
    setDragging(true);
    pickStopFromClientX(event.clientX);
  };

  const handleTrackPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointer.current === event.pointerId) pickStopFromClientX(event.clientX);
  };

  const handleTrackPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointer.current !== event.pointerId) return;
    dragPointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };

  const handleTrackKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.shiftKey || !popup.ownsKey(event.nativeEvent)) return;
    const next = effortIndexByKey(event.key, activeIdx, stops.length);
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (next !== activeIdx) onChange(stops[next]!);
  };

  const ratio = activeIdx / (stops.length - 1);
  const activeLabel = formatEffortLabel(effectiveValue, isZh);
  const pickerLabel = isZh ? '思考强度' : 'Reasoning effort';

  return (
    <div className="relative inline-flex min-w-0 max-w-full items-center">
      <button
        ref={triggerRef}
        type="button"
        aria-label={isZh ? `思考强度：${activeLabel}` : `Reasoning effort: ${activeLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open && pos ? popoverId : undefined}
        onClick={event => {
          if (open) { popup.close(true); return; }
          event.currentTarget.focus({ preventScroll: true });
          setPos(null);
          setOpen(true);
        }}
        onKeyDown={event => {
          if ((event.key !== 'Enter' && event.key !== ' ') || event.shiftKey || !plainPopoverKey(event.nativeEvent)) return;
          if (!consumeRepeatedNativeActivation(event)) event.stopPropagation();
        }}
        className={`inline-flex h-8 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-full px-2.5 text-ui-12px transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
          open
            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Brain aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
        <span className="truncate font-medium">{activeLabel}</span>
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={pickerLabel}
            onKeyDown={event => {
              if (event.key !== 'Tab' || !popup.ownsKey(event.nativeEvent)) return;
              event.stopPropagation();
              popup.close(true); // Leave the actual next/previous Tab stop to the browser.
            }}
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
            }}
            className="fixed z-[9998]"
          >
            <div
              style={{ width: `min(${cardWidth}px, calc(100vw - 20px))` }}
              className="orkeva-pop-in rounded-[16px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 pt-3 pb-2.5 shadow-[var(--shadow-dropdown)]"
            >
              {/* Slim precision track (drag or click anywhere) */}
              <div
                ref={trackRef}
                role="slider"
                tabIndex={0}
                data-popup-initial-focus=""
                aria-label={pickerLabel}
                aria-valuemin={0}
                aria-valuemax={stops.length - 1}
                aria-valuenow={activeIdx}
                aria-valuetext={activeLabel}
                onPointerDown={handleTrackPointerDown}
                onPointerMove={handleTrackPointerMove}
                onPointerUp={handleTrackPointerUp}
                onPointerCancel={handleTrackPointerUp}
                onLostPointerCapture={handleTrackPointerUp}
                onKeyDown={handleTrackKeyDown}
                className="group relative flex h-6 w-full cursor-pointer touch-none items-center rounded-sm select-none focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                {/* Base rail */}
                <div className="absolute right-2 left-2 h-[4px] rounded-full bg-[var(--border-default)]" />

                {/* Active monochrome progress rail */}
                <div
                  style={{ width: `calc((100% - 16px) * ${ratio})` }}
                  className={`pointer-events-none absolute left-2 h-[4px] rounded-full bg-[var(--text-primary)] ${
                    dragging ? '' : 'transition-[width] duration-150 ease-out'
                  }`}
                />

                {/* Precision stop notches */}
                {stops.map((stop, idx) => {
                  const stopRatio = idx / (stops.length - 1);
                  const passed = idx <= activeIdx;
                  return (
                    <span
                      key={stop}
                      style={{ left: `calc(8px + (100% - 16px) * ${stopRatio})` }}
                      className={`pointer-events-none absolute top-1/2 h-[6px] w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors ${
                        passed ? 'bg-[var(--text-primary)]' : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  );
                })}

                {/* Tactile thumb knob */}
                <div
                  style={{ left: `calc(8px + (100% - 16px) * ${ratio})` }}
                  className={`pointer-events-none absolute top-1/2 h-[15px] w-[15px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--text-primary)] bg-[var(--bg-panel)] shadow-[0_1px_4px_rgba(0,0,0,0.18)] ${
                    dragging
                      ? 'scale-110'
                      : 'transition-[left,transform] duration-150 ease-out group-hover:scale-110'
                  }`}
                />
              </div>

              {/* Stop labels aligned directly beneath each tick */}
              <div className="relative mt-1 h-4 w-full">
                {stops.map((stop, idx) => {
                  const stopRatio = idx / (stops.length - 1);
                  const isCurrent = idx === activeIdx;
                  const alignClass =
                    idx === 0
                      ? 'translate-x-0'
                      : idx === stops.length - 1
                        ? '-translate-x-full'
                        : '-translate-x-1/2';
                  return (
                    <Button
                      key={stop}
                      type="button"
                      variant="plain"
                      tabIndex={-1}
                      aria-pressed={isCurrent}
                      onClick={() => {
                        trackRef.current?.focus({ preventScroll: true });
                        if (stop !== effectiveValue) onChange(stop);
                      }}
                      style={{
                        left:
                          idx === 0
                            ? '0px'
                            : idx === stops.length - 1
                              ? '100%'
                              : `calc(8px + (100% - 16px) * ${stopRatio})`,
                      }}
                      className={`absolute top-0 cursor-pointer whitespace-nowrap text-ui-11px leading-4 transition ${alignClass} ${
                        isCurrent
                          ? 'font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                      }`}
                    >
                      {formatEffortLabel(stop, isZh)}
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
