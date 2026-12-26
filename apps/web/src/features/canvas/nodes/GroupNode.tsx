import { NodeResizer } from '@xyflow/react';
import type { GraphNode } from '@orkeva/shared';
import { Box } from 'lucide-react';
import { useI18n } from '../../../subsystems/i18n';
import { useGraphStore } from '../../../stores/graphStore';
import { OmniHandles, type NodeHighlightState } from './NodePrimitives';
import { saveGroupSize, supersedeGroupSizeNotice } from './save-group-size';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
}

function resizeDimensions({ width, height }: { width: number; height: number }) {
  return { width: Math.max(240, Math.round(width)), height: Math.max(160, Math.round(height)) };
}

/**
 * Spatial Group Frame: lets users & Assistant organize related assets/nodes
 * into resizable spatial zones on the living canvas.
 */
export function GroupNode({ node, highlightState }: Props) {
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const { t } = useI18n();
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
        onResize={(_, params) => {
          const size = resizeDimensions(params);
          if (activeTaskId && (size.width !== w || size.height !== h)) supersedeGroupSizeNotice(activeTaskId, node);
        }}
        onResizeEnd={(_, params) => {
          if (!activeTaskId) return;
          void saveGroupSize(activeTaskId, node.id, resizeDimensions(params), t('canvas.groupSizeUnconfirmed'));
        }}
      />
      <OmniHandles />
      <div className="flex items-center gap-1.5 px-3.5 py-2 text-ui-11-5px font-medium text-[var(--text-secondary)]">
        <Box className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span className="truncate">{node.title}</span>
      </div>
    </div>
  );
}
