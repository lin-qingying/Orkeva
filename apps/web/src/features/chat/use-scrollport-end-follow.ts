import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

type ScrollGeometry = Pick<HTMLElement, 'clientHeight' | 'scrollHeight' | 'scrollTop'>;
type Snapshot = { height: number; atEnd: boolean };
const distance = (el: ScrollGeometry) => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);

export const scrollportSnapshot = (el: ScrollGeometry): Snapshot => ({
  height: el.clientHeight,
  atEnd: distance(el) <= 2,
});

/** Retain the end only when the old viewport really was at the end. The
 * near-bottom threshold for the Jump pill is deliberately not used here. */
export function scrollportResizeTarget(before: Snapshot, next: ScrollGeometry): number | undefined {
  return before.height !== next.clientHeight && before.atEnd
    ? Math.max(0, next.scrollHeight - next.clientHeight)
    : undefined;
}

/** A flex scrollport changes its real visible height when the in-flow composer
 * grows, shrinks or wraps. Keep an existing bottom reader pinned without
 * stealing an older reading position, selection, or editor focus. */
export function useScrollportEndFollow(
  ref: RefObject<HTMLElement | null>,
  owner: unknown,
  onNearEnd: (near: boolean) => void,
) {
  const previous = useRef<Snapshot | null>(null);
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // A layout-induced scroll event may arrive before the resize observer.
    // Keep the pre-resize geometry until that resize has been reconciled.
    if (!previous.current || previous.current.height === el.clientHeight) previous.current = scrollportSnapshot(el);
    onNearEnd(distance(el) < 80);
  }, [ref, onNearEnd]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    previous.current = scrollportSnapshot(el);
    const observer = new ResizeObserver(() => {
      if (ref.current !== el || !el.isConnected) return;
      const before = previous.current;
      if (!before || before.height === el.clientHeight) return;
      const target = scrollportResizeTarget(before, el);
      if (target !== undefined) el.scrollTo({ top: target, behavior: 'instant' });
      previous.current = scrollportSnapshot(el);
      onNearEnd(distance(el) < 80);
    });
    observer.observe(el);
    return () => { observer.disconnect(); previous.current = null; };
  }, [ref, owner, onNearEnd]);

  return onScroll;
}
