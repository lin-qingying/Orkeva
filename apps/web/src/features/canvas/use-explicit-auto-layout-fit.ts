import { getViewportForBounds, useReactFlow, useStoreApi } from '@xyflow/react';
import { useLayoutEffect } from 'react';
import { useGraphStore } from '../../stores/graphStore';
import { currentExplicitAutoLayoutFit, sameLayoutPosition } from './explicit-auto-layout';

/** Fit once the matching React Flow instance owns the actual arranged and
 * measured nodes, not on an arbitrary timeout after computing their positions. */
export function useExplicitAutoLayoutFit(beforeFit: () => void) {
  const fit = useGraphStore(currentExplicitAutoLayoutFit);
  const flow = useStoreApi();
  const { setViewport } = useReactFlow();
  useLayoutEffect(() => {
    if (!fit) return;
    let consumed = false;
    const apply = () => {
      if (consumed || currentExplicitAutoLayoutFit(useGraphStore.getState()) !== fit) return;
      const state = flow.getState();
      if (!state.panZoom || !state.width || !state.height || state.nodeLookup.size !== Object.keys(fit.positions).length) return;
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const [id, position] of Object.entries(fit.positions)) {
        const actual = state.nodeLookup.get(id);
        const measured = actual?.measured;
        const absolute = actual?.internals.positionAbsolute;
        if (!actual || !absolute || !measured?.width || !measured.height || !sameLayoutPosition(actual.position, position)) return;
        left = Math.min(left, absolute.x);
        top = Math.min(top, absolute.y);
        right = Math.max(right, absolute.x + measured.width);
        bottom = Math.max(bottom, absolute.y + measured.height);
      }
      if (!Number.isFinite(left) || !useGraphStore.getState().consumeExplicitAutoLayoutFit(fit)) return;
      consumed = true;
      // Set the exact measured viewport synchronously without a queued
      // fitView or animation that could later act on a different task visit.
      const viewport = getViewportForBounds({ x: left, y: top, width: right-left, height: bottom-top },
        state.width, state.height, state.minZoom, state.maxZoom, 0.2);
      beforeFit();
      void setViewport(viewport, { duration: 0 });
    };
    const unsubscribe = flow.subscribe(apply);
    apply();
    return unsubscribe;
  }, [fit, flow, setViewport, beforeFit]);
}
