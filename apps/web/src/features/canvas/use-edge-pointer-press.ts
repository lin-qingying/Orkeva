import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit } from './canvas-task-visit';

// Keep the browser's native click (and normal pan/scroll/cancellation).
// A hover-created HTML portal must not become the release target of an
// already-started SVG press. This is an ownership boundary, not a hover delay.
const CLICK_SLOP = 8; // CSS pixels; allow incidental pointer/touch jitter.

interface EdgePress {
  pointerId: number;
  root: SVGGElement;
  valid: boolean;
  released: boolean;
  stop: () => void;
  current: () => boolean;
}

export function useEdgePointerPress(edgeId: string, source: string, target: string) {
  const [pressing, setPressing] = useState(false);
  const pressRef = useRef<EdgePress | null>(null);

  useEffect(() => () => {
    pressRef.current?.stop();
    pressRef.current = null;
  }, []);

  function begin(event: ReactPointerEvent<SVGGElement>) {
    const root = event.currentTarget;
    // React portal events also bubble through this component. Only a real SVG
    // down owns the SVG click; a settled pill remains an ordinary HTML button.
    if (!(event.target instanceof Node) || !root.contains(event.target) ||
        !event.isPrimary || event.button !== 0 || event.buttons !== 1) return;

    const visit = captureCanvasTaskVisit(useGraphStore.getState());
    if (!visit) return;
    const current = () => {
      const state = useGraphStore.getState();
      const route = useLayoutStore.getState().route;
      return root.isConnected && route.kind === 'task' && route.taskId === visit.taskId &&
        isCurrentCanvasTaskVisit(visit, state) &&
        !!state.graph?.edges.some(edge => edge.id === edgeId && edge.source === source && edge.target === target);
    };
    if (!current()) return;

    const previous = pressRef.current;
    if (previous && !previous.released && previous.pointerId !== event.pointerId) {
      previous.valid = false;
      return;
    }
    previous?.stop();
    const listeners = new AbortController();
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const hit = (event: PointerEvent) => root.contains(root.ownerDocument.elementFromPoint(event.clientX, event.clientY));
    const withinSlop = (event: PointerEvent) =>
      Math.hypot(event.clientX - startX, event.clientY - startY) <= CLICK_SLOP;
    // Each listener is scoped to this press; never capture or suppress a
    // canvas event. In particular the release target is already determined
    // when the native pointerup capture handler restores ordinary hit-testing.
    const press: EdgePress = { root, pointerId, valid: true, released: false, current,
      stop: () => listeners.abort() };
    const options = { capture: true, signal: listeners.signal };
    function finish(valid: boolean) {
      press.valid &&= valid;
      press.released = true;
      listeners.abort();
      if (pressRef.current === press) setPressing(false);
    }
    function cancel() { finish(false); }
    function move(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      // The release may have happened outside the browser. A subsequent
      // movement with no buttons is cancellation, not a permanently inert pill.
      if (event.buttons === 0) { cancel(); return; }
      if (event.buttons !== 1 || !withinSlop(event) || !hit(event)) press.valid = false;
    }
    function release(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      finish(event.button === 0 && event.buttons === 0 && current() && withinSlop(event) && hit(event));
    }
    function otherDown() { press.valid = false; }
    function pointerCancel(event: PointerEvent) {
      if (event.pointerId === pointerId) cancel();
    }
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    win.addEventListener('pointerdown', otherDown, options);
    win.addEventListener('pointermove', move, options);
    win.addEventListener('pointerup', release, options);
    win.addEventListener('pointercancel', pointerCancel, options);
    win.addEventListener('lostpointercapture', pointerCancel, options);
    win.addEventListener('blur', cancel, { signal: listeners.signal });
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal: listeners.signal });
    const unsubscribeGraph = useGraphStore.subscribe(() => { if (!current()) cancel(); });
    const unsubscribeLayout = useLayoutStore.subscribe(() => { if (!current()) cancel(); });
    listeners.signal.addEventListener('abort', () => { unsubscribeGraph(); unsubscribeLayout(); }, { once: true });
    pressRef.current = press;
    setPressing(true);
  }

  function ownsClick(event: ReactMouseEvent<SVGGElement>) {
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
      // Settled portal controls retain their ordinary click behavior.
      return true;
    }
    const press = pressRef.current;
    if (event.detail === 0) {
      // Preserve the non-pointer click mechanism for accessibility.
      return !pressing;
    }
    const native = event.nativeEvent;
    if (!press || !press.released || press.root !== event.currentTarget ||
        ('pointerId' in native && native.pointerId !== press.pointerId)) return false;
    pressRef.current = null;
    return press.valid && event.button === 0 && press.current();
  }

  return { pressing, begin, ownsClick };
}
