import { gestureUsesNativeKey, type NativeKey } from './native-editor-input';

export type ReadingScrollAxes = 'horizontal' | 'vertical' | 'both';

const canScroll = (overflow: string) => /^(auto|scroll|overlay)$/.test(overflow);

/** Actual overflow in the reading viewport, not a declared CSS max height. */
export function measureReadingScrollAxes(element: HTMLElement): ReadingScrollAxes | undefined {
  if (!element.clientWidth || !element.clientHeight) return undefined;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style) return undefined;
  const x = canScroll(style.overflowX) && element.scrollWidth > element.clientWidth;
  const y = canScroll(style.overflowY) && element.scrollHeight > element.clientHeight;
  return x && y ? 'both' : x ? 'horizontal' : y ? 'vertical' : undefined;
}

/** Only the actual reading area's own focus, never a nested editor/control. */
export function focusedReadingScrollAxes(element: Element | null): ReadingScrollAxes | undefined {
  const win = element?.ownerDocument.defaultView;
  return win && element instanceof win.HTMLElement && element.hasAttribute('data-reading-scroll-region')
    ? measureReadingScrollAxes(element) : undefined;
}

export function nativeReadingScrollKey(event: NativeKey, axes: ReadingScrollAxes | undefined): boolean {
  if (!axes || event.altKey || event.ctrlKey || event.metaKey) return false;
  const horizontal = axes !== 'vertical' && /^(?:ArrowLeft|ArrowRight)$/.test(event.key);
  const vertical = axes !== 'horizontal' && /^(?:ArrowUp|ArrowDown|PageUp|PageDown|Home|End|Space| )$/.test(event.key);
  return horizontal || vertical;
}

export function nativeReadingScrollGesture(combo: string, platform: 'mac' | 'other', axes: ReadingScrollAxes): boolean {
  return gestureUsesNativeKey(combo, platform, event => nativeReadingScrollKey(event, axes));
}


/** Compare against the old bottom, not newly appended content. A viewport
 * which shrank/clamped its scroll position can still be at the new bottom. */
export function shouldFollowReadingEnd(previousEnd: number | undefined, scrollTop: number, end: number): boolean {
  return previousEnd === undefined || scrollTop >= Math.min(previousEnd, end) - 2;
}
