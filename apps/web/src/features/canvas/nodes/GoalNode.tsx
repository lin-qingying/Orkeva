import { Handle, Position } from '@xyflow/react';
import { Target } from 'lucide-react';
import type { GraphNode } from '@orkeva/shared';
import { getNodeFrameClasses, type NodeHighlightState } from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

/**
 * Goal Node: Compact, understated root intent capsule (no tool/token clutter).
 */
export function GoalNode({ node, highlightState, isShaking }: Props) {
  return (
    <div
      className={`orkeva-node-grow group relative w-[228px] rounded-2xl border bg-[var(--bg-panel)] px-3.5 py-3 shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
          <Target className="h-3 w-3" strokeWidth={2} />
        </span>
        <span className="font-mono text-ui-10px font-semibold tracking-wider text-[var(--text-muted)] uppercase">
          Goal
        </span>
      </div>

      <p className="line-clamp-3 text-ui-12-5px leading-relaxed font-medium text-[var(--text-primary)]">
        {node.prompt}
      </p>

      <Handle type="source" position={Position.Right} className="!-right-[4px]" />
    </div>
  );
}
