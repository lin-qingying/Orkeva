import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  AlertTriangle,
  Check,
  Code2,
  Compass,
  FileEdit,
  FileText,
  FolderSearch,
  GitBranch,
  GitMerge,
  Loader2,
  Map as MapIcon,
  Play,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Target,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { GraphNode, NodeType } from '@orkeva/shared';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { formatDuration, formatTokens, NODE_TYPE_META } from './theme';

export interface SemanticFlowNodeData extends Record<string, unknown> {
  node: GraphNode;
  highlightState: 'normal' | 'selected' | 'direct-upstream' | 'ancestor' | 'dimmed';
  isShaking: boolean;
}

export type SemanticFlowNode = Node<SemanticFlowNodeData, 'orkeva'>;

function NodeRoleIcon({ type, className }: { type: NodeType; className?: string }) {
  switch (type) {
    case 'goal':
      return <Target className={className} strokeWidth={1.75} />;
    case 'explore':
      return <Compass className={className} strokeWidth={1.75} />;
    case 'plan':
      return <MapIcon className={className} strokeWidth={1.75} />;
    case 'code':
      return <Code2 className={className} strokeWidth={1.75} />;
    case 'verify':
      return <ShieldCheck className={className} strokeWidth={1.75} />;
    case 'fix':
      return <Wrench className={className} strokeWidth={1.75} />;
    case 'merge':
      return <GitMerge className={className} strokeWidth={1.75} />;
  }
}

export function ToolVectorIcon({ tool, className = 'h-3 w-3' }: { tool: string; className?: string }) {
  switch (tool) {
    case 'search_code':
      return <Search className={className} strokeWidth={1.75} />;
    case 'read_file':
      return <FileText className={className} strokeWidth={1.75} />;
    case 'edit_file':
      return <FileEdit className={className} strokeWidth={1.75} />;
    case 'list_files':
      return <FolderSearch className={className} strokeWidth={1.75} />;
    case 'run_shell':
      return <Terminal className={className} strokeWidth={1.75} />;
    default:
      return <Wrench className={className} strokeWidth={1.75} />;
  }
}

