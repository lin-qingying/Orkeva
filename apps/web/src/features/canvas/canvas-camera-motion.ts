import { getViewportForBounds, useReactFlow, useStoreApi, type Viewport } from '@xyflow/react';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { motionDuration, useReducedMotion } from '../../subsystems/motion';
import { clampCanvasZoom } from './canvas-zoom';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';
import { useGraphStore } from '../../stores/graphStore';

type Point = { x: number; y: number };
export function zoomViewportAtPoint(viewport: Viewport, point: Point, factor: number): Viewport {
  const zoom = clampCanvasZoom(viewport.zoom * factor);
  const scale = zoom / viewport.zoom;
  return { zoom, x: point.x - (point.x - viewport.x) * scale, y: point.y - (point.y - viewport.y) * scale };
}

/** One owner for camera animations. A policy change completes the exact
 * pending destination immediately; real navigation supersedes that plan. */
export function useCanvasCameraMotion() {
  const flow = useStoreApi();
  const { setViewport, getNodesBounds } = useReactFlow();
  const reduced = useReducedMotion();
  const pending = useRef<{ viewport: Viewport; visit: CanvasTaskVisit } | null>(null);

  const forget = useCallback(() => { pending.current = null; }, []);
  const interrupt = useCallback(() => {
    if (!pending.current) return;
    pending.current = null;
    const [x, y, zoom] = flow.getState().transform;
    void setViewport({ x, y, zoom }, { duration: 0 });
  }, [flow, setViewport]);
  const move = useCallback((viewport: Viewport, requestedDuration: number) => {
    const visit = captureCanvasTaskVisit(useGraphStore.getState());
    if (!visit || !flow.getState().panZoom) return;
    const duration = motionDuration(requestedDuration);
    const plan = { viewport, visit };
    pending.current = duration ? plan : null;
    void setViewport(viewport, { duration }).then(() => {
      if (pending.current === plan) pending.current = null;
    });
  }, [flow, setViewport]);
  useLayoutEffect(() => {
    if (!reduced || !pending.current) return;
    const plan = pending.current;
    pending.current = null;
    if (isCurrentCanvasTaskVisit(plan.visit, useGraphStore.getState())) void setViewport(plan.viewport, { duration: 0 });
  }, [reduced, setViewport]);
  useLayoutEffect(() => useGraphStore.subscribe(state => {
    const plan = pending.current;
    if (!plan || isCurrentCanvasTaskVisit(plan.visit, state)) return;
    pending.current = null;
    // Interrupt a retired interpolation without navigating to its target.
    const [x, y, zoom] = flow.getState().transform;
    void setViewport({ x, y, zoom }, { duration: 0 });
  }), [flow, setViewport]);

  const zoomBy = useCallback((factor: number, duration = 180, point?: Point) => {
    const { transform: [x, y, zoom], width, height } = flow.getState();
    move(zoomViewportAtPoint({ x, y, zoom }, point ?? { x: width / 2, y: height / 2 }, factor), duration);
  }, [flow, move]);
  const fit = useCallback(() => {
    const { nodeLookup, width, height, minZoom, maxZoom } = flow.getState();
    const ids = [...nodeLookup.values()].filter(node => !node.hidden && node.measured.width && node.measured.height).map(node => node.id);
    if (!ids.length || !width || !height) return;
    move(getViewportForBounds(getNodesBounds(ids), width, height, minZoom, maxZoom, 0.2), 280);
  }, [flow, getNodesBounds, move]);
  const center = useCallback((x: number, y: number, zoom: number, duration: number) => {
    const { width, height } = flow.getState();
    move({ x: width / 2 - x * zoom, y: height / 2 - y * zoom, zoom }, duration);
  }, [flow, move]);

  return { zoomBy, fit, center, forget, interrupt };
}
