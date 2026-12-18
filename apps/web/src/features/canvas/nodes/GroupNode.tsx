import { useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { NodeResizer, type OnResize, type OnResizeStart, type OnResizeEnd, type ShouldResize } from '@xyflow/react';
import type { GraphNode } from '@orkeva/shared';
import { Box } from 'lucide-react';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { CanvasGestureContext } from '../canvasGestureContext';
import { OmniHandles, type NodeHighlightState } from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
}

/**
 * Spatial Group Frame: lets users & Assistant organize related assets/nodes
 * into resizable spatial zones on the living canvas.
 */
export function GroupNode({ node, highlightState }: Props) {
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const gestures = useContext(CanvasGestureContext);
  const token = useRef<object | null>(null);
  const nodeId = node.id;
  useLayoutEffect(() => () => {
    gestures?.cancel(token.current);
    token.current = null;
  }, [gestures, nodeId]);
  // XYFlow reinitializes the underlying resizer when any callback changes.
  // Keep these callbacks stable across geometry previews and normal reads.
  const start = useCallback<OnResizeStart>((_, frame) => {
    if (gestures) token.current = gestures.beginResize(nodeId, frame);
  }, [gestures, nodeId]);
  const accepts = useCallback<ShouldResize>(() =>
    !gestures || gestures.acceptsResize(token.current), [gestures]);
  const resize = useCallback<OnResize>((_, frame) => {
    gestures?.resize(token.current, nodeId, frame);
  }, [gestures, nodeId]);
  const finish = useCallback<OnResizeEnd>((event, frame) => {
    if (gestures) {
      const current = token.current;
      token.current = null;
      const name = event.sourceEvent?.type;
      if (name === 'touchcancel' || name === 'pointercancel') { gestures.cancel(current); return; }
      gestures.resize(current, nodeId, frame);
      gestures.end(current);
      return;
    }
    if (!activeTaskId) return;
    void apiClient.updateNode(activeTaskId, nodeId, {
      groupSize: {
        width: Math.max(240, Math.round(frame.width)),
        height: Math.max(160, Math.round(frame.height)),
      },
    }).catch(() => {});
  }, [activeTaskId, gestures, nodeId]);
  const w = node.groupSize?.width ?? 460;
  const h = node.groupSize?.height ?? 300;
  const selected = highlightState === 'selected';

  return (
    <div
      style={{ width: w, height: h }}
      className={`group relative rounded-2xl border border-dashed transition-colors ${
        selected
          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/30'
          : 'border-[var(--border-default)] bg-[var(--bg-surface)]/35 hover:border-[var(--border-strong)]'
      }`}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={240}
        minHeight={160}
        lineClassName="!border-[var(--accent)]/60"
        handleClassName="!h-2.5 !w-2.5 !rounded-sm !border !border-[var(--accent)] !bg-[var(--bg-panel)]"
        onResizeStart={gestures ? start : undefined}
        onResize={gestures ? resize : undefined}
        shouldResize={gestures ? accepts : undefined}
        onResizeEnd={finish}
      />
      <OmniHandles />
      <div className="flex items-center gap-1.5 px-3.5 py-2 text-[11.5px] font-medium text-[var(--text-secondary)]">
        <Box className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span className="truncate">{node.title}</span>
      </div>
    </div>
  );
}
