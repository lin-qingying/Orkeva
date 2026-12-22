import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain } from 'lucide-react';
import { isTopPopoverLayer, popPopoverLayer, pushPopoverLayer, useDialogOwnedPortal } from '../../components/ui/dialog-layer';
import { useI18n } from '../../subsystems/i18n';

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
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const stops = useMemo<string[]>(() => Array.from(new Set(levels.filter(Boolean))), [levels]);
  useDialogOwnedPortal(popoverRef, open && pos !== null && stops.length >= 2);

  const effectiveValue = useMemo(() => {
    if (value && stops.includes(value)) return value;
    if (defaultEffort && stops.includes(defaultEffort)) return defaultEffort;
    return stops[Math.floor(stops.length / 2)] ?? stops[0] ?? '';
  }, [defaultEffort, stops, value]);

  const activeIdx = useMemo(() => {
    const idx = stops.indexOf(effectiveValue);
    return idx >= 0 ? idx : 0;
  }, [effectiveValue, stops]);

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cardWidth = Math.max(196, Math.min(256, stops.length * 46 + 24));
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
    const openUp = spaceBelow < 88 && rect.top > spaceBelow;
    const rawLeft = rect.left + rect.width / 2 - cardWidth / 2;
    const left = Math.max(10, Math.min(rawLeft, window.innerWidth - cardWidth - 10));

    if (openUp) {
      setPos({ left, bottom: window.innerHeight - rect.top + gap });
    } else {
      setPos({ left, top: rect.bottom + gap });
    }
  }, [stops.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    pushPopoverLayer(popoverId, triggerRef.current);
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        popoverRef.current &&
        !popoverRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTopPopoverLayer(popoverId) && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && e.key === 'Escape') {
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

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    pickStopFromClientX(e.clientX);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    pickStopFromClientX(e.clientX);
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  };

  const handleTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(stops[Math.min(stops.length - 1, activeIdx + 1)]!);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(stops[Math.max(0, activeIdx - 1)]!);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(stops[0]!);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(stops[stops.length - 1]!);
    }
  };

  const ratio = activeIdx / (stops.length - 1);
  const activeLabel = formatEffortLabel(effectiveValue, isZh);
  const cardWidth = Math.max(196, Math.min(256, stops.length * 46 + 24));

  return (
    <div className="relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={isZh ? `思考强度：${activeLabel}` : `Reasoning effort: ${activeLabel}`}
        className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] transition outline-none ${
          open
            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
        <span className="font-medium">{activeLabel}</span>
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
            }}
            className="fixed z-[9998]"
          >
            <div
              style={{ width: cardWidth }}
              className="orkeva-pop-in rounded-[16px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 pt-3 pb-2.5 shadow-[var(--shadow-dropdown)]"
            >
              {/* Slim precision track (drag or click anywhere) */}
              <div
                ref={trackRef}
                role="slider"
                tabIndex={0}
                aria-label={isZh ? '思考强度' : 'Reasoning effort'}
                aria-valuemin={0}
                aria-valuemax={stops.length - 1}
                aria-valuenow={activeIdx}
                aria-valuetext={activeLabel}
                onPointerDown={handleTrackPointerDown}
                onPointerMove={handleTrackPointerMove}
                onPointerUp={handleTrackPointerUp}
                onPointerCancel={handleTrackPointerUp}
                onKeyDown={handleTrackKeyDown}
                className="group relative flex h-6 w-full cursor-pointer touch-none items-center select-none outline-none"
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
                    <button
                      key={stop}
                      type="button"
                      onClick={() => onChange(stop)}
                      style={{
                        left:
                          idx === 0
                            ? '0px'
                            : idx === stops.length - 1
                              ? '100%'
                              : `calc(8px + (100% - 16px) * ${stopRatio})`,
                      }}
                      className={`absolute top-0 cursor-pointer whitespace-nowrap text-[11px] leading-4 transition ${alignClass} ${
                        isCurrent
                          ? 'font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                      }`}
                    >
                      {formatEffortLabel(stop, isZh)}
                    </button>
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
