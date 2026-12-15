import { NodeResizer } from '@xyflow/react';
import type { GraphNode } from '@orkeva/shared';
import { Box } from 'lucide-react';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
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
        onResizeEnd={(_, params) => {
          if (!activeTaskId) return;
          void apiClient
            .updateNode(activeTaskId, node.id, {
              groupSize: {
                width: Math.max(240, Math.round(params.width)),
                height: Math.max(160, Math.round(params.height)),
              },
            })
            .catch(() => {});
        }}
      />
      <OmniHandles />
      <div className="flex items-center gap-1.5 px-3.5 py-2 text-[11.5px] font-medium text-[var(--text-secondary)]">
        <Box className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span className="truncate">{node.title}</span>
      </div>
    </div>
  );
}
