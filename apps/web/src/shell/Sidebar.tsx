import { keepInspectorEditorFocus } from '../features/canvas/canvas-inspector-placement';
import { TaskCollectionFeedback } from '../features/tasks/TaskReadFeedback';
import { ProjectListFeedback } from '../features/projects/ProjectListFeedback';
import { InlineRename, keepInlineRenameFocusOnLayoutAction, useInlineRename } from '../components/ui/InlineRename';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GraphStatus, Project, TaskSummary } from '@orkeva/shared';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CirclePause,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Layers,
  ListTree,
  LoaderCircle,
  MoreHorizontal,
  PanelLeftClose,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import {
  ContextMenu,
  anchoredContextMenuOpening,
  contextMenuOpening,
  dismissContextMenu,
  isContextMenuKey,
  type AnchoredContextMenuOpening,
  type ContextMenuItem,
  type ContextMenuOpening,
} from '../components/ui/ContextMenu';
import { Dialog } from '../components/ui/Dialog';
import { restoreVisibleFocus } from '../components/ui/focus-visibility';
import { ActionButton, ContextActionGroup, IconButton } from '../components/ui/ActionButton';
import { OrkevaMark } from '../components/ui/OrkevaMark';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { confirmTaskMove, useTaskStore } from '../stores/taskStore';
import { sameTaskRecord, taskRecordKey } from '../stores/task-update-acknowledgement';
import { sameProjectRecord } from '../stores/project-update-acknowledgement';
import { useI18n, type TranslationKey } from '../subsystems/i18n';
import { invokeShortcutCommand } from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { MoveDestinationAction } from './MoveDestinationAction';
import { sidebarTargetNames } from './sidebar-target-names';

const ACTIVE_ROW_CLASS = 'bg-[var(--bg-active)] text-[var(--text-primary)]';

interface StatusMeta {
  labelKey: TranslationKey;
  icon: typeof LoaderCircle;
  className: string;
  spin?: boolean;
}

const STATUS_META: Partial<Record<GraphStatus, StatusMeta>> = {
  running: { labelKey: 'sidebar.statusRunning', icon: LoaderCircle, className: 'text-[var(--accent)]', spin: true },
  planning: { labelKey: 'sidebar.statusRunning', icon: LoaderCircle, className: 'text-[var(--accent)]', spin: true },
  paused: { labelKey: 'sidebar.statusPaused', icon: CirclePause, className: 'text-amber-600 dark:text-amber-400' },
  failed: { labelKey: 'sidebar.statusFailed', icon: CircleAlert, className: 'text-rose-600 dark:text-rose-400' },
};

function formatTaskTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

type MenuOwner = { kind: 'task'; task: TaskSummary } | { kind: 'project'; project: Project };
type MenuState = MenuOwner & { opening: ContextMenuOpening | AnchoredContextMenuOpening };

