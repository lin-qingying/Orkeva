import { InlineRename, useInlineRename } from '../components/ui/InlineRename';
import { restoreVisibleFocus } from '../components/ui/focus-visibility';
import { isCurrentActiveProjectScope, useActiveProjectScope } from '../features/projects/active-project-scope';
import { SidebarReveal } from './SidebarReveal';
import { isWorkflowProcess } from '@orkeva/shared';
import { useLayoutEffect, useMemo, useRef } from 'react';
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
import { useChangesAvailability } from '../features/changes/changes-availability';
import { formatCostUsd, formatTokens } from '../features/canvas/theme';
import { useGraphExecutionControls } from '../features/canvas/graph-execution-actions';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useTaskStore } from '../stores/taskStore';
import { sameTaskRecord, taskContainsUpdate, taskRecordKey } from '../stores/task-update-acknowledgement';
import { useI18n } from '../subsystems/i18n';
import { invokeShortcutCommand } from '../subsystems/keybindings/runtime';
import './title-bar.css';

export function TitleBar() {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';

  const route = useLayoutStore((s) => s.route);
  const openProjectSettings = useLayoutStore((s) => s.openProjectSettings);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);

  const updateTask = useTaskStore((s) => s.updateTask);
  const tasks = useTaskStore(s => s.tasks);
  const archivedTasks = useTaskStore(s => s.archivedTasks);

  const activeTask = useGraphStore((s) => s.activeTask);
  const projectScope = useActiveProjectScope();
  const projectReadStatus = useGraphStore(state => state.activeProjectReadStatus);
  const projectVersion = useGraphStore(state => state.activeProjectVersion);
  const graph = useGraphStore((s) => s.graph);
  const execution = useGraphExecutionControls();
  const changes = useChangesAvailability();
  const forceCanvasTaskId = useGraphStore((s) => s.forceCanvasTaskId);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);

  const renameButton = useRef<HTMLButtonElement>(null);
  const rename = useInlineRename(() => renameButton.current);
  const taskForTitle = route.kind === 'task' && activeTask?.id === route.taskId ? activeTask : null;
  const renameSession = taskForTitle ? rename.get(taskRecordKey(taskForTitle)) : undefined;
  useLayoutEffect(() => {
    rename.retain(new Set([...tasks, ...archivedTasks].map(taskRecordKey)));
  }, [tasks, archivedTasks]);

  const beginTitleRename = () => {
    if (!taskForTitle) return;
    const owner = taskForTitle;
    const read = () => {
      const state = useTaskStore.getState();
      const current = state.tasks.find(item => item.id === owner.id) ??
        state.archivedTasks.find(item => item.id === owner.id);
      return current && sameTaskRecord(current, owner) ? current.title : undefined;
    };
    rename.begin(taskRecordKey(owner), renameButton.current, read, async title => {
      const receipt = await updateTask(owner.id, { title }, owner);
      // updateTask may return a newer authoritative record whose title differs
      // from a transport-successful but superseded rename. Only an exact
      // current-record acknowledgement may retire the user's draft.
      return sameTaskRecord(receipt, owner) && taskContainsUpdate(receipt, { title }) && read() === title;
    });
  };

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

  const currentProject = projectScope?.project;
  const projectProblem = projectReadStatus === 'missing' || projectReadStatus === 'error';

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
  const hasDiff = Boolean(changes.graph && taskTelemetry.files > 0);
  const changesSummary = hasDiff
    ? `+${taskTelemetry.insertions} −${taskTelemetry.deletions} · ${taskTelemetry.files} ${isZh ? '个文件' : 'files'}`
    : undefined;

  const hasGraphNodes = Boolean(graph && graph.nodes.length > 0);
  const inCanvasView = Boolean(
    hasGraphNodes || (activeTask && forceCanvasTaskId === activeTask.id),
  );

  // The shell keeps this owner mounted even when its header is absent.
  // Reopening a task restores that record's retained edit, not a new title.
  if (route.kind === 'new_task') return null;

  return (
    <header className="orkeva-titlebar shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] select-none">
      <div className="orkeva-titlebar-layout">
        {/* Sidebar toggle and independently bounded breadcrumbs */}
        <div className="orkeva-titlebar-identity">
          <SidebarReveal />

          <div className="orkeva-titlebar-breadcrumbs text-ui-12-5px">
            {currentProject && (
              <div className="orkeva-titlebar-project-slot">
                <ActionButton variant="ghost" size="xs" label={t('project.settings')}
                  onClick={() => { if (isCurrentActiveProjectScope(projectScope)) openProjectSettings(currentProject.id); }} touchTarget="comfortable">
                  <span className="truncate">{currentProject.name}</span>
                </ActionButton>
              </div>
            )}

            {taskForTitle && (
              <>
                {currentProject && <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">/</span>}
                <div className="orkeva-titlebar-task-slot" data-rename-open={renameSession ? '' : undefined}>
                  {renameSession && <InlineRename key={taskRecordKey(taskForTitle)} session={renameSession}
                    label={t('common.rename') + ': ' + taskForTitle.title} />}
                  <ActionButton key={'open:' + taskRecordKey(taskForTitle)} ref={renameButton} variant="ghost" size="xs"
                    hidden={!!renameSession} style={renameSession ? { display: 'none' } : undefined}
                    label={t('common.rename') + ': ' + taskForTitle.title}
                    aria-label={t('common.rename') + ': ' + taskForTitle.title}
                    onClick={beginTitleRename} touchTarget="comfortable">
                    <span className="truncate font-medium text-[var(--text-primary)]">{taskForTitle.title}</span>
                  </ActionButton>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Telemetry and actions can wrap without covering the identity row. */}
        <div className="orkeva-titlebar-actions">
          {isBlocked && (
            <span role="status" className="whitespace-nowrap text-ui-11px text-amber-600 dark:text-amber-400">
              {isZh ? '流程受阻' : 'Workflow blocked'}
            </span>
          )}
          {route.kind === 'task' && (taskTelemetry.totalTokens > 0 || costLabel) && (
            <div className="tabular-nums hidden items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-ui-10-5px text-[var(--text-muted)] sm:flex">
              <span>{formatTokens(taskTelemetry.totalTokens)}</span>
              {costLabel && (
                <>
                  <span>·</span>
                  <span className="text-[var(--text-secondary)]">{costLabel}</span>
                </>
              )}
            </div>
          )}

          {route.kind === 'task' && (
            <ActionButton commandId="showChanges" label={changesLabel} variant="secondary" disabled={!changes.enabled} touchTarget="comfortable"
              aria-label={changesLabel} description={changesSummary}
              onClick={() => void invokeShortcutCommand('showChanges')}
              hintPlacement="below-end" className="tabular-nums relative font-mono text-ui-11px"
              icon={<FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
            >
              {hasDiff ? (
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
                commandId="runGraph" disabled={!execution.visitKey || !!execution.pending} aria-busy={execution.pending === 'run' || undefined}
                onClick={() => void invokeShortcutCommand('runGraph', { args: { visitKey: execution.visitKey } })}
              >
                <Play className="h-3 w-3 fill-current" aria-hidden />
                <span>{runLabel}</span>
              </ActionButton>
            )}

          {route.kind === 'task' && activeTask && (isRunning || isPaused || isPlanning) && (
            <div className="flex items-center gap-1">
              {(isRunning || isPaused) && (
                <ActionButton label={pauseLabel} variant="secondary" touchTarget="comfortable"
                  commandId={isRunning ? 'pauseGraph' : 'resumeGraph'} disabled={!execution.visitKey || !!execution.pending}
                  aria-busy={execution.pending === (isRunning ? 'pause' : 'resume') || undefined}
                  onClick={() => void invokeShortcutCommand(isRunning ? 'pauseGraph' : 'resumeGraph', { args: { visitKey: execution.visitKey } })}
                >
                  {isRunning ? <Pause className="h-3 w-3" aria-hidden /> : <Play className="h-3 w-3" aria-hidden />}
                  <span>{pauseLabel}</span>
                </ActionButton>
              )}
              <IconButton commandId="stopGraph" label={t('titlebar.stop')} variant="danger" touchTarget="comfortable"
                icon={<Square className="h-3 w-3 fill-current" />}
                disabled={!execution.visitKey || !!execution.pending} aria-busy={execution.pending === 'stop' || undefined}
                onClick={() => void invokeShortcutCommand('stopGraph', { args: { visitKey: execution.visitKey } })}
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
            <IconButton data-assistant-titlebar-toggle="" commandId="toggleAssistant" label={t('titlebar.assistant')} variant="plain"
              icon={<PanelRight className="h-4 w-4" strokeWidth={1.75} />}
              onClick={() => void invokeShortcutCommand('toggleAssistant')}
              hintPlacement="below-end" touchTarget="comfortable" aria-pressed={assistantOpen} />
          )}
        </div>
      </div>
      {route.kind === 'task' && activeTask?.id === route.taskId && activeTask.projectId && !currentProject &&
        projectReadStatus !== 'idle' && (
        <div className="flex flex-wrap items-center gap-1 px-3 pb-1 text-xs text-[var(--text-secondary)]">
          <span role={projectProblem ? 'alert' : 'status'}>{projectReadStatus === 'missing'
            ? (isZh ? '当前任务的项目不存在。' : 'The task project is unavailable.')
            : projectReadStatus === 'error' ? (isZh ? '无法加载当前任务的项目。' : 'Could not load the task project.')
              : (isZh ? '正在加载当前任务的项目…' : 'Loading the task project…')}</span>
          {projectProblem && <ActionButton variant="ghost" size="xs" tooltip={false}
            label={isZh ? '重试加载当前项目' : 'Retry task project'} onClick={event => {
              const state = useGraphStore.getState(), liveRoute = useLayoutStore.getState().route;
              if (state.activeProjectVersion !== projectVersion || liveRoute.kind !== 'task' ||
                  liveRoute.taskId !== activeTask.id || !state.activeTask || !sameTaskRecord(state.activeTask, activeTask) ||
                  state.activeTask.projectId !== activeTask.projectId) return;
              // Retry disappears when its GET starts. Prefer the visible title
              // editor (if open) without selecting its text, then the stable
              // title control; never maroon keyboard focus on document.body.
              const header = event.currentTarget.closest('header');
              restoreVisibleFocus(header?.querySelector<HTMLInputElement>('.orkeva-titlebar-task-slot input'),
                renameButton.current, header?.querySelector<HTMLElement>('.orkeva-titlebar-task-slot button'),
                header?.querySelector<HTMLElement>('[aria-controls="workbench-sidebar"]'),
                header?.ownerDocument.querySelector<HTMLElement>('main'));
              state.retryActiveProject();
            }} />}
        </div>
      )}
    </header>
  );
}
