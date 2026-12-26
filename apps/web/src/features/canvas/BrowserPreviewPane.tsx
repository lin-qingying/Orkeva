import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useI18n } from '../../subsystems/i18n';

type Direction = 'left' | 'right' | 'up' | 'down';
const initial = { left: false, right: false, up: false, down: false };

/** Keep the full-size browsing surface in a scrollable, positive-coordinate
 * box. Native parent keys and explicit pan controls work even for a
 * cross-origin frame that owns its own page gestures. */
export function BrowserPreviewPane({ active, label, caption, resetKey, children }: {
  active: boolean;
  label: string;
  caption: string;
  resetKey?: unknown;
  children: ReactNode;
}) {
  const zh = useI18n().locale === 'zh-CN';
  const viewportId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [canPan, setCanPan] = useState(initial);
  useLayoutEffect(() => {
    const el = scroller.current, body = content.current;
    const win = el?.ownerDocument.defaultView;
    if (!active || !el || !body || !win) return;
    const update = () => {
      const next = {
        left: el.scrollLeft > 1,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
        up: el.scrollTop > 1,
        down: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
      };
      setCanPan(prior => prior.left === next.left && prior.right === next.right && prior.up === next.up && prior.down === next.down ? prior : next);
    };
    update();
    const observer = new win.ResizeObserver(update);
    observer.observe(el); observer.observe(body);
    el.addEventListener('scroll', update, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', update); };
  }, [active, children]);
  const pan = (direction: Direction, trigger: HTMLButtonElement) => {
    const el = scroller.current;
    if (!active || !el || !canPan[direction]) return;
    const dx = Math.max(32, Math.floor(el.clientWidth * 0.75)), dy = Math.max(32, Math.floor(el.clientHeight * 0.75));
    el.scrollBy({ left: direction === 'left' ? -dx : direction === 'right' ? dx : 0,
      top: direction === 'up' ? -dy : direction === 'down' ? dy : 0, behavior: 'instant' });
    const atEdge = direction === 'left' ? el.scrollLeft <= 1
      : direction === 'right' ? el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
      : direction === 'up' ? el.scrollTop <= 1 : el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    // A directional button becomes natively disabled at its reached edge.
    // Keep an explicitly focused user's continuation in this same pane,
    // before disabling the trigger could lose focus to the dialog header.
    // Resizing/observing the viewport does not change focus.
    if (atEdge && trigger.ownerDocument.activeElement === trigger) el.focus({ preventScroll: true });
  };
  const actions = [
    ['left', ArrowLeft, zh ? '向左滚动预览' : 'Scroll preview left'],
    ['right', ArrowRight, zh ? '向右滚动预览' : 'Scroll preview right'],
    ['up', ArrowUp, zh ? '向上滚动预览' : 'Scroll preview up'],
    ['down', ArrowDown, zh ? '向下滚动预览' : 'Scroll preview down'],
  ] as const;
  return <div hidden={!active} inert={!active || undefined} aria-hidden={!active || undefined}
    style={!active ? { display: 'none' } : undefined}
    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
      <span className="min-w-0 break-words text-ui-10-5px text-[var(--text-secondary)]">{caption}</span>
      <div className="flex items-center gap-0.5">
        {actions.map(([direction, Icon, name]) => <IconButton key={direction}
          size="sm" touchTarget="comfortable" label={name} icon={<Icon className="h-3.5 w-3.5" />}
          aria-controls={viewportId} disabled={!canPan[direction]}
          onClick={event => pan(direction, event.currentTarget)} />)}
      </div>
    </div>
    <ScrollableReadingRegion label={label} id={viewportId} enabled={active} viewportRef={scroller} resetKey={resetKey}
      className="min-h-0 min-w-0 flex-1 bg-[var(--bg-canvas)]">
      {/* max-content plus min-width:100% centres a fitting frame, never a
          wider one. Both horizontal edges remain in the positive scroll range. */}
      <div ref={content} className="flex w-max min-w-full items-start justify-center p-3">
        {children}
      </div>
    </ScrollableReadingRegion>
  </div>;
}
