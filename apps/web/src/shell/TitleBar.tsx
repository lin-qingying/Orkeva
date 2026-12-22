import { useEditorComposition } from '../components/ui/editor-composition';
import { SidebarReveal } from './SidebarReveal';
import { graphPlanInput, isWorkflowProcess, type Graph } from '@orkeva/shared';
import { useMemo, useState } from 'react';
import {
  FileDiff,
  MessageSquare,
  PanelRight,
  Pause,
  Play,
  Square,
  Workflow,
} from 'lucide-react';
import { ActionButton, IconButton } from '../components/ui/ActionButton';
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
  const renameComposition = useEditorComposition();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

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
  const runLabel = isBlocked ? (isZh ? '重试' : 'Retry') : t('titlebar.runRunnable', { count: taskTelemetry.runnableNodes });
  const pauseLabel = isRunning ? t('titlebar.pause') : t('titlebar.resume');
  const canvasLabel = isZh ? '切换到画布' : 'Open canvas';
  const backToChatLabel = isZh ? '返回对话' : 'Back to chat';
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
        <SidebarReveal />

        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          {currentProject && (
            <ActionButton variant="ghost" size="xs" label={t('project.settings')}
              onClick={() => openProjectSettings(currentProject.id)} touchTarget="comfortable" className="max-w-[160px]">
              <span className="truncate">{currentProject.name}</span>
            </ActionButton>
          )}

          {route.kind === 'task' && activeTask && (
            <>
              {currentProject && <span className="text-[var(--text-muted)]">/</span>}
              {editingTitle ? (
                <input
                  type="text"
                  autoFocus
                  aria-label={t('common.rename') + ': ' + activeTask.title}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  {...renameComposition.bindings}
                  onBlur={event => {
                    const provisional = renameComposition.isActive(event.currentTarget);
                    renameComposition.bindings.onBlur(event);
                    if (!provisional) void commitTitle();
                  }}
                  onKeyDown={event => {
                    if (event.defaultPrevented || renameComposition.isProtected(event)) return;
                    const decision = renameComposition.plainEnterDecision(event);
                    if (decision !== 'pass') {
                      event.preventDefault();
                      if (decision === 'activate') event.currentTarget.blur();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setEditingTitle(false);
                    }
                  }}
                  className="w-56 rounded-md bg-[var(--bg-input)] px-2 py-0.5 text-[12.5px] font-medium text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
                />
              ) : (
                <ActionButton variant="ghost" size="xs"
                  label={`${t('common.rename')}: ${activeTask.title}`}
                  aria-label={`${t('common.rename')}: ${activeTask.title}`}
                  onClick={() => {
                    setTitleDraft(activeTask.title);
                    setEditingTitle(true);
                  }}
                  touchTarget="comfortable" className="max-w-[280px] min-w-0">
                  <span className="truncate font-medium text-[var(--text-primary)]">{activeTask.title}</span>
                </ActionButton>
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
          <ActionButton commandId="showChanges" label={changesLabel} variant="secondary" shortcutDisabled={!graph} touchTarget="comfortable"
            aria-label={changesLabel} description={changesSummary}
            onClick={() => void invokeShortcutCommand('showChanges')}
            hintPlacement="below-end" className="tabular-nums relative font-mono text-[11px]"
          >
            <FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            {taskTelemetry.files > 0 ? (
              <>
                <span className="text-emerald-500 dark:text-emerald-400">+{taskTelemetry.insertions}</span>
                <span className="text-rose-500 dark:text-rose-400">-{taskTelemetry.deletions}</span>
                <span className="text-[var(--text-muted)]">· {taskTelemetry.files}f</span>
              </>
            ) : <span className="font-sans text-[var(--text-secondary)]">{changesLabel}</span>}
          </ActionButton>
        )}

        {route.kind === 'task' &&
          activeTask &&
          !isRunning &&
          !isPaused &&
          !isPlanning &&
          taskTelemetry.runnableNodes > 0 && (
            <ActionButton label={runLabel} variant="primary" touchTarget="comfortable"
              onClick={() => {
                const scope = captureReviewStartAttempt(activeTask.id, graph);
                void sendReviewedGraph(activeTask.id, graph, apiClient.runGraph).catch((err) => {
                  if (!reportReviewDocumentStartError(err, scope, isZh)) {
                    notify(err instanceof Error ? err.message : 'Run failed', { kind: 'error' });
                  }
                });
              }}
            >
              <Play className="h-3 w-3 fill-current" aria-hidden />
              <span>{runLabel}</span>
            </ActionButton>
          )}

        {route.kind === 'task' && activeTask && (isRunning || isPaused || isPlanning) && (
          <div className="flex items-center gap-1">
            {(isRunning || isPaused) && (
              <ActionButton label={pauseLabel} variant="secondary" touchTarget="comfortable"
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
              >
                {isRunning ? <Pause className="h-3 w-3" aria-hidden /> : <Play className="h-3 w-3" aria-hidden />}
                <span>{pauseLabel}</span>
              </ActionButton>
            )}
            <IconButton commandId="stopGraph" label={t('titlebar.stop')} variant="danger" touchTarget="comfortable"
              icon={<Square className="h-3 w-3 fill-current" />}
              onClick={() =>
                void apiClient
                  .stopGraph(activeTask.id)
                  .catch((err) =>
                    notify(err instanceof Error ? err.message : 'Stop failed', { kind: 'error' }),
                  )
              }
              hintPlacement="below-end" />
          </div>
        )}

        {route.kind === 'task' && activeTask && !inCanvasView && (
          <ActionButton variant="secondary" label={canvasLabel} touchTarget="comfortable"
            onClick={() => setForceCanvasTask(activeTask.id)}>
            <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden />
            <span>{canvasLabel}</span>
          </ActionButton>
        )}

        {route.kind === 'task' && activeTask && inCanvasView && !hasGraphNodes && (
          <ActionButton variant="secondary" label={backToChatLabel} touchTarget="comfortable"
            onClick={() => setForceCanvasTask(null)}>
            <MessageSquare className="h-3.5 w-3.5" aria-hidden />
            <span>{backToChatLabel}</span>
          </ActionButton>
        )}

        {route.kind === 'task' && inCanvasView && (
          <IconButton commandId="toggleAssistant" label={t('titlebar.assistant')} variant="plain"
            icon={<PanelRight className="h-4 w-4" strokeWidth={1.75} />}
            onClick={() => void invokeShortcutCommand('toggleAssistant')}
            hintPlacement="below-end" touchTarget="comfortable" aria-pressed={assistantOpen} />
        )}
      </div>
    </header>
  );
}
