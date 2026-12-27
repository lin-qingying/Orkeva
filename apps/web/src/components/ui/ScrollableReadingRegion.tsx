import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { measureReadingScrollAxes, shouldFollowReadingEnd, type ReadingScrollAxes } from '../../subsystems/keybindings/native-reading-scroll';
import { invalidateShortcutPresentation } from '../../subsystems/keybindings/runtime';
import { immediateReadingScrollDestination } from './immediate-reading-scroll';

/** A reading viewport gets one keyboard scroll target, and only while
 * its content actually overflows. By default its native scrolling is kept;
 * explicit pan viewports may opt into synchronous keyboard intents so a
 * browser's earlier key animation cannot undo a later pan command. */
export function ScrollableReadingRegion({ label, children, className = '', enabled = true, resetKey, followEnd = false, viewportRef, id, keyboardScroll = 'native' }: {
  label: string;
  children: ReactNode;
  /** Optional public viewport handle for a caller's explicit panning controls. */
  viewportRef?: Ref<HTMLDivElement>;
  id?: string;
  /** Opt in only for a viewport with immediate manual panning semantics. */
  keyboardScroll?: 'native' | 'instant';
  className?: string;
  enabled?: boolean;
  /** New document/opening; never inherit a previously read document's offset. */
  resetKey?: unknown;
  /** Streaming logs open at the end and follow only while the reader is there. */
  followEnd?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useImperativeHandle(viewportRef, () => viewport.current!, []);
  const previousEnd = useRef<number>(undefined);
  const [axes, setAxes] = useState<ReadingScrollAxes>();
  const measure = () => {
    const node = viewport.current;
    if (node && enabled && followEnd) {
      const end = Math.max(0, node.scrollHeight - node.clientHeight);
      // Compare the actual position to the last measured end, before the
      // mutation extended the content. This also handles an End key whose
      // scroll event has not yet been delivered and a shrinking viewport.
      if (shouldFollowReadingEnd(previousEnd.current, node.scrollTop, end)) node.scrollTop = end;
      previousEnd.current = end;
    }
    setAxes(node && enabled ? measureReadingScrollAxes(node) : undefined);
  };
  useLayoutEffect(() => {
    if (viewport.current) {
      previousEnd.current = undefined;
      viewport.current.scrollTop = followEnd ? viewport.current.scrollHeight : 0;
      viewport.current.scrollLeft = 0;
    }
    measure();
  // The opening identity, not ordinary render/resize, resets reading progress.
  }, [resetKey, followEnd]);
  useLayoutEffect(() => {
    const node = viewport.current;
    const body = content.current;
    const win = node?.ownerDocument.defaultView;
    measure();
    if (!node || !body || !win || !enabled) return;
    // Both the viewport and content can change size (including font loading).
    // Text mutations can also create horizontal overflow without resizing
    // a block's border box, so observe the owned content subtree.
    const resize = new win.ResizeObserver(measure);
    resize.observe(node);
    resize.observe(body);
    const mutation = new win.MutationObserver(measure);
    mutation.observe(body, { childList: true, characterData: true, subtree: true, attributes: true });
    const fonts = node.ownerDocument.fonts;
    fonts?.addEventListener('loadingdone', measure);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      fonts?.removeEventListener('loadingdone', measure);
    };
  }, [enabled, children, followEnd]);
  useLayoutEffect(() => { invalidateShortcutPresentation(); }, [axes]);
  return <div ref={viewport} id={id} role={enabled ? 'region' : undefined} aria-label={enabled ? label : undefined}
    data-reading-scroll-region={enabled ? '' : undefined}
    tabIndex={enabled && axes ? 0 : -1}
    onKeyDown={enabled && keyboardScroll === 'instant' ? event => {
      const node = event.currentTarget;
      const ownsFocus = event.target === node && node.ownerDocument.activeElement === node;
      if (!ownsFocus || event.defaultPrevented) return;
      const direction = node.ownerDocument.defaultView?.getComputedStyle(node).direction === 'rtl' ? 'rtl' : 'ltr';
      const destination = immediateReadingScrollDestination(event.nativeEvent, ownsFocus,
        measureReadingScrollAxes(node), node, direction);
      if (!destination) return;
      // Stop the native compositor trajectory at its sole source: this
      // applicable key press. Wheel/touch, descendants and other readers
      // keep their original browser behavior and no scroll event is vetoed.
      event.preventDefault();
      node.scrollTo({ ...destination, behavior: 'instant' });
    } : undefined}
    className={'min-w-0 overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] ' + className}>
    <div ref={content} className="min-w-0">{children}</div>
  </div>;
}
