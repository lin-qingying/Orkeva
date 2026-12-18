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
import { Tooltip } from '../components/ui/Tooltip';
import { formatCostUsd, formatTokens } from '../features/canvas/theme';
import { editorCurrent, useEditorOrigin, type EditorOrigin } from '../features/canvas/editorOrigin';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { formatCombo, getEffectiveCombo } from '../subsystems/keybindings/registry';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';

async function sendReviewedGraph(
  taskId: string, graph: Graph | null, origin: EditorOrigin,
  start: (taskId: string, reviewedRevision: string) => Promise<{ ok: boolean }>,
) {
  if (!editorCurrent(origin) || !graph || graph.taskId !== taskId) throw new Error('画布已切换，请重新确认。');
  // Hash exactly the graph on screen at the moment of this explicit user action.
  const reviewed = graphPlanInput(graph);
  const bytes = new TextEncoder().encode(reviewed);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const revision = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('');
  const current = useGraphStore.getState();
  if (!editorCurrent(origin) || (current.canvasSync !== null &&
      (!current.durableCanvasGraph || graphPlanInput(current.durableCanvasGraph) !== reviewed))) {
    throw new Error('画布已更新，请重新确认。');
  }
  return start(taskId, revision);
}

export function TitleBar() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const route = useLayoutStore((s) => s.route);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const toggleAssistant = useLayoutStore((s) => s.toggleAssistant);
  const setChangesDrawerOpen = useLayoutStore((s) => s.setChangesDrawerOpen);

  const projects = useProjectStore((s) => s.projects);
  const updateTask = useTaskStore((s) => s.updateTask);

  const activeTask = useGraphStore((s) => s.activeTask);
  const activeProject = useGraphStore((s) => s.activeProject);
  const origin = useEditorOrigin();
  const graph = useGraphStore((s) => s.graph);
  const plan = useGraphStore(s => s.canvasSync === null ? s.graph : s.durableCanvasGraph);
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
      if (n.artifact) {
        insertions += n.artifact.insertions;
        deletions += n.artifact.deletions;
        files += n.artifact.filesChanged;
      }
    }
    for (const n of plan?.nodes ?? []) {
      if (isWorkflowProcess(n) && (n.status === 'pending' || n.status === 'stale')) runnableNodes++;
    }
    return { insertions, deletions, files, totalTokens, totalCostUsd, runnableNodes };
  }, [graph, plan]);

  const currentProject =
    route.kind === 'project'
      ? projects.find((p) => p.id === route.projectId)
      : activeProject ??
        projects.find((p) => p.id === (route.kind === 'new_task' ? route.projectId : null));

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

  const assistantShortcut = formatCombo(getEffectiveCombo('toggleAssistant', keybindings));
  const isRunning = graph?.status === 'running';
  const isPaused = graph?.status === 'paused';
  const isBlocked = route.kind === 'task' && graph?.taskId === route.taskId && graph.status === 'blocked';
  const isPlanning = graph?.status === 'planning';
  const costLabel = formatCostUsd(taskTelemetry.totalCostUsd);

  const hasGraphNodes = Boolean(graph && graph.nodes.length > 0);
  const inCanvasView = Boolean(
    hasGraphNodes || (activeTask && forceCanvasTaskId === activeTask.id),
  );

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 select-none">
      {/* Left: Sidebar Toggle + Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        {!sidebarOpen && (
          <Tooltip content={t('sidebar.expand')}>
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={t('sidebar.expand')}
              className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </Tooltip>
        )}

        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          {currentProject && (
            <button
              type="button"
              onClick={() => setRoute({ kind: 'project', projectId: currentProject.id })}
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

          {route.kind === 'new_task' && (
            <>
              {currentProject && <span className="text-[var(--text-muted)]">/</span>}
              <span className="px-1 font-medium text-[var(--text-primary)]">
                {t('titlebar.newTask')}
              </span>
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
          <button
            type="button"
            onClick={() => setChangesDrawerOpen(true)}
            className="tabular-nums flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11px] transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
          >
            <FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            {taskTelemetry.files > 0 ? (
              <>
                <span className="text-emerald-500 dark:text-emerald-400">+{taskTelemetry.insertions}</span>
                <span className="text-rose-500 dark:text-rose-400">-{taskTelemetry.deletions}</span>
                <span className="text-[var(--text-muted)]">· {taskTelemetry.files}f</span>
              </>
            ) : (
              <span className="font-sans text-[var(--text-secondary)]">
                {isZh ? '变更与快照' : 'Changes'}
              </span>
            )}
          </button>
        )}

        {route.kind === 'task' &&
          activeTask &&
          !isRunning &&
          !isPaused &&
          !isPlanning &&
          graph && taskTelemetry.runnableNodes > 0 && (
            <button
              type="button"
              onClick={() =>
                void sendReviewedGraph(activeTask.id, plan, origin, apiClient.runGraph)
                  .catch((err) =>
                    notify(err instanceof Error ? err.message : 'Run failed', { kind: 'error' }),
                  )
              }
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
                  if (!editorCurrent(origin)) return;
                  const op = isRunning
                    ? apiClient.pauseGraph(activeTask.id)
                    : sendReviewedGraph(activeTask.id, plan, origin, apiClient.resumeGraph);
                  void op.catch((err) =>
                    notify(err instanceof Error ? err.message : 'Action failed', { kind: 'error' }),
                  );
                }}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-elevated)]"
              >
                {isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{isRunning ? t('titlebar.pause') : t('titlebar.resume')}</span>
              </button>
            )}
            <Tooltip content={t('titlebar.stop')}>
              <button
                type="button"
                onClick={() =>
                  editorCurrent(origin) && void apiClient
                    .stopGraph(activeTask.id)
                    .catch((err) =>
                      notify(err instanceof Error ? err.message : 'Stop failed', { kind: 'error' }),
                    )
                }
                aria-label={t('titlebar.stop')}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/8 text-rose-500 transition hover:bg-rose-500/15"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            </Tooltip>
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
          <Tooltip content={`${t('titlebar.assistant')} (${assistantShortcut})`}>
            <button
              type="button"
              onClick={toggleAssistant}
              aria-label={t('titlebar.assistant')}
              className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                assistantOpen
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <PanelRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
