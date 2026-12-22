import { graphPlanInput, isWorkflowProcess, type Graph } from '@orkeva/shared';
import { useMemo, useState } from 'react';
import {
  FileDiff,
  MessageSquare,
  PanelLeftOpen,
  PanelRight,
  Pause,
  Play,
  Square,
  Workflow,
} from 'lucide-react';
import { ShortcutAffordance } from '../components/ui/ShortcutHint';
import { formatCostUsd, formatTokens } from '../features/canvas/theme';
import { captureReviewStartAttempt, reportReviewDocumentStartError } from '../features/inspector/review-document-start-notice';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { invokeShortcutCommand } from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';

async function sendReviewedGraph(
  taskId: string, graph: Graph | null,
  start: (taskId: string, reviewedRevision: string) => Promise<{ ok: boolean }>,
) {
  if (!graph || graph.taskId !== taskId) throw new Error('画布已切换，请重新确认。');
  // Hash exactly the graph on screen at the moment of this explicit user action.
  const bytes = new TextEncoder().encode(graphPlanInput(graph));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const revision = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('');
  return start(taskId, revision);
}

export function TitleBar() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const route = useLayoutStore((s) => s.route);
  const openProjectSettings = useLayoutStore((s) => s.openProjectSettings);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);

  const updateTask = useTaskStore((s) => s.updateTask);

  const activeTask = useGraphStore((s) => s.activeTask);
  const activeProject = useGraphStore((s) => s.activeProject);
  const graph = useGraphStore((s) => s.graph);
  const forceCanvasTaskId = useGraphStore((s) => s.forceCanvasTaskId);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const taskTelemetry = useMemo(() => {
    let insertions = 0;
    let deletions = 0;
    let files = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;
    let runnableNodes = 0;
    for (const n of graph?.nodes ?? []) {
      totalTokens += n.tokensUsed ?? 0;
      totalCostUsd += n.costUsd ?? 0;
      if (isWorkflowProcess(n) && (n.status === 'pending' || n.status === 'stale')) {
        runnableNodes++;
      }
      if (n.artifact) {
        insertions += n.artifact.insertions;
        deletions += n.artifact.deletions;
        files += n.artifact.filesChanged;
      }
    }
    return { insertions, deletions, files, totalTokens, totalCostUsd, runnableNodes };
  }, [graph]);

  const currentProject = activeProject;

  const commitTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || !activeTask || trimmed === activeTask.title) return;
    try {
      await updateTask(activeTask.id, { title: trimmed });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed', { kind: 'error' });
    }
  };

  const isRunning = graph?.status === 'running';
  const isPaused = graph?.status === 'paused';
  const isBlocked = route.kind === 'task' && graph?.taskId === route.taskId && graph.status === 'blocked';
  const isPlanning = graph?.status === 'planning';
  const costLabel = formatCostUsd(taskTelemetry.totalCostUsd);
  const changesLabel = isZh ? '变更与快照' : 'Changes';
  const changesSummary = taskTelemetry.files > 0
    ? `+${taskTelemetry.insertions} −${taskTelemetry.deletions} · ${taskTelemetry.files} ${isZh ? '个文件' : 'files'}`
    : undefined;

  const hasGraphNodes = Boolean(graph && graph.nodes.length > 0);
  const inCanvasView = Boolean(
    hasGraphNodes || (activeTask && forceCanvasTaskId === activeTask.id),
  );

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 select-none">
      {/* Left: Sidebar Toggle + Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        {!sidebarOpen && (
          <ShortcutAffordance commandId="toggleSidebar" label={t('sidebar.expand')}
            className="absolute left-0 top-full z-30 mt-1">
            {({ triggerProps, hint }) => (
              <button
                {...triggerProps}
                type="button"
                onClick={() => void invokeShortcutCommand('toggleSidebar')}
                aria-label={t('sidebar.expand')}
                className="relative cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <PanelLeftOpen className="h-4 w-4" />
                {hint}
              </button>
            )}
          </ShortcutAffordance>
        )}

        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          {currentProject && (
            <button
              type="button"
              onClick={() => openProjectSettings(currentProject.id)}
              className="max-w-[160px] shrink-0 cursor-pointer truncate rounded-md px-1.5 py-0.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {currentProject.name}
            </button>
          )}

          {route.kind === 'task' && activeTask && (
            <>
              {currentProject && <span className="text-[var(--text-muted)]">/</span>}
              {editingTitle ? (
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="w-56 rounded-md bg-[var(--bg-input)] px-2 py-0.5 text-[12.5px] font-medium text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
                />
              ) : (
                <button
                  type="button"
                  onDoubleClick={() => {
                    setTitleDraft(activeTask.title);
                    setEditingTitle(true);
                  }}
                  className="max-w-[280px] cursor-text truncate rounded-md px-1.5 py-0.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {activeTask.title}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Right: Telemetry + Changes + Pause/Resume/Stop + Far-Right Assistant Drawer Trigger */}
      <div className="flex shrink-0 items-center gap-2">
        {isBlocked && (
          <span role="status" className="whitespace-nowrap text-[11px] text-amber-600 dark:text-amber-400">
            {isZh ? '流程受阻' : 'Workflow blocked'}
          </span>
        )}
        {route.kind === 'task' && (taskTelemetry.totalTokens > 0 || costLabel) && (
          <div className="tabular-nums hidden items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10.5px] text-[var(--text-muted)] sm:flex">
            <span>{formatTokens(taskTelemetry.totalTokens)}</span>
            {costLabel && (
              <>
                <span>·</span>
                <span className="text-[var(--text-secondary)]">{costLabel}</span>
              </>
            )}
          </div>
        )}

        {route.kind === 'task' && (taskTelemetry.files > 0 || activeProject) && (
          <ShortcutAffordance commandId="showChanges" label={changesLabel} disabled={!graph}
            description={changesSummary} className="absolute right-0 top-full z-30 mt-1">
            {({ triggerProps, hint }) => (
              <button
                {...triggerProps}
                type="button"
                aria-label={changesLabel}
                onClick={() => void invokeShortcutCommand('showChanges')}
                className="tabular-nums relative flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11px] transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
              >
                <FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {taskTelemetry.files > 0 ? (
                  <>
                    <span className="text-emerald-500 dark:text-emerald-400">+{taskTelemetry.insertions}</span>
                    <span className="text-rose-500 dark:text-rose-400">-{taskTelemetry.deletions}</span>
                    <span className="text-[var(--text-muted)]">· {taskTelemetry.files}f</span>
                  </>
                ) : <span className="font-sans text-[var(--text-secondary)]">{changesLabel}</span>}
                {hint}
              </button>
            )}
          </ShortcutAffordance>
        )}

        {route.kind === 'task' &&
          activeTask &&
          !isRunning &&
          !isPaused &&
          !isPlanning &&
          taskTelemetry.runnableNodes > 0 && (
            <button
              type="button"
              onClick={() => {
                const scope = captureReviewStartAttempt(activeTask.id, graph);
                void sendReviewedGraph(activeTask.id, graph, apiClient.runGraph).catch((err) => {
                  if (!reportReviewDocumentStartError(err, scope, isZh)) {
                    notify(err instanceof Error ? err.message : 'Run failed', { kind: 'error' });
                  }
                });
              }}
              className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--btn-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--btn-primary-fg)] transition hover:bg-[var(--btn-primary-hover)]"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>{isBlocked ? (isZh ? '重试' : 'Retry') : t('titlebar.runRunnable', { count: taskTelemetry.runnableNodes })}</span>
            </button>
          )}

        {route.kind === 'task' && activeTask && (isRunning || isPaused || isPlanning) && (
          <div className="flex items-center gap-1">
            {(isRunning || isPaused) && (
              <button
                type="button"
                onClick={() => {
                  const scope = isRunning ? undefined : captureReviewStartAttempt(activeTask.id, graph);
                  const op = isRunning
                    ? apiClient.pauseGraph(activeTask.id)
                    : sendReviewedGraph(activeTask.id, graph, apiClient.resumeGraph);
                  void op.catch((err) => {
                    if (isRunning || !reportReviewDocumentStartError(err, scope, isZh)) {
                      notify(err instanceof Error ? err.message : 'Action failed', { kind: 'error' });
                    }
                  });
                }}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-elevated)]"
              >
                {isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{isRunning ? t('titlebar.pause') : t('titlebar.resume')}</span>
              </button>
            )}
            <ShortcutAffordance commandId="stopGraph" label={t('titlebar.stop')}
              className="absolute right-0 top-full z-30 mt-1">
              {({ triggerProps, hint }) => (
                <button
                  {...triggerProps}
                  type="button"
                  onClick={() =>
                    void apiClient
                      .stopGraph(activeTask.id)
                      .catch((err) =>
                        notify(err instanceof Error ? err.message : 'Stop failed', { kind: 'error' }),
                      )
                  }
                  aria-label={t('titlebar.stop')}
                  className="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/8 text-rose-500 transition hover:bg-rose-500/15"
                >
                  <Square className="h-3 w-3 fill-current" />
                  {hint}
                </button>
              )}
            </ShortcutAffordance>
          </div>
        )}

        {route.kind === 'task' && activeTask && !inCanvasView && (
          <button
            type="button"
            onClick={() => setForceCanvasTask(activeTask.id)}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{isZh ? '切换到画布' : 'Open canvas'}</span>
          </button>
        )}

        {route.kind === 'task' && activeTask && inCanvasView && !hasGraphNodes && (
          <button
            type="button"
            onClick={() => setForceCanvasTask(null)}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>{isZh ? '返回对话' : 'Back to chat'}</span>
          </button>
        )}

        {route.kind === 'task' && inCanvasView && (
          <ShortcutAffordance commandId="toggleAssistant" label={t('titlebar.assistant')}
            className="absolute right-0 top-full z-30 mt-1">
            {({ triggerProps, hint }) => (
              <button
                {...triggerProps}
                type="button"
                onClick={() => void invokeShortcutCommand('toggleAssistant')}
                aria-label={t('titlebar.assistant')}
                className={`relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                  assistantOpen
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <PanelRight className="h-4 w-4" strokeWidth={1.75} />
                {hint}
              </button>
            )}
          </ShortcutAffordance>
        )}
      </div>
    </header>
  );
}
