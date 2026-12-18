import { useMemo, useState } from 'react';
import type { TaskSummary } from '@orkeva/shared';
import {
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderInput,
  FolderPlus,
  Layers,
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
import { ContextMenu, dismissContextMenu, type ContextMenuItem, type ContextMenuOpening } from '../components/ui/ContextMenu';
import { Dialog } from '../components/ui/Dialog';
import { Kbd } from '../components/ui/Kbd';
import { OrkevaMark } from '../components/ui/OrkevaMark';
import { Tooltip } from '../components/ui/Tooltip';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n, type TranslationKey } from '../subsystems/i18n';
import { formatCombo, getEffectiveCombo } from '../subsystems/keybindings/registry';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';

interface TaskGroup {
  labelKey: TranslationKey;
  items: TaskSummary[];
}

function groupTasksByRecency(tasks: TaskSummary[]): TaskGroup[] {
  const pinned: TaskSummary[] = [];
  const today: TaskSummary[] = [];
  const yesterday: TaskSummary[] = [];
  const last7Days: TaskSummary[] = [];
  const older: TaskSummary[] = [];

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOf7Days = startOfToday - 7 * 86_400_000;

  for (const t of tasks) {
    if (t.pinned) pinned.push(t);
    else if (t.updatedAt >= startOfToday) today.push(t);
    else if (t.updatedAt >= startOfYesterday) yesterday.push(t);
    else if (t.updatedAt >= startOf7Days) last7Days.push(t);
    else older.push(t);
  }

  return (
    [
      { labelKey: 'sidebar.pinned' as const, items: pinned },
      { labelKey: 'sidebar.today' as const, items: today },
      { labelKey: 'sidebar.yesterday' as const, items: yesterday },
      { labelKey: 'sidebar.last7Days' as const, items: last7Days },
      { labelKey: 'sidebar.older' as const, items: older },
    ] satisfies TaskGroup[]
  ).filter((g) => g.items.length > 0);
}

