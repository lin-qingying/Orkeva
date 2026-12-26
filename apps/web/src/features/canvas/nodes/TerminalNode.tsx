import { Handle, Position } from '@xyflow/react';
import { Terminal } from 'lucide-react';
import type { GraphNode } from '@orkeva/shared';
import { NODE_TYPE_META } from '../theme';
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
 * Terminal Runner Node (`verify` | `shell`):
 * Distinct monospace command bar + pass/fail progress bar + inline failure headline.
 */
export function TerminalNode({ node, highlightState, isShaking }: Props) {
  const meta = NODE_TYPE_META[node.type];
  const tr = node.artifact?.testResult;
  const totalTests = tr ? tr.passed + tr.failed : 0;
  const passPct = totalTests > 0 ? Math.round((tr!.passed / totalTests) * 100) : 0;

  return (
    <div
      className={`orkeva-node-grow group relative w-[296px] rounded-xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div
        className={`absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full ${
          node.status === 'failed' ? 'bg-rose-500' : meta.accentBar
        }`}
      />
      <Handle type="target" position={Position.Left} className="!-left-[4px]" />
      <Handle type="source" position={Position.Right} className="!-right-[4px]" />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
              node.status === 'failed' ? 'text-rose-500' : 'text-emerald-500'
            }`}
          >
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

      {/* Body: Terminal Command & Pass/Fail Progress (live stream takes precedence during reruns) */}
      <div className="space-y-2 px-3.5 pb-2.5">
        {node.status === 'running' ? (
          <p className="line-clamp-2 min-h-[30px] font-mono text-ui-11px text-[var(--text-primary)]">
            {node.streamPreview || '$ running…'}
          </p>
        ) : tr ? (
          <>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-ui-10-5px">
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)]">
                <Terminal className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="truncate">{tr.command}</span>
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.2 text-ui-9-5px font-semibold ${
                  tr.exitCode === 0
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                }`}
              >
                exit {tr.exitCode}
              </span>
            </div>

            {totalTests > 0 && (
              <div className="space-y-1">
                <div className="tabular-nums flex justify-between font-mono text-ui-10px">
                  <span className={tr.failed > 0 ? 'text-rose-500' : 'text-emerald-500'}>
                    {tr.passed}/{totalTests} passed
                  </span>
                  {tr.failed > 0 && <span className="text-rose-500">{tr.failed} failed</span>}
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-rose-500/20">
                  <div
                    className={`h-full rounded-full ${tr.failed > 0 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                    style={{ width: `${passPct}%` }}
                  />
                </div>
              </div>
            )}

            {tr.failed > 0 && tr.errorSummary && (
              <div className="line-clamp-2 rounded-md border border-rose-500/25 bg-rose-500/[0.07] px-2 py-1 font-mono text-ui-10px leading-snug text-rose-600 dark:text-rose-300">
                {tr.errorSummary}
              </div>
            )}
          </>
        ) : (
          <p className="line-clamp-2 text-ui-11-5px text-[var(--text-secondary)]">{node.prompt}</p>
        )}

        <InlineGuardStrip node={node} />
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <span className="font-mono text-ui-10px text-[var(--text-muted)]">
          {tr?.durationMs ? `${tr.durationMs}ms` : node.status}
        </span>
        <NodeHoverActions node={node} />
      </div>

      <ActiveToolBubble node={node} />
    </div>
  );
}
