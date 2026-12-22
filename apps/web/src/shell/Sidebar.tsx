import { useMemo, useState, type ReactNode } from 'react';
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
  LoaderCircle,
  MoreHorizontal,
  PanelLeftClose,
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
  dismissContextMenu,
  type ContextMenuItem,
  type ContextMenuOpening,
} from '../components/ui/ContextMenu';
import { Dialog } from '../components/ui/Dialog';
import { ShortcutAffordance } from '../components/ui/ShortcutHint';
import { OrkevaMark } from '../components/ui/OrkevaMark';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n, type TranslationKey } from '../subsystems/i18n';
import { invokeShortcutCommand } from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';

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

type MenuState =
  | (ContextMenuOpening & { kind: 'task'; task: TaskSummary })
  | (ContextMenuOpening & { kind: 'project'; project: Project });

export function Sidebar() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);

  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const route = useLayoutStore((s) => s.route);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const setNewProjectOpen = useLayoutStore((s) => s.setNewProjectOpen);
  const openProjectSettings = useLayoutStore((s) => s.openProjectSettings);

  const projects = useProjectStore((s) => s.projects);
  const updateProject = useProjectStore((s) => s.updateProject);
  const deleteProject = useProjectStore((s) => s.deleteProject);

  const tasks = useTaskStore((s) => s.tasks);
  const updateTask = useTaskStore((s) => s.updateTask);
  const deleteTask = useTaskStore((s) => s.deleteTask);
  const loadTasks = useTaskStore((s) => s.loadTasks);

  const openTask = useGraphStore((s) => s.openTask);
  const syncActiveTaskSilently = useGraphStore((s) => s.syncActiveTaskSilently);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const wsConnected = useGraphStore((s) => s.wsConnected);

  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [expandedProjectIds, setExpandedProjectIds] = useState<Record<string, boolean>>({});
  const [menuState, setMenuState] = useState<MenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [projectRenameDraft, setProjectRenameDraft] = useState('');
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskSummary | null>(null);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<Project | null>(null);
  const [movingTask, setMovingTask] = useState<TaskSummary | null>(null);

  const activeProjectId = useMemo(() => {
    if (route.kind !== 'task') return null;
    return tasks.find((task) => task.id === route.taskId)?.projectId ?? null;
  }, [route, tasks]);



  const handleNewTask = (projectId: string | null = null) => {
    void invokeShortcutCommand('newTask', { args: { projectId } });
  };

  const handleOpenTask = (task: TaskSummary) => {
    setRoute({ kind: 'task', taskId: task.id });
    void openTask(task.id);
  };

  const commitRename = async (taskId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed) return;
    try {
      await updateTask(taskId, { title: trimmed });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed', { kind: 'error' });
    }
  };

  const commitProjectRename = async (projectId: string) => {
    const trimmed = projectRenameDraft.trim();
    setRenamingProjectId(null);
    if (!trimmed) return;
    const project = projects.find((p) => p.id === projectId);
    if (!project || project.name === trimmed) return;
    try {
      await updateProject(projectId, { name: trimmed });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed', { kind: 'error' });
    }
  };

  const handleArchive = async (task: TaskSummary) => {
    try {
      await updateTask(task.id, { archived: true });
      notify(t('sidebar.archivedNotice', { title: task.title }), { kind: 'info' });
      if (route.kind === 'task' && route.taskId === task.id) {
        handleNewTask(task.projectId);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Archive failed', { kind: 'error' });
    }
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
                void updateTask(task.id, { pinned: !task.pinned }).catch((err) =>
                  notify(err instanceof Error ? err.message : 'Update failed', { kind: 'error' }),
                ),
            },
            {
              id: 'rename',
              label: t('common.rename'),
              icon: <Pencil className="h-3.5 w-3.5" />,
              onSelect: () => {
                setRenamingId(task.id);
                setRenameDraft(task.title);
              },
            },
            {
              id: 'move',
              label: t('sidebar.moveToProject'),
              icon: <FolderInput className="h-3.5 w-3.5" />,
              onSelect: () => setMovingTask(task),
            },
            {
              id: 'archive',
              label: t('sidebar.archive'),
              icon: <Archive className="h-3.5 w-3.5" />,
              onSelect: () => void handleArchive(task),
            },
            {
              id: 'delete',
              label: t('common.delete'),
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
                setRenamingProjectId(project.id);
                setProjectRenameDraft(project.name);
              },
            },
            {
              id: 'remove',
              label: t('common.remove'),
              icon: <Trash2 className="h-3.5 w-3.5" />,
              danger: true,
              dividerAbove: true,
              onSelect: () => setPendingDeleteProject(project),
            },
          ];
        })();

  const renderTaskRow = (task: TaskSummary): ReactNode => {
    const active = route.kind === 'task' && route.taskId === task.id;
    const isRenaming = renamingId === task.id;
    const status = STATUS_META[task.status];
    const StatusIcon = status?.icon;

    return (
      <div
        key={task.id}
        style={{ paddingTop: 'var(--list-item-py)', paddingBottom: 'var(--list-item-py)' }}
        onClick={() => {
          if (!isRenaming) handleOpenTask(task);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuState({ kind: 'task', x: e.clientX, y: e.clientY, openingEvent: e.nativeEvent, task });
        }}
        className={`group relative flex cursor-pointer items-center gap-2 rounded-lg pl-2 pr-1 transition ${
          active ? ACTIVE_ROW_CLASS : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        {isRenaming ? (
          <input
            type="text"
            autoFocus
            value={renameDraft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setRenameDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => void commitRename(task.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename(task.id);
              if (e.key === 'Escape') setRenamingId(null);
            }}
            className="min-w-0 flex-1 rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-[12px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
          />
        ) : (
          <button
            type="button"
            aria-current={active ? 'page' : undefined}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          >
            <span
              aria-hidden
              className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--text-muted)]"
            >
              <Layers className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-[12.5px]">{task.title}</span>
          </button>
        )}

        {!isRenaming && (
          <span className="relative flex h-6 w-12 shrink-0 items-center justify-end">
            {status && StatusIcon ? (
              <span
                role="img"
                aria-label={t(status.labelKey)}
                title={t(status.labelKey)}
                className="flex items-center justify-end transition group-hover:opacity-0 group-focus-within:opacity-0"
              >
                <StatusIcon
                  className={`h-3.5 w-3.5 ${status.className} ${status.spin ? 'animate-spin' : ''}`}
                />
              </span>
            ) : (
              <span className="text-[11px] tabular-nums text-[var(--text-muted)] transition group-hover:opacity-0 group-focus-within:opacity-0">
                {formatTaskTime(task.updatedAt)}
              </span>
            )}
            <button
              type="button"
              aria-label={t('sidebar.archive')}
              title={t('sidebar.archive')}
              onClick={(e) => {
                e.stopPropagation();
                void handleArchive(task);
              }}
              className="absolute right-6 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <Archive className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('sidebar.taskActions')}
              title={t('sidebar.taskActions')}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setMenuState({
                  kind: 'task',
                  x: rect.right - 184,
                  y: rect.bottom + 4,
                  openingEvent: e.nativeEvent,
                  task,
                });
              }}
              className="absolute right-0 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
      </div>
    );
  };

  const isNewTaskRoute = route.kind === 'new_task';

  return (
    <aside
      style={{ width: sidebarWidth }}
      className="flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Brand Row */}
      <div className="flex h-[48px] shrink-0 items-center justify-between px-3">
        <div className="flex items-center gap-2 px-1.5 py-1">
          <OrkevaMark size={22} className="shrink-0 shadow-xs" />
          <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
            {t('app.name')}
          </span>
        </div>

        <ShortcutAffordance commandId="toggleSidebar" label={t('sidebar.collapse')}
          className="absolute right-full top-1/2 z-20 mr-1 -translate-y-1/2">
          {({ triggerProps, hint }) => (
            <button
              {...triggerProps}
              type="button"
              onClick={() => void invokeShortcutCommand('toggleSidebar')}
              aria-label={t('sidebar.collapse')}
              className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftClose className="h-4 w-4" />
              {hint}
            </button>
          )}
        </ShortcutAffordance>
      </div>

      {/* Primary Actions */}
      <div className="space-y-1 px-2.5 pb-3.5">
        <ShortcutAffordance commandId="newTask" label={t('sidebar.newTask')} className="ml-auto">
          {({ triggerProps, hint }) => (
            <button
              {...triggerProps}
              type="button"
              onClick={() => handleNewTask()}
              className={`flex w-full cursor-pointer items-center gap-2 rounded-xl bg-[var(--btn-primary-bg)] py-1.5 pr-1 pl-2.5 text-[12.5px] font-medium text-[var(--btn-primary-fg)] shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition hover:bg-[var(--btn-primary-hover)] ${
                isNewTaskRoute ? 'ring-2 ring-[var(--accent)]/30' : ''
              }`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
              <span className="truncate">{t('sidebar.newTask')}</span>
              {hint}
            </button>
          )}
        </ShortcutAffordance>

        <ShortcutAffordance commandId="searchEverywhere" label={t('sidebar.search')}>
          {({ triggerProps, hint }) => (
            <button
              {...triggerProps}
              type="button"
              onClick={() => void invokeShortcutCommand('searchEverywhere')}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>{t('sidebar.search')}</span>
              </span>
              {hint}
            </button>
          )}
        </ShortcutAffordance>
      </div>

      {/* Scrollable Navigation */}
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-4 [scrollbar-gutter:stable]">
        {/* Projects */}
        <div>
          <div className="group/header mb-1 flex h-7 items-center justify-between pr-1 pl-1.5">
            <button
              type="button"
              onClick={() => setProjectsExpanded((v) => !v)}
              aria-expanded={projectsExpanded}
              className="flex h-7 cursor-pointer items-center gap-1 rounded-md pr-1.5 pl-1 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
            >
              <span>{t('sidebar.projects')}</span>
              {projectsExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] opacity-0 transition group-hover/header:opacity-100" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] opacity-0 transition group-hover/header:opacity-100" />
              )}
            </button>

            <ShortcutAffordance commandId="newProject" label={t('sidebar.newProject')}
              className="absolute right-full top-1/2 z-20 mr-1 -translate-y-1/2">
              {({ triggerProps, hint }) => (
                <div className="relative inline-flex items-center">
                  <button
                    {...triggerProps}
                    type="button"
                    onClick={(event) => setNewProjectOpen(true, event.currentTarget)}
                    aria-label={t('sidebar.newProject')}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover/header:opacity-100"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                  </button>
                  {hint}
                </div>
              )}
            </ShortcutAffordance>
          </div>

          {projectsExpanded && (
            <div className="space-y-0.5">
              {projects.map((proj) => {
                const isExpanded = expandedProjectIds[proj.id] ?? false;
                const isRenamingProject = renamingProjectId === proj.id;
                const projTasks = tasks.filter((x) => x.projectId === proj.id).slice(0, 6);
                const gitBranch = proj.gitStatus?.branch ?? '';
                const gitDirty = proj.gitStatus?.dirtyCount ?? 0;
                const hasGit = Boolean(proj.gitStatus?.isGitRepo && gitBranch);

                return (
                  <div key={proj.id}>
                    <div
                      style={{
                        paddingTop: 'var(--list-item-py)',
                        paddingBottom: 'var(--list-item-py)',
                      }}
                      onClick={() =>
                        setExpandedProjectIds((p) => ({ ...p, [proj.id]: !isExpanded }))
                      }
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenuState({
                          kind: 'project',
                          project: proj,
                          x: e.clientX,
                          y: e.clientY,
                          openingEvent: e.nativeEvent,
                        });
                      }}
                      className="group flex cursor-pointer items-center rounded-lg pr-1 pl-1 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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

                      {isRenamingProject ? (
                        <input
                          type="text"
                          autoFocus
                          value={projectRenameDraft}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setProjectRenameDraft(e.target.value)}
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={() => void commitProjectRename(proj.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitProjectRename(proj.id);
                            if (e.key === 'Escape') setRenamingProjectId(null);
                          }}
                          className="min-w-0 flex-1 rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-[12px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
                        />
                      ) : (
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          className="flex min-w-0 flex-1 cursor-pointer items-center text-left"
                        >
                          <span className="truncate text-[12.5px] font-medium">{proj.name}</span>
                        </button>
                      )}

                      <span className="relative flex h-6 shrink-0 items-center justify-end">
                        {hasGit && (
                          <span className="flex max-w-[68px] min-w-0 items-center gap-1 text-[11px] text-[var(--text-muted)] transition group-hover:opacity-0 group-focus-within:opacity-0">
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
                        <span className="absolute top-0 right-0 h-6 w-6">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleNewTask(proj.id);
                            }}
                            aria-label={`${t('sidebar.newTask')} · ${proj.name}`}
                            title={t('sidebar.newTask')}
                            className="absolute top-0 right-0 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-all duration-150 hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setMenuState({
                                kind: 'project',
                                project: proj,
                                x: rect.right - 184,
                                y: rect.bottom + 4,
                                openingEvent: e.nativeEvent,
                              });
                            }}
                            aria-label={t('sidebar.projectActions')}
                            title={t('sidebar.projectActions')}
                            className="absolute top-0 right-0 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-all duration-150 hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:-translate-x-[22px] group-hover:opacity-100 group-focus-within:-translate-x-[22px] group-focus-within:opacity-100"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </button>
                        </span>
                      </span>
                    </div>

                    {isExpanded && (
                      <div className="mt-0.5 ml-4 space-y-0.5 pl-1.5">
                        {projTasks.length === 0 ? (
                          <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
                            {t('sidebar.noProjectTasks')}
                          </div>
                        ) : (
                          projTasks.map((item) => renderTaskRow(item))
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

      {/* Calm Utility Footer */}
      <div className="border-t border-[var(--border-subtle)] p-2.5">
        <ShortcutAffordance commandId="openSettings" label={t('sidebar.settings')}
          description={wsConnected ? undefined : t('sidebar.disconnected')}>
          {({ triggerProps, hint }) => (
            <button
              {...triggerProps}
              type="button"
              onClick={() => void invokeShortcutCommand('openSettings')}
              aria-label={t('sidebar.settings')}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span className="flex items-center gap-2">
                <Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>{t('sidebar.settings')}</span>
              </span>
              <span className="flex items-center gap-1.5">
                {!wsConnected && (
                  <span
                    role="status"
                    aria-label={t('sidebar.disconnected')}
                    title={t('sidebar.disconnected')}
                    className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500"
                  />
                )}
                {hint}
              </span>
            </button>
          )}
        </ShortcutAffordance>
      </div>

      {menuState && (
        <ContextMenu
          x={menuState.x}
          y={menuState.y}
          openingEvent={menuState.openingEvent}
          items={menuItems}
          onClose={() => setMenuState((current) => dismissContextMenu(current, menuState))}
        />
      )}

      <Dialog
        open={Boolean(movingTask)}
        onClose={() => setMovingTask(null)}
        title={t('sidebar.moveToProject')}
        maxWidthClass="max-w-[380px]"
      >
        <div className="space-y-1.5 p-4">
          {projects.map((proj) => {
            const isCurrent = movingTask?.projectId === proj.id;
            return (
              <button
                key={proj.id}
                type="button"
                onClick={() => {
                  if (!movingTask) return;
                  const target = movingTask;
                  setMovingTask(null);
                  void updateTask(target.id, { projectId: proj.id })
                    .then(() => {
                      if (useGraphStore.getState().activeTaskId === target.id) {
                        void syncActiveTaskSilently();
                      }
                      notify(t('sidebar.movedToProject', { name: proj.name }), { kind: 'success' });
                    })
                    .catch((err) =>
                      notify(err instanceof Error ? err.message : 'Move failed', { kind: 'error' }),
                    );
                }}
                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-[12.5px] transition ${
                  isCurrent
                    ? 'border-[var(--accent)] bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate font-medium">{proj.name}</span>
                </span>
                {isCurrent && (
                  <span className="shrink-0 font-mono text-[10px] text-[var(--accent)]">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              if (!movingTask) return;
              const target = movingTask;
              setMovingTask(null);
              void updateTask(target.id, { projectId: null })
                .then(() => {
                  if (useGraphStore.getState().activeTaskId === target.id) {
                    void syncActiveTaskSilently();
                  }
                  notify(t('sidebar.movedToProject', { name: t('sidebar.unassigned') }), {
                    kind: 'info',
                  });
                })
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Move failed', { kind: 'error' }),
                );
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-2 text-left text-[12px] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span>{t('sidebar.unassigned')}</span>
          </button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(pendingDeleteTask)}
        title={t('sidebar.deleteTaskTitle')}
        description={t('sidebar.deleteTaskDesc')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteTask(null)}
        onConfirm={() => {
          if (!pendingDeleteTask) return;
          const { id } = pendingDeleteTask;
          setPendingDeleteTask(null);
          void deleteTask(id)
            .then(() => {
              if (route.kind === 'task' && route.taskId === id) handleNewTask();
              notify(t('common.delete'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Delete failed', { kind: 'error' }),
            );
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteProject)}
        title={t('project.deleteTitle')}
        description={t('project.deleteDesc')}
        confirmLabel={t('common.remove')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteProject(null)}
        onConfirm={() => {
          if (!pendingDeleteProject) return;
          const project = pendingDeleteProject;
          setPendingDeleteProject(null);
          void deleteProject(project.id)
            .then(() => {
              if (activeProjectId === project.id) {
                clearActiveTask();
                setRoute({ kind: 'new_task', projectId: null });
              }
              void loadTasks();
              notify(t('common.remove'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete project', {
                kind: 'error',
              }),
            );
        }}
      />
    </aside>
  );
}
