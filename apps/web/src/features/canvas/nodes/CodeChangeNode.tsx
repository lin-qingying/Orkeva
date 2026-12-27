import { Handle, Position } from '@xyflow/react';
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
 * Code / Test / Docs Change Node (`code` | `test` | `docs`):
 * Wider flagship card showing real created/modified file rows with per-file +N -M counts.
 */
export function CodeChangeNode({ node, highlightState, isShaking }: Props) {
  const meta = NODE_TYPE_META[node.type];
  const files = node.artifact?.files ?? [];

  return (
    <div
      className={`orkeva-node-grow group relative w-[316px] rounded-xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div className={`absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full ${meta.accentBar}`} />
      <Handle type="target" position={Position.Left} className="!-left-[4px]" />
      <Handle type="source" position={Position.Right} className="!-right-[4px]" />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{ color: meta.accentHex }}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <NodeRoleIcon type={node.type} className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-ui-12-5px font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="flex items-center gap-1.5 font-mono text-ui-10px text-[var(--text-muted)]">
              <span>{meta.label}</span>
              {node.meta?.branchLabel && <span>· {node.meta.branchLabel}</span>}
            </div>
          </div>
        </div>
        <NodeStatusIndicator node={node} />
      </div>

      {/* Body: Live File Change List */}
      <div className="space-y-2 px-3.5 pb-2.5">
        {node.status === 'running' ? (
          <p className="line-clamp-2 min-h-[30px] text-ui-11-5px leading-relaxed text-[var(--text-primary)]">
            {node.streamPreview || '…'}
            <span className="ml-0.5 inline-block h-3 w-1 animate-pulse bg-[var(--accent)] align-middle" />
          </p>
        ) : files.length > 0 ? (
          <div className="space-y-1">
            {files.slice(0, 3).map((f) => {
              const roleBadge =
                f.role === 'created'
                  ? 'A'
                  : f.role === 'deleted'
                    ? 'D'
                    : f.role === 'read'
                      ? 'R'
                      : 'M';
              const roleColor =
                f.role === 'created'
                  ? 'text-emerald-500 bg-emerald-500/12'
                  : f.role === 'deleted'
                    ? 'text-rose-500 bg-rose-500/12'
                    : f.role === 'read'
                      ? 'text-sky-500 bg-sky-500/12'
                      : 'text-amber-500 bg-amber-500/12';
              return (
                <div
                  key={f.path}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-ui-10-5px"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={`rounded px-1 text-ui-9-5px font-semibold ${roleColor}`}>
                      {roleBadge}
                    </span>
                    <span className="truncate text-[var(--text-primary)]">{f.path}</span>
                  </div>
                  {(f.additions != null || f.deletions != null) && (
                    <span className="tabular-nums shrink-0 text-ui-10px">
                      {f.additions ? <span className="text-emerald-500">+{f.additions}</span> : null}
                      {f.deletions ? <span className="ml-1 text-rose-500">-{f.deletions}</span> : null}
                    </span>
                  )}
                </div>
              );
            })}
            {files.length > 3 && (
              <div className="px-1 font-mono text-ui-10px text-[var(--text-muted)]">
                +{files.length - 3} more files
              </div>
            )}
          </div>
        ) : (
          <p className="line-clamp-2 text-ui-11-5px leading-relaxed text-[var(--text-secondary)]">
            {node.artifact?.summary || node.prompt}
          </p>
        )}

        <InlineGuardStrip node={node} />
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <div className="tabular-nums flex items-center gap-2 font-mono text-ui-10px">
          {node.tokensUsed > 0 && (
            <span className="text-[var(--text-muted)]">{formatTokens(node.tokensUsed)}</span>
          )}
          {(node.artifact?.filesChanged ?? 0) > 0 && node.artifact && (
            <span className="inline-flex items-center gap-1">
              <span className="text-emerald-500">+{node.artifact.insertions}</span>
              <span className="text-rose-500">-{node.artifact.deletions}</span>
            </span>
          )}
        </div>
        <NodeHoverActions node={node} />
      </div>

      <ActiveToolBubble node={node} />
    </div>
  );
}