export const SemanticNodeCard = memo(function SemanticNodeCard({
  data,
}: NodeProps<SemanticFlowNode>) {
  const { t } = useI18n();
  const { node, highlightState, isShaking } = data;
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const notify = useNotificationStore((s) => s.notify);

  const meta = NODE_TYPE_META[node.type];
  const isGoal = node.type === 'goal';
  const isRunning = node.status === 'running';
  const isFailed = node.status === 'failed';
  const isStale = node.status === 'stale';
  const isWaitingGuard = node.status === 'waiting_guard';

  const handleRerun = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId) return;
    void apiClient.rerunNode(activeTaskId, node.id);
    notify(`${t('canvas.rerun')} · ${node.title}`);
  };

  const handleFork = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId) return;
    void apiClient.forkNode(activeTaskId, node.id);
    notify(`${t('canvas.fork')} · ${node.title}`);
  };

  const handleAppend = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId) return;
    selectNode(node.id);
    void apiClient.appendNode(activeTaskId, node.id, {
      title: node.title,
      prompt: node.prompt,
      type: node.type === 'verify' ? 'fix' : 'code',
      payloadMode: node.type === 'code' ? 'diff' : 'summary',
    });
  };

  const handleGuard = (approved: boolean) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId) return;
    void apiClient.resolveGuard(activeTaskId, node.id, approved);
  };

  let borderClass = 'border-[var(--border-default)] hover:border-[var(--border-strong)]';
  if (isFailed) borderClass = 'border-rose-500/70';
  else if (isStale) borderClass = 'border-amber-500/60';
  else if (isWaitingGuard) borderClass = 'border-amber-500/75';
  else if (highlightState === 'selected') borderClass = 'border-[var(--accent)] ring-1 ring-[var(--accent)]/40';
  else if (highlightState === 'direct-upstream') borderClass = 'border-sky-500/70 ring-1 ring-sky-500/25';

  const opacityClass = highlightState === 'dimmed' ? 'opacity-35 saturate-50' : 'opacity-100';
  const activeTool = node.activeTools[node.activeTools.length - 1];

  if (isGoal) {
    return (
      <div
        className={`orkeva-node-grow group relative w-[244px] rounded-2xl border bg-[var(--bg-panel)] px-4 py-3.5 shadow-sm transition-all duration-180 ${borderClass} ${opacityClass}`}
      >
        <div className="mb-1.5 flex items-center gap-2">
          <Target className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
          <span className="font-mono text-[10px] font-medium tracking-wider text-[var(--text-muted)] uppercase">
            Goal
          </span>
        </div>
        <p className="line-clamp-3 text-[12.5px] leading-relaxed font-medium text-[var(--text-primary)]">
          {node.prompt}
        </p>
        <Handle type="source" position={Position.Right} className="!-right-[4px]" />
      </div>
    );
  }

  const testResult = node.artifact?.testResult;
  const hasDiff = (node.artifact?.filesChanged ?? 0) > 0;
  const keyFileCount = node.artifact?.files.length ?? node.meta?.keyFileCount ?? 0;

  return (
    <div
      className={`orkeva-node-grow group relative w-[268px] rounded-xl border bg-[var(--bg-panel)] shadow-sm transition-all duration-180 ${borderClass} ${opacityClass} ${
        isRunning ? 'orkeva-breathe' : ''
      } ${isShaking ? 'orkeva-shake' : ''}`}
    >
      <div
        className={`absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full ${
          isFailed ? 'bg-rose-500' : isStale ? 'bg-amber-500' : meta.accentBar
        }`}
      />

      <Handle type="target" position={Position.Left} className="!-left-[4px]" />
      <Handle type="source" position={Position.Right} className="!-right-[4px]" />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
            <NodeRoleIcon type={node.type} className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
              <span>{meta.label}</span>
              {isStale && <span className="text-amber-500">· {t('node.status.stale')}</span>}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {node.durationMs != null && !isRunning && (
            <span className="tabular-nums font-mono text-[10px] text-[var(--text-muted)]">
              {formatDuration(node.durationMs)}
            </span>
          )}
          {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />}
          {node.status === 'completed' && (
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
              <Check className="h-2.5 w-2.5 stroke-[2.5]" />
            </span>
          )}
          {isFailed && (
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
              <X className="h-2.5 w-2.5 stroke-[2.5]" />
            </span>
          )}
          {node.status === 'pending' && <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />}
          {isStale && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
          {isWaitingGuard && <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />}
        </div>
      </div>

      {/* Body */}
      <div className="px-3.5 pb-2.5">
        {node.status === 'pending' && (
          <p className="line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            {node.prompt}
          </p>
        )}

        {isRunning && (
          <p className="line-clamp-2 min-h-[32px] text-[11.5px] leading-relaxed text-[var(--text-primary)]">
            {node.streamPreview || '…'}
            <span className="ml-0.5 inline-block h-3 w-1 animate-pulse bg-[var(--accent)] align-middle" />
          </p>
        )}

        {(node.status === 'completed' || isFailed || isStale || isWaitingGuard) && (
          <div className="space-y-2">
            <p
              className={`line-clamp-2 text-[11.5px] leading-relaxed ${
                isFailed ? 'text-rose-500 dark:text-rose-300' : 'text-[var(--text-secondary)]'
              }`}
            >
              {node.artifact?.summary || node.prompt}
            </p>

            {node.completedTools.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {node.completedTools.slice(-3).map((tool) => (
                  <span
                    key={tool.callId}
                    className={`inline-flex max-w-[110px] items-center gap-1 truncate rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      tool.ok
                        ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                        : 'border-rose-500/35 bg-rose-500/10 text-rose-500 dark:text-rose-300'
                    }`}
                  >
                    <ToolVectorIcon tool={tool.tool} className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{tool.tool}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {isWaitingGuard && node.guardRequest && (
          <div
            className="mt-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 text-[10.5px] font-medium text-amber-500">
              {t('canvas.guardTitle')}
            </div>
            <div className="mb-2 truncate font-mono text-[10px] text-[var(--text-primary)]">
              {node.guardRequest.action}
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={handleGuard(true)}
                className="flex-1 cursor-pointer rounded bg-emerald-500/20 px-2 py-1 text-[10.5px] font-medium text-emerald-500 dark:text-emerald-300 hover:bg-emerald-500/30"
              >
                {t('canvas.guardAllow')}
              </button>
              <button
                type="button"
                onClick={handleGuard(false)}
                className="flex-1 cursor-pointer rounded bg-rose-500/20 px-2 py-1 text-[10.5px] font-medium text-rose-500 dark:text-rose-300 hover:bg-rose-500/30"
              >
                {t('canvas.guardDeny')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 rounded-b-xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <div className="tabular-nums flex min-w-0 items-center gap-2 font-mono text-[10.5px]">
          {node.tokensUsed > 0 && (
            <span className="text-[var(--text-muted)]">{formatTokens(node.tokensUsed)}</span>
          )}
          {hasDiff && node.artifact && (
            <span className="inline-flex items-center gap-1 text-[10px]">
              <span className="text-emerald-500">+{node.artifact.insertions}</span>
              <span className="text-rose-500">-{node.artifact.deletions}</span>
              <span className="text-[var(--text-muted)]">· {node.artifact.filesChanged}f</span>
            </span>
          )}
          {testResult && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] ${
                testResult.exitCode === 0
                  ? 'bg-emerald-500/12 text-emerald-500 dark:text-emerald-300'
                  : 'bg-rose-500/12 text-rose-500 dark:text-rose-300'
              }`}
            >
              {testResult.exitCode === 0
                ? `${testResult.passed}/${testResult.passed + testResult.failed}`
                : `exit ${testResult.exitCode}`}
            </span>
          )}
          {!hasDiff && !testResult && node.type === 'explore' && keyFileCount > 0 && (
            <span className="text-[10px] text-[var(--text-muted)]">{keyFileCount} files</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-140 group-hover:opacity-100">
          <button
            type="button"
            onClick={handleRerun}
            aria-label={t('canvas.rerun')}
            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Play className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleFork}
            aria-label={t('canvas.fork')}
            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <GitBranch className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleAppend}
            aria-label={t('canvas.append')}
            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>
      </div>

      {isRunning && activeTool && (
        <div
          key={activeTool.callId}
          className="orkeva-bubble-pop pointer-events-none absolute -right-2 -bottom-3.5 z-20 flex max-w-[230px] items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[10.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
        >
          <ToolVectorIcon tool={activeTool.tool} className="h-3 w-3 shrink-0 text-[var(--accent)]" />
          <span className="truncate font-mono">{activeTool.argsSummary}</span>
        </div>
      )}
    </div>
  );
});
