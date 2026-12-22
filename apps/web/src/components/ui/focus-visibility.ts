type Bounds = Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>;
type Clip = { rect: Bounds; x: boolean; y: boolean };

/** Layout presence isn't viewport visibility: every scroll pane can clip a different axis. */
export function hasVisibleBounds(rect: Bounds, viewport: Bounds, clips: readonly Clip[]): boolean {
  let left = Math.max(rect.left, viewport.left);
  let top = Math.max(rect.top, viewport.top);
  let right = Math.min(rect.right, viewport.right);
  let bottom = Math.min(rect.bottom, viewport.bottom);
  for (const clip of clips) {
    if (clip.x) { left = Math.max(left, clip.rect.left); right = Math.min(right, clip.rect.right); }
    if (clip.y) { top = Math.max(top, clip.rect.top); bottom = Math.min(bottom, clip.rect.bottom); }
  }
  return right - left >= 1 && bottom - top >= 1;
}

function scrollport(parent: HTMLElement) {
  const rect = parent.getBoundingClientRect();
  // Client bounds exclude borders/scrollbars, and CSS transforms can scale them.
  const scaleX = rect.width && parent.offsetWidth ? rect.width / parent.offsetWidth : 1;
  const scaleY = rect.height && parent.offsetHeight ? rect.height / parent.offsetHeight : 1;
  const left = rect.left + parent.clientLeft * scaleX;
  const top = rect.top + parent.clientTop * scaleY;
  return {
    rect: { left, top, right: left + parent.clientWidth * scaleX, bottom: top + parent.clientHeight * scaleY },
    scaleX, scaleY,
  };
}

const clipsOverflow = (value: string) => /^(?:auto|scroll|hidden|clip|overlay)$/.test(value);
const scrollsOverflow = (value: string) => /^(?:auto|scroll|overlay)$/.test(value);

function nearestScrollDelta(start: number, end: number, min: number, max: number): number {
  const before = start < min;
  const after = end > max;
  if (min >= max || before === after) return 0;
  const fits = end - start <= max - min;
  return before === fits ? start - min : end - max;
}

/** Reveal intentional keyboard focus within a modal or menu, without scrolling the workbench. */
export function focusWithinSurface(target: HTMLElement, panel: HTMLElement): void {
  if (!panel.contains(target)) return;
  target.focus({ preventScroll: true });
  if (panel.ownerDocument.activeElement === target) revealWithinSurface(target, panel);
}

/** Reveal an already-focused or selected control without changing focus or scrolling outside its surface. */
export function revealWithinSurface(target: HTMLElement, surface: HTMLElement): void {
  const win = surface.ownerDocument.defaultView;
  if (!win || !surface.contains(target)) return;
  for (let pane = target.parentElement; pane && surface.contains(pane); pane = pane.parentElement) {
    const { overflowX, overflowY } = win.getComputedStyle(pane);
    const x = scrollsOverflow(overflowX) && pane.scrollWidth > pane.clientWidth;
    const y = scrollsOverflow(overflowY) && pane.scrollHeight > pane.clientHeight;
    if (!x && !y) continue;
    // Re-read the target after each inner scroll before revealing it in the next ancestor.
    const rect = target.getBoundingClientRect();
    const port = scrollport(pane);
    const left = x ? nearestScrollDelta(rect.left, rect.right, port.rect.left, port.rect.right) / port.scaleX : 0;
    const top = y ? nearestScrollDelta(rect.top, rect.bottom, port.rect.top, port.rect.bottom) / port.scaleY : 0;
    if (left || top) pane.scrollBy({ left, top, behavior: 'instant' });
  }
}

/** Test clipping, not occlusion: an owned popup may overlap its own trigger. */
export function isVisibleOnScreen(target: HTMLElement): boolean {
  const { ownerDocument: doc } = target;
  const win = doc.defaultView;
  if (!win || !target.isConnected || target.closest('[inert],[hidden]') || !target.getClientRects().length ||
      win.getComputedStyle(target).visibility !== 'visible') return false;
  const clips: Clip[] = [];
  for (let parent = target.parentElement; parent && parent !== doc.documentElement; parent = parent.parentElement) {
    const { overflowX, overflowY } = win.getComputedStyle(parent);
    const x = clipsOverflow(overflowX);
    const y = clipsOverflow(overflowY);
    if (x || y) clips.push({ rect: scrollport(parent).rect, x, y });
  }
  const visual = win.visualViewport;
  return hasVisibleBounds(target.getBoundingClientRect(), {
    left: visual?.offsetLeft ?? 0,
    top: visual?.offsetTop ?? 0,
    right: Math.min(doc.documentElement.clientWidth, visual ? visual.offsetLeft + visual.width : Infinity),
    bottom: Math.min(doc.documentElement.clientHeight, visual ? visual.offsetTop + visual.height : Infinity),
  }, clips);
}

/** Used only for focus recovery, never to remove a scrolled control from the logical tab order. */
export function restoreVisibleFocus(...targets: readonly (HTMLElement | null | undefined)[]): boolean {
  for (const target of targets) {
    if (target && target.tabIndex >= -1 && !target.matches(':disabled,[aria-disabled="true"]') && isVisibleOnScreen(target)) {
      target.focus({ preventScroll: true });
      if (target.ownerDocument.activeElement === target) return true;
    }
  }
  return false;
}

/** Observe clipping by layout changes, including a disconnected trigger; scroll handlers react immediately. */
export function observeAnchorVisibility(anchor: HTMLElement, onHidden: () => void): () => void {
  const Observer = anchor.ownerDocument.defaultView?.IntersectionObserver;
  if (!Observer) return () => {};
  const observer = new Observer(() => { if (!isVisibleOnScreen(anchor)) onHidden(); });
  observer.observe(anchor);
  return () => observer.disconnect();
}