export function Sidebar({ visible = true, detailsNavigation }: { visible?: boolean; detailsNavigation?: { revealed: boolean; onToggle: () => void } } = {}) {
  const { t, locale } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const navigationSuppressed = Boolean(detailsNavigation && !detailsNavigation.revealed);
  const navigationUnavailable = !visible || navigationSuppressed;
  // A shortcut can conceal the frame before the browser delivers focusout.
  // Consult the live layout authority, not the render that created the input.
  const canCommitRenameBlur = () => useLayoutStore.getState().sidebarOpen && !navigationSuppressed;
  const navigationAreaRef = useRef<HTMLDivElement>(null);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (visible && navigationSuppressed && navigationAreaRef.current?.contains(document.activeElement)) {
      navigationToggleRef.current?.focus({ preventScroll: true });
    }
  }, [navigationSuppressed, visible]);

  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const route = useLayoutStore((s) => s.route);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const setNewProjectOpen = useLayoutStore((s) => s.setNewProjectOpen);
  const openProjectSettings = useLayoutStore((s) => s.openProjectSettings);

  const projects = useProjectStore((s) => s.projects);
  const updateProject = useProjectStore((s) => s.updateProject);
  const deleteProject = useProjectStore((s) => s.deleteProject);

  const tasks = useTaskStore((s) => s.tasks);
  const taskListStatus = useTaskStore(s => s.loadStatus);
  const updateTask = useTaskStore((s) => s.updateTask);
  const moveTask = useTaskStore(s => s.moveTask);
  const deleteTask = useTaskStore((s) => s.deleteTask);
  const loadTasks = useTaskStore((s) => s.loadTasks);

  const activateTask = useGraphStore((s) => s.activateTask);
  const syncActiveTaskSilently = useGraphStore((s) => s.syncActiveTaskSilently);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const wsConnected = useGraphStore((s) => s.wsConnected);

  const projectsHeading = useRef<HTMLButtonElement>(null);
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(new Set());
  const [menuState, setMenuState] = useState<MenuState | null>(null);
  useLayoutEffect(() => { if (navigationUnavailable) setMenuState(null); }, [navigationUnavailable]);
  const rowMenuId = useId();
  const rowMenuFallback = useRef<HTMLButtonElement>(null);
  const rename = useInlineRename(() => rowMenuFallback.current);
  const taskRenameKey = (task: TaskSummary) => 'task:' + taskRecordKey(task);
  const projectRenameKey = (project: Project) => 'project:' + projectActionKey(project);
  useLayoutEffect(() => {
    const projectKeys = new Set(projects.map(projectRenameKey));
    rename.retain(new Set([...tasks.map(taskRenameKey), ...projectKeys]));
    setExpandedProjects(current => [...current].some(key => !projectKeys.has(key))
      ? new Set([...current].filter(key => projectKeys.has(key))) : current);
  }, [tasks, projects]);
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskSummary | null>(null);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<Project | null>(null);
  const [movingTask, setMovingTask] = useState<TaskSummary | null>(null);
  // Portals do not inherit the frame's inert/hidden state. Retire unsubmitted
  // menus/confirmations on collapse; already authorized writes keep their
  // owning refs and settle normally.
  useLayoutEffect(() => {
    if (!visible) {
      setMovingTask(null);
      setPendingDeleteTask(null);
      setPendingDeleteProject(null);
    }
  }, [visible]);

  const pendingTaskActions = useRef(new Set<string>());
  const pendingProjectActions = useRef(new Set<string>());
  const [destructiveActions, setDestructiveActions] = useState<ReadonlySet<string>>(new Set());
  const taskActionPending = (task: TaskSummary) => destructiveActions.has(taskRecordKey(task));
  const projectActionKey = (project: Project) => JSON.stringify([project.id, project.createdAt, project.repoPath]);
  const projectActionPending = (project: Project) => destructiveActions.has(projectActionKey(project));

  const ownTaskAfterReceipt = (task: TaskSummary) => {
    const liveRoute = useLayoutStore.getState().route;
    const active = useGraphStore.getState().activeTask;
    const tasks = useTaskStore.getState();
    const live = tasks.tasks.find(current => current.id === task.id) ??
      tasks.archivedTasks.find(current => current.id === task.id);
    return liveRoute.kind === 'task' && liveRoute.taskId === task.id &&
      (!active || sameTaskRecord(active, task)) && (!live || sameTaskRecord(live, task));
  };
  const leaveTask = (task: TaskSummary, projectId: string | null) => {
    if (!ownTaskAfterReceipt(task)) return;
    clearActiveTask();
    setRoute({ kind: 'new_task', projectId });
  };
  const beginAction = (key: string, pending: Set<string>) => {
    if (pending.has(key)) return false;
    pending.add(key);
    setDestructiveActions(state => new Set([...state, key]));
    return true;
  };
  const finishAction = (key: string, pending: Set<string>) => {
    pending.delete(key);
    setDestructiveActions(state => { const next = new Set(state); next.delete(key); return next; });
  };

  const handleNewTask = (projectId: string | null = null) => {
    void invokeShortcutCommand('newTask', { args: { projectId } });
  };

  const handleOpenTask = (task: TaskSummary) => {
    setRoute({ kind: 'task', taskId: task.id });
    void activateTask(task);
  };

  const handleArchive = async (task: TaskSummary) => {
    const key = taskRecordKey(task);
    const current = useTaskStore.getState().tasks.find(candidate => sameTaskRecord(candidate, task));
    if (!current || !beginAction(key, pendingTaskActions.current)) return;
    try {
      const archived = await updateTask(task.id, { archived: true }, task);
      if (!sameTaskRecord(archived, task) || !archived.archived) return;
      notify(t('sidebar.archivedNotice', { title: task.title }), { kind: 'info' });
      leaveTask(task, archived.projectId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Archive failed', { kind: 'error' });
    } finally { finishAction(key, pendingTaskActions.current); }
  };

  const menuItems: ContextMenuItem[] = !menuState
    ? []
    : menuState.kind === 'task'
      ? (() => {
          const task = menuState.task;
          return [
            {
              id: 'pin',
              label: task.pinned ? t('sidebar.unpin') : t('sidebar.pin'),
              icon: task.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />,
              onSelect: () =>
                void updateTask(task.id, { pinned: !task.pinned }, task).catch((err) =>
                  notify(err instanceof Error ? err.message : 'Update failed', { kind: 'error' }),
                ),
            },
            {
              id: 'rename',
              label: t('common.rename'),
              icon: <Pencil className="h-3.5 w-3.5" />,
              onSelect: () => {
                const read = () => useTaskStore.getState().tasks.find(item => sameTaskRecord(item, task))?.title;
                rename.begin(taskRenameKey(task), menuState.opening.returnFocus ?? null, read, async title => {
                  const receipt = await updateTask(task.id, { title }, task);
                  return sameTaskRecord(receipt, task) && receipt.title === title;
                });
              },
            },
            {
              id: 'move',
              disabled: taskActionPending(task),
              label: t('sidebar.moveToProject'),
              icon: <FolderInput className="h-3.5 w-3.5" />,
              onSelect: () => setMovingTask(task),
            },
            {
              id: 'archive',
              label: t('sidebar.archive'),
              disabled: taskActionPending(task),
              icon: <Archive className="h-3.5 w-3.5" />,
              onSelect: () => void handleArchive(task),
            },
            {
              id: 'delete',
              label: t('common.delete'),
              disabled: taskActionPending(task),
              icon: <Trash2 className="h-3.5 w-3.5" />,
              danger: true,
              dividerAbove: true,
              onSelect: () => setPendingDeleteTask(task),
            },
          ];
        })()
      : (() => {
          const project = menuState.project;
          return [
            {
              id: 'settings',
              label: t('project.settings'),
              icon: <Settings className="h-3.5 w-3.5" />,
              onSelect: () => openProjectSettings(project.id),
            },
            {
              id: 'open-folder',
              label: t('sidebar.openInExplorer'),
              icon: <FolderOpen className="h-3.5 w-3.5" />,
              onSelect: () => {
                void apiClient.openProjectFolder(project.id).catch((err) =>
                  notify(err instanceof Error ? err.message : 'Failed to open folder', {
                    kind: 'error',
                  }),
                );
              },
            },
            {
              id: 'rename',
              label: t('common.rename'),
              icon: <Pencil className="h-3.5 w-3.5" />,
              onSelect: () => {
                const read = () => useProjectStore.getState().projects.find(item => sameProjectRecord(item, project))?.name;
                rename.begin(projectRenameKey(project), menuState.opening.returnFocus ?? null, read, async name => {
                  if (read() === undefined) return false;
                  const receipt = await updateProject(project.id, { name });
                  return Boolean(receipt && sameProjectRecord(receipt, project) && receipt.name === name);
                });
              },
            },
            {
              id: 'remove',
              label: t('common.remove'),
              disabled: projectActionPending(project),
              icon: <Trash2 className="h-3.5 w-3.5" />,
              danger: true,
              dividerAbove: true,
              onSelect: () => setPendingDeleteProject(project),
            },
          ];
        })();

  const toggleRowMenu = (owner: MenuOwner, anchor: HTMLButtonElement, event: Event) => {
    // A second tap may leave focus in the portal on browsers that do not focus clicked buttons.
    if (menuState?.opening.anchor === anchor) restoreVisibleFocus(anchor);
    const opening = anchoredContextMenuOpening(event, anchor);
    setMenuState(current => current?.opening.anchor === anchor ? null : { ...owner, opening });
  };

  const renderTaskRow = (task: TaskSummary, taskTarget: string, projectTarget: string): ReactNode => {
    const active = route.kind === 'task' && route.taskId === task.id;
    const actionsOpen = Boolean(menuState?.opening.anchor && menuState.kind === 'task' && menuState.task.id === task.id);
    const editing = rename.get(taskRenameKey(task));
    const isRenaming = Boolean(editing);
    const status = STATUS_META[task.status];
    const StatusIcon = status?.icon;

    return (
      <ContextActionGroup
        key={taskRenameKey(task)}
        style={{ paddingTop: 'var(--list-item-py)', paddingBottom: 'var(--list-item-py)' }}
        onClick={() => {
          if (!isRenaming) handleOpenTask(task);
        }}
        onContextMenu={(e) => {
          if (isRenaming) return;
          e.preventDefault();
          setMenuState({ opening: contextMenuOpening(e.nativeEvent, e.currentTarget.querySelector<HTMLButtonElement>('[data-row-navigation]')), kind: 'task', task });
        }}
        className={`orkeva-sidebar-task-row group relative flex cursor-pointer items-center gap-2 rounded-lg pl-2 pr-1 transition ${
          active ? ACTIVE_ROW_CLASS : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        {editing && <InlineRename session={editing} label={t('common.rename') + ': ' + task.title} canCommitBlur={canCommitRenameBlur} />}
        {/* Keep the live row triggers mounted so Escape can return to the exact opener. */}
        <ActionButton label={task.title} tooltip={false} variant="plain"
          hidden={isRenaming} style={isRenaming ? { display: 'none' } : undefined}
          aria-current={active ? 'page' : undefined} data-row-navigation=""
          onKeyDown={(event) => {
            if (!isContextMenuKey(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            setMenuState({ opening: contextMenuOpening(event.nativeEvent, event.currentTarget), kind: 'task', task });
          }}
          className="flex min-h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <span
            aria-hidden
            className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--text-muted)]"
          >
            <Layers className="h-3.5 w-3.5" />
          </span>
          <span className="truncate text-ui-12-5px">{task.title}</span>
        </ActionButton>

        <span className="orkeva-sidebar-row-actions flex shrink-0 items-center gap-0.5"
          hidden={isRenaming} style={isRenaming ? { display: 'none' } : undefined}>
          {status && StatusIcon ? (
            <span
              role="img"
              aria-label={t(status.labelKey)}
              title={t(status.labelKey)}
              className="flex items-center justify-end"
            >
              <StatusIcon
                className={`h-3.5 w-3.5 ${status.className} ${status.spin ? 'animate-spin' : ''}`}
              />
            </span>
          ) : (
            <span className="text-ui-11px tabular-nums text-[var(--text-muted)]">
              {formatTaskTime(task.updatedAt)}
            </span>
          )}
          <IconButton size="xs" visibility="contextual" label={t('sidebar.archive')} icon={<Archive className="h-3.5 w-3.5" />}
            aria-label={t('sidebar.archiveTaskTarget', { task: taskTarget, project: projectTarget })}
            aria-disabled={taskActionPending(task) || undefined} aria-busy={taskActionPending(task) || undefined}
            onClick={(e) => {
              e.stopPropagation();
              void handleArchive(task);
            }}
          />
          <IconButton size="xs" visibility="contextual" label={t('sidebar.taskActions')} icon={<MoreHorizontal className="h-3.5 w-3.5" />}
            aria-label={t('sidebar.taskActionsTarget', { task: taskTarget, project: projectTarget })}
            aria-haspopup="menu" aria-expanded={actionsOpen} aria-controls={actionsOpen ? rowMenuId : undefined}
            onClick={(e) => {
              e.stopPropagation();
              toggleRowMenu({ kind: 'task', task }, e.currentTarget, e.nativeEvent);
            }}
          />
        </span>
      </ContextActionGroup>
    );
  };

  const moveTaskToDestination = async (destination: Project | null) => {
    if (!movingTask) return;
    const target = movingTask;
    const key = taskRecordKey(target);
    if (!beginAction(key, pendingTaskActions.current)) return;
    setMovingTask(null);
    try {
      const result = confirmTaskMove(await moveTask(target, destination), target, destination);
      if (result.kind === 'failed') {
        notify(t('sidebar.moveFailed'), { kind: 'error', announce: true });
      } else if (result.kind === 'superseded') {
        notify(t(result.reason === 'destination-unavailable' ? 'sidebar.moveDestinationUnavailable'
          : result.reason === 'task-unavailable' ? 'sidebar.moveTaskUnavailable' : 'sidebar.moveSuperseded'),
        { kind: 'warning', announce: true });
      } else {
        const name = result.destination?.name ?? t('sidebar.unassigned');
        notify(t(result.kind === 'accepted' ? 'sidebar.movedToProject' : 'sidebar.alreadyInProject', { name }),
          { kind: result.kind === 'accepted' && destination !== null ? 'success' : 'info', announce: true });
        const active = useGraphStore.getState().activeTask;
        const liveRoute = useLayoutStore.getState().route;
        if (result.kind === 'accepted' && active && sameTaskRecord(active, result.task) &&
          liveRoute.kind === 'task' && liveRoute.taskId === result.task.id) void syncActiveTaskSilently();
      }
    } finally { finishAction(key, pendingTaskActions.current); }
  };
  const currentMoveTask = movingTask && tasks.find(task => sameTaskRecord(task, movingTask));

  const isNewTaskRoute = route.kind === 'new_task';
  const projectTargets = useMemo(() => sidebarTargetNames(projects.map(project => project.name), 'project', t), [projects, t]);

  return (
    <aside
      style={{ width: sidebarWidth }}
      className="flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Brand Row */}
      <div className="flex h-[48px] shrink-0 items-center justify-between px-3">
        <div className="flex min-w-0 items-center gap-2 px-1.5 py-1">
          <OrkevaMark size={22} className="shrink-0 shadow-xs" />
          <span className="truncate text-ui-14px font-semibold tracking-tight text-[var(--text-primary)]">
            {t('app.name')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {detailsNavigation && <ActionButton ref={navigationToggleRef}
            label={t(detailsNavigation.revealed ? 'sidebar.returnDetails' : 'sidebar.showTaskNavigation')}
            aria-label={t(detailsNavigation.revealed ? 'sidebar.returnDetails' : 'sidebar.showTaskNavigation')}
            aria-controls="workbench-sidebar-navigation" aria-expanded={detailsNavigation.revealed}
            data-inspector-view-only-action="" data-inline-rename-layout-action=""
            variant="plain" touchTarget="comfortable" size="xs"
            icon={detailsNavigation.revealed ? <PanelRight className="h-3.5 w-3.5" /> : <ListTree className="h-3.5 w-3.5" />}
            className="orkeva-sidebar-navigation-toggle !gap-1 !px-1 !min-h-8"
            onMouseDown={event => {
              keepInlineRenameFocusOnLayoutAction(event);
              if (event.button !== 0) return;
              const active = event.currentTarget.ownerDocument.activeElement;
              const region = active?.closest<HTMLElement>('[data-node-inspector-region], [data-edge-inspector-region]') ?? null;
              if (active instanceof HTMLElement && keepInspectorEditorFocus(active, region, event.currentTarget)) event.preventDefault();
            }}
            onClick={event => {
              // Focus this explicit non-writing destination BEFORE making
              // details inert; the editor's ordinary blur contract remains
              // intact everywhere else.
              event.currentTarget.focus({ preventScroll: true });
              detailsNavigation.onToggle();
            }}>
            <span className="orkeva-sidebar-navigation-toggle-label">{t(detailsNavigation.revealed ? 'sidebar.detailsShort' : 'sidebar.tasksShort')}</span>
          </ActionButton>}
          <IconButton commandId="toggleSidebar" label={t('sidebar.collapse')} variant="plain"
          aria-controls="workbench-sidebar" aria-expanded touchTarget="comfortable"
          data-sidebar-collapse="" data-inline-rename-layout-action=""
          icon={<PanelLeftClose className="h-4 w-4" />}
          onMouseDown={keepInlineRenameFocusOnLayoutAction}
          onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            void invokeShortcutCommand('toggleSidebar');
          }}
          hintPlacement="before" size="md" />
        </div>
      </div>

      <div id="workbench-sidebar-navigation" ref={navigationAreaRef} inert={navigationSuppressed || undefined}
        aria-hidden={navigationSuppressed || undefined}
        className={`flex min-h-0 flex-1 flex-col ${navigationSuppressed ? 'invisible' : ''}`}>
      {/* Primary Actions */}
      <div className="space-y-1 px-2.5 pb-3.5">
        <ActionButton ref={rowMenuFallback} commandId="newTask" label={t('sidebar.newTask')} variant="plain"
          onClick={() => handleNewTask()} hintClassName="ml-auto" icon={<Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />}
          className={`flex w-full cursor-pointer items-center gap-2 rounded-xl bg-[var(--btn-primary-bg)] py-1.5 pr-1 pl-2.5 text-ui-12-5px font-medium text-[var(--btn-primary-fg)] shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition hover:bg-[var(--btn-primary-hover)] ${
            isNewTaskRoute ? 'ring-2 ring-[var(--accent)]/30' : ''
          }`}
        >
          <span className="truncate">{t('sidebar.newTask')}</span>
        </ActionButton>

        <ActionButton commandId="searchEverywhere" label={t('sidebar.search')} variant="plain"
          onClick={() => void invokeShortcutCommand('searchEverywhere')}
          icon={<Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />} hintClassName="ml-auto"
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        />
      </div>

      {/* Scrollable Navigation */}
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-4 [scrollbar-gutter:stable]">
        {/* Projects */}
        <div>
          <div className="mb-1 flex min-h-7 items-center justify-between pr-1 pl-1.5">
            <ActionButton ref={projectsHeading} label={t('sidebar.projects')} tooltip={false} variant="ghost" size="auto" touchTarget="comfortable"
              onClick={() => setProjectsExpanded((v) => !v)}
              aria-expanded={projectsExpanded}
              className="flex h-7 cursor-pointer items-center gap-1 rounded-md pr-1.5 pl-1 text-ui-12px font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
            >
              <span>{t('sidebar.projects')}</span>
              {projectsExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden />
              )}
            </ActionButton>

            <IconButton commandId="newProject" label={t('sidebar.newProject')} touchTarget="comfortable"
              icon={<FolderPlus className="h-3.5 w-3.5" />}
              onClick={(event) => setNewProjectOpen(true, event.currentTarget)}
              hintPlacement="before" />
          </div>

          {projectsExpanded && (
            <div className="space-y-0.5">
              <ProjectListFeedback focusAfterRetry={() => projectsHeading.current?.focus({ preventScroll: true })} />
              <TaskCollectionFeedback focusAfterRetry={() => projectsHeading.current?.focus({ preventScroll: true })} />
              {projects.map((proj, projectIndex) => {
                const projectTarget = projectTargets[projectIndex]!;
                const expansionKey = projectRenameKey(proj);
                const isExpanded = expandedProjects.has(expansionKey);
                const actionsOpen = Boolean(menuState?.opening.anchor && menuState.kind === 'project' && menuState.project.id === proj.id);
                const projectEditing = rename.get(projectRenameKey(proj));
                const isRenamingProject = Boolean(projectEditing);
                const projTasks = tasks.filter((x) => x.projectId === proj.id).slice(0, 6);
                const taskTargets = isExpanded ? sidebarTargetNames(projTasks.map(task => task.title), 'task', t) : [];
                const gitBranch = proj.gitStatus?.branch ?? '';
                const gitDirty = proj.gitStatus?.dirtyCount ?? 0;
                const hasGit = Boolean(proj.gitStatus?.isGitRepo && gitBranch);

                return (
                  <div key={projectRenameKey(proj)}>
                    <ContextActionGroup
                      style={{
                        paddingTop: 'var(--list-item-py)',
                        paddingBottom: 'var(--list-item-py)',
                      }}
                      onClick={() => setExpandedProjects(current => {
                        const next = new Set(current);
                        if (next.has(expansionKey)) next.delete(expansionKey); else next.add(expansionKey);
                        return next;
                      })}
                      onContextMenu={(e) => {
                        if (isRenamingProject) return;
                        e.preventDefault();
                        setMenuState({ opening: contextMenuOpening(e.nativeEvent, e.currentTarget.querySelector<HTMLButtonElement>('[data-row-navigation]')), kind: 'project', project: proj });
                      }}
                      className="orkeva-sidebar-project-row group flex cursor-pointer items-center rounded-lg pr-1 pl-1 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <span
                        aria-hidden
                        className="flex h-[26px] w-[26px] shrink-0 items-center justify-center text-[var(--text-muted)]"
                      >
                        {isExpanded ? (
                          <FolderOpen className="h-3.5 w-3.5" />
                        ) : (
                          <Folder className="h-3.5 w-3.5" />
                        )}
                      </span>

                      {projectEditing && <InlineRename session={projectEditing} label={t('common.rename') + ': ' + proj.name} canCommitBlur={canCommitRenameBlur} />}
                      <ActionButton label={proj.name} tooltip={false} variant="plain"
                        hidden={isRenamingProject} style={isRenamingProject ? { display: 'none' } : undefined}
                        aria-expanded={isExpanded} data-row-navigation=""
                        onKeyDown={(event) => {
                          if (!isContextMenuKey(event.nativeEvent)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          setMenuState({ opening: contextMenuOpening(event.nativeEvent, event.currentTarget), kind: 'project', project: proj });
                        }}
                        className="flex min-h-6 min-w-0 flex-1 cursor-pointer items-center text-left"
                      >
                        <span className="truncate text-ui-12-5px font-medium">{proj.name}</span>
                      </ActionButton>

                      <span className="orkeva-sidebar-row-actions flex shrink-0 items-center gap-0.5">
                        {hasGit && (
                          <span className="flex max-w-[68px] min-w-0 items-center gap-1 text-ui-11px text-[var(--text-muted)]">
                            <GitBranch className="h-3 w-3 shrink-0" />
                            <span className="truncate">{gitBranch}</span>
                            {gitDirty > 0 && (
                              <span
                                title={t('sidebar.dirtyCount', { count: gitDirty })}
                                className="flex shrink-0 items-center gap-0.5 tabular-nums text-amber-600 dark:text-amber-400"
                              >
                                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
                                {gitDirty}
                              </span>
                            )}
                          </span>
                        )}
                        <IconButton size="xs" visibility="contextual" label={t('sidebar.newTask')} icon={<Plus className="h-3.5 w-3.5" />}
                          hidden={isRenamingProject} style={isRenamingProject ? { display: 'none' } : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNewTask(proj.id);
                          }}
                          aria-label={`${t('sidebar.newTask')} · ${projectTarget}`}
                        />
                        <IconButton size="xs" visibility="contextual" label={t('sidebar.projectActions')} icon={<MoreHorizontal className="h-3.5 w-3.5" />}
                          aria-label={t('sidebar.projectActionsTarget', { project: projectTarget })}
                          hidden={isRenamingProject} style={isRenamingProject ? { display: 'none' } : undefined}
                          aria-haspopup="menu" aria-expanded={actionsOpen} aria-controls={actionsOpen ? rowMenuId : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRowMenu({ kind: 'project', project: proj }, e.currentTarget, e.nativeEvent);
                          }}
                        />
                      </span>
                    </ContextActionGroup>

                    {isExpanded && (
                      <div className="orkeva-sidebar-project-tasks mt-0.5 ml-4 space-y-0.5 pl-1.5">
                        {projTasks.length === 0 ? (taskListStatus === 'ready' || taskListStatus === 'refreshing') && (
                          <div className="px-2 py-1 text-ui-11px text-[var(--text-muted)]">
                            {t('sidebar.noProjectTasks')}
                          </div>
                        ) : (
                          projTasks.map((item, index) => renderTaskRow(item, taskTargets[index]!, projectTarget))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

      </div>

      </div>

      {/* Calm Utility Footer */}
      <div className="border-t border-[var(--border-subtle)] p-2.5">
        <ActionButton commandId="openSettings" label={t('sidebar.settings')} variant="plain"
          aria-label={t('sidebar.settings')} description={wsConnected ? undefined : t('sidebar.disconnected')}
          onClick={() => void invokeShortcutCommand('openSettings')}
          icon={<Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
          trailingFirst trailingClassName="ml-auto flex items-center gap-1.5"
          trailing={!wsConnected && (
            <span role="status" aria-label={t('sidebar.disconnected')} title={t('sidebar.disconnected')}
              className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
          )}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        />
      </div>

      {!navigationUnavailable && menuState && (
        <ContextMenu
          {...menuState.opening}
          id={rowMenuId}
          returnFocusFallback={navigationSuppressed ? navigationToggleRef.current : rowMenuFallback.current}
          dismissOnScroll
          label={menuState.kind === 'task' ? `${t('sidebar.taskActions')}: ${menuState.task.title}` : `${t('sidebar.projectActions')}: ${menuState.project.name}`}
          items={menuItems}
          onClose={() => setMenuState((current) => dismissContextMenu(current, menuState))}
        />
      )}

      <Dialog
        open={visible && Boolean(movingTask)}
        onClose={() => setMovingTask(null)}
        title={t('sidebar.moveToProject')}
        maxWidthClass="max-w-[380px]"
      >
        <div tabIndex={-1} data-dialog-initial-focus className="space-y-1.5 p-4 outline-none">
          {currentMoveTask ? <>
            {projects.map(proj => (
              <MoveDestinationAction key={projectActionKey(proj)} projectId={proj.id} currentProjectId={currentMoveTask.projectId}
                label={proj.name} onSelect={() => void moveTaskToDestination(proj)} />
            ))}
            <MoveDestinationAction projectId={null} currentProjectId={currentMoveTask.projectId}
              label={t('sidebar.unassigned')} onSelect={() => void moveTaskToDestination(null)} />
          </> : <p role="alert" className="text-ui-12px text-[var(--text-muted)]">{t('sidebar.moveTaskUnavailable')}</p>}
        </div>
      </Dialog>

      <ConfirmDialog
        open={visible && Boolean(pendingDeleteTask)}
        title={t('sidebar.deleteTaskTitle')}
        description={t('sidebar.deleteTaskDesc')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteTask(null)}
        onConfirm={() => {
          if (!pendingDeleteTask) return;
          const task = pendingDeleteTask;
          const key = taskRecordKey(task);
          if (!beginAction(key, pendingTaskActions.current)) return;
          setPendingDeleteTask(null);
          void deleteTask(task.id, task)
            .then(() => {
              leaveTask(task, null);
              notify(t('common.delete'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Delete failed', { kind: 'error' }),
            ).finally(() => finishAction(key, pendingTaskActions.current));
        }}
      />

      <ConfirmDialog
        open={visible && Boolean(pendingDeleteProject)}
        title={t('project.deleteTitle')}
        description={t('project.deleteDesc')}
        confirmLabel={t('common.remove')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteProject(null)}
        onConfirm={() => {
          if (!pendingDeleteProject) return;
          const project = pendingDeleteProject;
          const key = projectActionKey(project);
          const liveProject = useProjectStore.getState().projects.find(current => sameProjectRecord(current, project));
          if (!liveProject || !beginAction(key, pendingProjectActions.current)) return;
          setPendingDeleteProject(null);
          void deleteProject(project.id)
            .then(() => {
              const liveRoute = useLayoutStore.getState().route;
              const graph = useGraphStore.getState();
              // Only the currently displayed task belonging to the removed
              // project may be left. A different task's draft is never reset.
              const currentTask = liveRoute.kind === 'task' && graph.activeTaskId === liveRoute.taskId
                ? graph.activeTask : null;
              if (currentTask?.projectId === project.id && !useProjectStore.getState().projects.some(p => p.id === project.id)) {
                leaveTask(currentTask, null);
              }
              void loadTasks();
              notify(t('common.remove'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete project', { kind: 'error' }),
            ).finally(() => finishAction(key, pendingProjectActions.current));
        }}
      />
    </aside>
  );
}
