import { Handle, Position } from '@xyflow/react';
import { FileText } from 'lucide-react';
import type { GraphNode } from '@orkeva/shared';
import { formatTokens, NODE_TYPE_META } from '../theme';
import {
  ActiveToolBubble,
  getNodeFrameClasses,
  InlineGuardStrip,
  NodeHoverActions,
  NodeRoleIcon,
  NodeStatusIndicator,
  type NodeHighlightState,
} from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

/**
 * Discovery / Blueprint / Decision Node (`explore` | `plan` | `decision`):
 * Highlights discovered key files & structured architecture findings.
 */
export function DiscoveryNode({ node, highlightState, isShaking }: Props) {
  const meta = NODE_TYPE_META[node.type];
  const files = node.artifact?.files ?? [];
  const decisions = node.artifact?.decisions ?? [];

  return (
    <div
      className={`orkeva-node-grow group relative w-[280px] rounded-xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div className={`absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full ${meta.accentBar}`} />
      <Handle type="target" position={Position.Left} className="!-left-[4px]" />
      <Handle type="source" position={Position.Right} className="!-right-[4px]" />

      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sky-500">
            <NodeRoleIcon type={node.type} className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-ui-12-5px font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="font-mono text-ui-10px text-[var(--text-muted)]">{meta.label}</div>
          </div>
        </div>
        <NodeStatusIndicator node={node} />
      </div>

      <div className="space-y-2 px-3.5 pb-2.5">
        {node.status === 'running' ? (
          <p className="line-clamp-2 min-h-[30px] text-ui-11-5px leading-relaxed text-[var(--text-primary)]">
            {node.streamPreview || '…'}
            <span className="ml-0.5 inline-block h-3 w-1 animate-pulse bg-[var(--accent)] align-middle" />
          </p>
        ) : (
          <p className="line-clamp-2 text-ui-11-5px leading-relaxed text-[var(--text-secondary)]">
            {node.artifact?.summary || node.prompt}
          </p>
        )}

        {/* Key Discovered Files Chips */}
        {files.length > 0 && (
          <div className="space-y-1">
            {files.slice(0, 3).map((f) => (
              <div
                key={f.path}
                className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-ui-10-5px"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)]">
                  <FileText className="h-3 w-3 shrink-0 text-sky-500/80" />
                  <span className="truncate">{f.path}</span>
                </span>
                {f.lineRange && (
                  <span className="shrink-0 text-ui-9-5px text-[var(--text-muted)]">
                    L{f.lineRange}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Plan / Decision Key Bullets when no files */}
        {files.length === 0 && decisions.length > 0 && (
          <div className="space-y-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-ui-10-5px text-[var(--text-secondary)]">
            {decisions.slice(0, 2).map((d, i) => (
              <div key={i} className="truncate">
                · {d}
              </div>
            ))}
          </div>
        )}

        <InlineGuardStrip node={node} />
      </div>

      <div className="flex items-center justify-between rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <div className="tabular-nums flex items-center gap-2 font-mono text-ui-10px text-[var(--text-muted)]">
          {node.tokensUsed > 0 && <span>{formatTokens(node.tokensUsed)}</span>}
          {files.length > 0 && <span>· {files.length} files</span>}
        </div>
        <NodeHoverActions node={node} />
      </div>

      <ActiveToolBubble node={node} />
    </div>
  );
}
