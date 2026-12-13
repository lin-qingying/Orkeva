import type { GraphNode } from '@orkeva/shared';
import { Box } from 'lucide-react';
import { OmniHandles, type NodeHighlightState } from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
}

/**
 * Spatial Group Frame: lets users & Assistant organize related assets/nodes
 * into clean spatial zones on the living canvas.
 */
export function GroupNode({ node, highlightState }: Props) {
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
      <OmniHandles />
      <div className="flex items-center gap-1.5 px-3.5 py-2 text-[11.5px] font-medium text-[var(--text-secondary)]">
        <Box className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span className="truncate">{node.title}</span>
      </div>
    </div>
  );
}