export function Sidebar() {
  const { t } = useI18n();
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);
  const notify = useNotificationStore((s) => s.notify);

  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const route = useLayoutStore((s) => s.route);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const setCommandPaletteOpen = useLayoutStore((s) => s.setCommandPaletteOpen);
  const openSettings = useLayoutStore((s) => s.openSettings);
  const setNewProjectOpen = useLayoutStore((s) => s.setNewProjectOpen);

  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);
  const updateTask = useTaskStore((s) => s.updateTask);
  const deleteTask = useTaskStore((s) => s.deleteTask);

  const openTask = useGraphStore((s) => s.openTask);
  const syncActiveTaskSilently = useGraphStore((s) => s.syncActiveTaskSilently);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const wsConnected = useGraphStore((s) => s.wsConnected);

  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [expandedProjectIds, setExpandedProjectIds] = useState<Record<string, boolean>>({});
  const [menuState, setMenuState] = useState<(ContextMenuOpening & { task: TaskSummary }) | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskSummary | null>(null);
  const [movingTask, setMovingTask] = useState<TaskSummary | null>(null);

  const groupedTasks = useMemo(() => groupTasksByRecency(tasks), [tasks]);

  const cmdPaletteKey = formatCombo(getEffectiveCombo('commandPalette', keybindings));
  const settingsKey = formatCombo(getEffectiveCombo('openSettings', keybindings));

  const handleNewTask = (projectId: string | null = null) => {
    clearActiveTask();
    setRoute({ kind: 'new_task', projectId: projectId ?? projects[0]?.id ?? null });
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

  const contextMenuItems: ContextMenuItem[] = menuState
    ? [
        {
          id: 'pin',
          label: menuState.task.pinned ? t('sidebar.unpin') : t('sidebar.pin'),
          icon: menuState.task.pinned ? (
            <PinOff className="h-3.5 w-3.5" />
          ) : (
            <Pin className="h-3.5 w-3.5" />
          ),
          onSelect: () =>
            void updateTask(menuState.task.id, { pinned: !menuState.task.pinned }).catch((err) =>
              notify(err instanceof Error ? err.message : 'Update failed', { kind: 'error' }),
            ),
        },
        {
          id: 'rename',
          label: t('common.rename'),
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => {
            setRenamingId(menuState.task.id);
            setRenameDraft(menuState.task.title);
          },
        },
        {
          id: 'move',
          label: t('sidebar.moveToProject'),
          icon: <FolderInput className="h-3.5 w-3.5" />,
          onSelect: () => setMovingTask(menuState.task),
        },
        {
          id: 'delete',
          label: t('common.delete'),
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          dividerAbove: true,
          onSelect: () => setPendingDeleteTask(menuState.task),
        },
      ]
    : [];

  return (
    <aside
      style={{ width: sidebarWidth }}
      className="flex h-full shrink-0 flex-col bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Brand Row */}
      <div className="flex h-[48px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => handleNewTask()}
          className="flex cursor-pointer items-center gap-2 rounded-xl px-1.5 py-1 transition hover:bg-[var(--bg-hover)]"
        >
          <OrkevaMark size={22} className="shrink-0 shadow-xs" />
          <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
            {t('app.name')}
          </span>
        </button>

        <Tooltip content={t('sidebar.collapse')}>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={t('sidebar.collapse')}
            className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </Tooltip>
      </div>

      {/* Primary Actions */}
      <div className="space-y-1 px-2.5 pb-3.5">
        <button
          type="button"
          onClick={() => handleNewTask()}
          className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12.5px] font-medium transition ${
            route.kind === 'new_task'
              ? 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 text-[var(--text-primary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-panel)]'
          }`}
        >
          <Plus className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={2} />
          <span>{t('sidebar.newTask')}</span>
        </button>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{t('sidebar.search')}</span>
          </span>
          <Kbd>{cmdPaletteKey}</Kbd>
        </button>
      </div>

      {/* Scrollable Navigation */}
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-4">
        {/* Projects */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2">
            <button
              type="button"
              onClick={() => setProjectsExpanded((v) => !v)}
              className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            >
              {projectsExpanded ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              <span>{t('sidebar.projects')}</span>
            </button>

            <Tooltip content={t('sidebar.newProject')}>
              <button
                type="button"
                onClick={() => setNewProjectOpen(true)}
                aria-label={t('sidebar.newProject')}
                className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </div>

          {projectsExpanded && (
            <div className="space-y-0.5">
              {projects.map((proj) => {
                const isProjectActive = route.kind === 'project' && route.projectId === proj.id;
                const isExpanded = expandedProjectIds[proj.id] ?? false;
                const projTasks = tasks.filter((x) => x.projectId === proj.id).slice(0, 6);

                return (
                  <div key={proj.id}>
                    <div
                      style={{ paddingTop: 'var(--list-item-py)', paddingBottom: 'var(--list-item-py)' }}
                      className={`group flex items-center gap-1 rounded-lg px-1.5 transition ${
                        isProjectActive
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedProjectIds((p) => ({ ...p, [proj.id]: !isExpanded }))
                        }
                        className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setRoute({ kind: 'project', projectId: proj.id })}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                      >
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate text-[12.5px] font-medium">{proj.name}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleNewTask(proj.id)}
                        className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] opacity-0 transition group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-0.5 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
                        {projTasks.length === 0 ? (
                          <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
                            {t('sidebar.noProjectTasks')}
                          </div>
                        ) : (
                          projTasks.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => handleOpenTask(item)}
                              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[12px] transition ${
                                route.kind === 'task' && route.taskId === item.id
                                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="truncate">{item.title}</span>
                              {(item.status === 'running' || item.status === 'planning') && (
                                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
                              )}
                              {item.status === 'failed' && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                              )}
                              {item.status === 'paused' && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                              )}
                              {item.status === 'completed' && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/80" />
                              )}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Recent Tasks */}
        <div>
          <div className="mb-1.5 px-2 text-[11px] font-medium text-[var(--text-muted)]">
            {t('sidebar.recents')}
          </div>

          {groupedTasks.length === 0 ? (
            <div className="px-2 py-2 text-[11.5px] text-[var(--text-muted)]">
              {t('sidebar.noTasks')}
            </div>
          ) : (
            <div className="space-y-3">
              {groupedTasks.map((group) => (
                <div key={group.labelKey}>
                  <div className="mb-1 px-2 text-[10.5px] text-[var(--text-muted)]">
                    {t(group.labelKey)}
                  </div>
                  <div className="space-y-0.5">
                    {group.items.map((task) => {
                      const active = route.kind === 'task' && route.taskId === task.id;
                      const isRenaming = renamingId === task.id;

                      return (
                        <div
                          key={task.id}
                          style={{ paddingTop: 'var(--list-item-py)', paddingBottom: 'var(--list-item-py)' }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setMenuState({ x: e.clientX, y: e.clientY, openingEvent: e.nativeEvent, task });
                          }}
                          className={`group flex items-center justify-between gap-1.5 rounded-lg px-2 transition ${
                            active
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {isRenaming ? (
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => void commitRename(task.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(task.id);
                                if (e.key === 'Escape') setRenamingId(null);
                              }}
                              className="w-full rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-[12px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleOpenTask(task)}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                            >
                              {task.status === 'running' || task.status === 'planning' ? (
                                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
                              ) : task.status === 'failed' ? (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                              ) : task.status === 'paused' ? (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                              ) : task.status === 'completed' ? (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/80" />
                              ) : (
                                <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                              )}
                              <span className="truncate text-[12.5px]">{task.title}</span>
                            </button>
                          )}

                          {!isRenaming && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setMenuState({ x: rect.left, y: rect.bottom + 4, openingEvent: e.nativeEvent, task });
                              }}
                              className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--text-muted)] opacity-0 transition group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Calm Utility Footer */}
      <div className="border-t border-[var(--border-subtle)] p-2.5">
        <button
          type="button"
          onClick={() => openSettings()}
          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{t('sidebar.settings')}</span>
          </span>
          <span className="flex items-center gap-1.5">
            {!wsConnected && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
            )}
            <Kbd>{settingsKey}</Kbd>
          </span>
        </button>
      </div>

      {menuState && (
        <ContextMenu
          x={menuState.x}
          y={menuState.y}
          openingEvent={menuState.openingEvent}
          items={contextMenuItems}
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
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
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
          const id = pendingDeleteTask.id;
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
    </aside>
  );
}
