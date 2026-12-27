import type { Project, TaskSummary } from '@orkeva/shared';
import { Archive, FolderInput, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from '../components/ui/ActionButton';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { ContextMenu, anchoredContextMenuOpening, dismissContextMenu, type AnchoredContextMenuOpening, type ContextMenuItem, type ContextMenuOpening } from '../components/ui/ContextMenu';
import { Dialog, ownsDialogFocus } from '../components/ui/Dialog';
import { topDialogFor } from '../components/ui/dialog-layer';
import { restoreVisibleFocus } from '../components/ui/focus-visibility';
import type { useInlineRename } from '../components/ui/InlineRename';
import { projectPresentationOptions } from '../features/projects/project-presentation';
import { ProjectListFeedback } from '../features/projects/ProjectListFeedback';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { confirmTaskMove, useTaskStore } from '../stores/taskStore';
import { sameTaskRecord, taskContainsUpdate, taskRecordKey } from '../stores/task-update-acknowledgement';
import { useI18n, type TranslationKey } from '../subsystems/i18n';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { MoveDestinationAction } from './MoveDestinationAction';
import { sidebarTargetNames } from './sidebar-target-names';

type Surface = 'sidebar' | 'titlebar';
type Opening = ContextMenuOpening | AnchoredContextMenuOpening;
export type TaskActionOrigin = {
  surface: Surface;
  /** Live navigation ownership may be temporarily suppressed by an inspector. */
  available?: () => boolean;
  rename: (task: TaskSummary, opener: HTMLElement | null) => void;
  fallbackFocus: () => HTMLElement | null;
};
type Owner = { task: TaskSummary; origin: TaskActionOrigin; opening: Opening; visit: number };
type Confirmation = { kind: 'move' | 'delete'; owner: Owner; retired?: true };

function currentRecord(task: TaskSummary, includeArchived = false) {
  const state = useTaskStore.getState();
  return state.tasks.find(candidate => !candidate.archived && sameTaskRecord(candidate, task)) ??
    (includeArchived ? state.archivedTasks.find(candidate => sameTaskRecord(candidate, task)) : undefined);
}

const taskActionScope = (surface: Surface) => 'task-actions-' + surface;

/** The shared overlays sit outside the Sidebar's React focus-capture subtree.
 * Preserve its layout handoff only for the actual captured Sidebar origin. */
export function isSidebarTaskActionsFocus(element: Element | null): boolean {
  return Boolean(element?.closest('[role="menu"][id^="task-actions-sidebar-"]') ||
    ownsDialogFocus(taskActionScope('sidebar'), element));
}

/** Real project labels use the same shortest distinguishing paths as the
 * project chooser. Include the real null destination in the shared naming
 * pass to reserve its literal label, without displaying it as a project. */
export function moveProjectLabels(projects: readonly Project[],
  t: (key: TranslationKey, params?: Record<string, string | number>) => string): string[] {
  const titles = projectPresentationOptions(projects).map(({ project, pathLabel }) =>
    pathLabel ? project.name + ' · ' + pathLabel : project.name);
  return sidebarTargetNames([...titles, t('sidebar.unassigned')], 'project', t).slice(0, titles.length);
}

function ownsSurface(owner: Owner): boolean {
  if (owner.origin.surface !== 'titlebar') return useLayoutStore.getState().sidebarOpen && (owner.origin.available?.() ?? true);
  const route = useLayoutStore.getState().route;
  const graph = useGraphStore.getState();
  return route.kind === 'task' && route.taskId === owner.task.id &&
    graph.getTaskVisit() === owner.visit && graph.taskReadStatus === 'ready' && !!graph.activeTask && sameTaskRecord(graph.activeTask, owner.task);
}

function currentOwner(owner: Owner) {
  return ownsSurface(owner) ? currentRecord(owner.task) : undefined;
}

/** Both entry points use the same acknowledged field and exact record. */
export function beginOwnedTaskRename(rename: ReturnType<typeof useInlineRename>, key: string, task: TaskSummary, opener: HTMLElement | null) {
  const read = () => currentRecord(task, true)?.title;
  rename.begin(key, opener, read, async title => {
    const receipt = await useTaskStore.getState().updateTask(task.id, { title }, task);
    return sameTaskRecord(receipt, task) && taskContainsUpdate(receipt, { title }) && read() === title;
  });
}

/** A late receipt may leave its own current task but never a different task
 * or a new incarnation with the same id. The task's project may have changed. */
export function leaveOwnedTask(task: TaskSummary, projectId: string | null) {
  const route = useLayoutStore.getState().route;
  const graph = useGraphStore.getState();
  const state = useTaskStore.getState();
  const live = state.tasks.find(candidate => candidate.id === task.id) ?? state.archivedTasks.find(candidate => candidate.id === task.id);
  if (route.kind !== 'task' || route.taskId !== task.id ||
      graph.activeTask && !sameTaskRecord(graph.activeTask, task) || live && !sameTaskRecord(live, task)) return;
  graph.clearActiveTask();
  useLayoutStore.getState().setRoute({ kind: 'new_task', projectId });
}

type TaskActions = {
  menuId: string;
  isOpen: (task: TaskSummary, surface: Surface) => boolean;
  pending: (task: TaskSummary) => boolean;
  openMenu: (task: TaskSummary, opening: Opening, origin: TaskActionOrigin) => void;
  toggleMenu: (task: TaskSummary, opening: AnchoredContextMenuOpening, origin: TaskActionOrigin) => void;
  dismissFrom: (surface: Surface) => void;
  archive: (task: TaskSummary) => Promise<void>;
};
const Context = createContext<TaskActions | null>(null);
export function useTaskActions() {
  const value = useContext(Context);
  if (!value) throw new Error('TaskActionsProvider is missing');
  return value;
}

/** Shared native trigger, tooltip, ARIA state and action menu for every task
 * surface. Context-menu key/right click also enter the same controller. */
export function TaskActionsButton({ task, origin, ariaLabel, contextual = false }: {
  task: TaskSummary; origin: TaskActionOrigin; ariaLabel: string; contextual?: boolean;
}) {
  const { t } = useI18n();
  const actions = useTaskActions();
  const open = actions.isOpen(task, origin.surface);
  return <IconButton data-active-task-actions={origin.surface === 'titlebar' ? '' : undefined} size="xs" visibility={contextual ? 'contextual' : undefined} touchTarget={contextual ? undefined : 'comfortable'}
    className="shrink-0" variant={contextual ? undefined : 'plain'} label={t('sidebar.taskActions')}
    aria-label={ariaLabel} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? actions.menuId : undefined}
    icon={<MoreHorizontal className="h-3.5 w-3.5" />}
    onClick={event => {
      event.stopPropagation();
      actions.toggleMenu(task, anchoredContextMenuOpening(event.nativeEvent, event.currentTarget), origin);
    }} />;
}

/** One owner for all task menus, dialogs and leases. The controller stays
 * mounted even while Sidebar is hidden or the active route changes. */
export function TaskActionsProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const notify = useNotificationStore(s => s.notify);
  const tasks = useTaskStore(s => s.tasks);
  const projects = useProjectStore(s => s.projects);
  const route = useLayoutStore(s => s.route);
  const sidebarOpen = useLayoutStore(s => s.sidebarOpen);
  const activeTask = useGraphStore(s => s.activeTask);
  const taskReadStatus = useGraphStore(s => s.taskReadStatus);
  const visit = useGraphStore(s => s.getTaskVisit());
  const menuIdentity = useId();
  const [menu, setMenu] = useState<Owner | null>(null);
  // The single menu's ID carries its actual opening surface, not the current
  // route/visibility. The active trigger's aria-controls references this ID.
  const menuId = taskActionScope(menu?.origin.surface ?? 'sidebar') + '-' + menuIdentity;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const lease = useRef(new Set<string>());
  const dialogOwner = useRef<Confirmation | null>(null);
  const movePanel = useRef<HTMLDivElement>(null);
  const openMenu = (task: TaskSummary, opening: Opening, origin: TaskActionOrigin) => {
    const owner = { task, opening, origin, visit: useGraphStore.getState().getTaskVisit() };
    if (currentOwner(owner)) setMenu(owner);
  };
  const dismissFrom = useCallback((surface: Surface) => {
    setMenu(current => current?.origin.surface === surface ? null : current);
    const opening = dialogOwner.current;
    if (opening?.owner.origin.surface === surface) {
      dialogOwner.current = null;
      setConfirmation(current => current === opening ? null : current);
    }
  }, []);
  const toggleMenu = (task: TaskSummary, opening: AnchoredContextMenuOpening, origin: TaskActionOrigin) => {
    if (menu?.opening.anchor === opening.anchor) {
      restoreVisibleFocus(opening.anchor);
      setMenu(current => current?.opening.anchor === opening.anchor ? null : current);
      return;
    }
    openMenu(task, opening, origin);
  };
  const closeConfirmation = (expected: Confirmation) => {
    if (dialogOwner.current !== expected) return;
    dialogOwner.current = null;
    setConfirmation(current => current === expected ? null : current);
  };
  const requestConfirmation = (kind: Confirmation['kind'], owner: Owner) => {
    if (!currentOwner(owner) || lease.current.has(taskRecordKey(owner.task)) || dialogOwner.current) return;
    const next = { kind, owner };
    dialogOwner.current = next;
    setConfirmation(next);
  };

  // Revoke transient surfaces before presenting a stale record to the user.
  // A confirmed dispatch keeps only its exact task lease, not its old opening.
  useLayoutEffect(() => {
    if (!sidebarOpen) dismissFrom('sidebar');
    if (menu && !currentOwner(menu)) {
      setMenu(current => dismissContextMenu(current, menu));
    }
    if (confirmation && !ownsSurface(confirmation.owner)) closeConfirmation(confirmation);
    else if (confirmation && !currentOwner(confirmation.owner)) {
      if (confirmation.kind === 'delete') closeConfirmation(confirmation);
      else if (!confirmation.retired && dialogOwner.current === confirmation) {
        // A still-visible Move chooser explains that its captured task
        // became unavailable, but permanently retires this opening. No
        // later read can turn the explanation back into actionable choices.
        const retired = { ...confirmation, retired: true as const };
        dialogOwner.current = retired;
        setConfirmation(current => current === confirmation ? retired : current);
        const panel = movePanel.current, doc = panel?.ownerDocument;
        if (panel && doc?.hasFocus() && doc.activeElement === doc.body && topDialogFor(doc)?.panel.contains(panel)) {
          restoreVisibleFocus(panel);
        }
      }
    }
  }, [menu, confirmation, tasks, route, activeTask, taskReadStatus, visit, sidebarOpen, dismissFrom]);

  const begin = (task: TaskSummary) => {
    const current = currentRecord(task), key = taskRecordKey(task);
    if (!current || lease.current.has(key)) return undefined;
    lease.current.add(key);
    setBusy(state => new Set([...state, key]));
    return current;
  };
  const finish = (task: TaskSummary) => {
    const key = taskRecordKey(task);
    lease.current.delete(key);
    setBusy(previous => { const next = new Set(previous); next.delete(key); return next; });
  };
  const error = (err: unknown, fallback: string) => notify(err instanceof Error ? err.message : fallback, { kind: 'error', announce: true });
  const archive = async (task: TaskSummary) => {
    const current = begin(task);
    if (!current) return;
    try {
      const archived = await useTaskStore.getState().updateTask(current.id, { archived: true }, current);
      if (!sameTaskRecord(archived, current) || !archived.archived) return;
      notify(t('sidebar.archivedNotice', { title: archived.title }), { kind: 'info' });
      leaveOwnedTask(current, archived.projectId);
    } catch (err) { error(err, t('sidebar.archive')); }
    finally { finish(current); }
  };
  const pin = async (owner: Owner, desired: boolean) => {
    if (!currentOwner(owner)) return;
    const current = begin(owner.task);
    if (!current) return;
    try { await useTaskStore.getState().updateTask(current.id, { pinned: desired }, current); }
    catch (err) { error(err, t(desired ? 'sidebar.pin' : 'sidebar.unpin')); }
    finally { finish(current); }
  };
  const performMove = async (opening: Confirmation, destination: Project | null) => {
    if (dialogOwner.current !== opening || opening.kind !== 'move' || opening.retired || !currentOwner(opening.owner)) return;
    const task = begin(opening.owner.task);
    if (!task) return;
    closeConfirmation(opening);
    try {
      const result = confirmTaskMove(await useTaskStore.getState().moveTask(task, destination), task, destination);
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
        const graph = useGraphStore.getState(), liveRoute = useLayoutStore.getState().route;
        if (result.kind === 'accepted' && graph.activeTask && sameTaskRecord(graph.activeTask, result.task) &&
            liveRoute.kind === 'task' && liveRoute.taskId === result.task.id) {
          void graph.syncActiveTaskSilently();
        }
        // A moved row can disappear from the compact list. Restore only a
        // lost opener, never replace focus the user placed on another control.
        const opener = opening.owner.opening.returnFocus;
        if (result.kind === 'accepted' && opener) requestAnimationFrame(() => {
          const doc = opener.ownerDocument;
          if (!opener.isConnected && doc.hasFocus() && doc.activeElement === doc.body) {
            const active = useGraphStore.getState().activeTask;
            if (active && sameTaskRecord(active, task) && useLayoutStore.getState().route.kind === 'task') {
              restoreVisibleFocus(doc.querySelector<HTMLElement>('[data-active-task-actions]'), opening.owner.origin.fallbackFocus());
            }
          }
        });
      }
    } finally { finish(task); }
  };
  const performDelete = async (opening: Confirmation) => {
    if (dialogOwner.current !== opening || opening.kind !== 'delete' || !currentOwner(opening.owner)) return;
    const task = begin(opening.owner.task);
    if (!task) return;
    closeConfirmation(opening);
    try {
      await useTaskStore.getState().deleteTask(task.id, task);
      leaveOwnedTask(task, null);
      notify(t('common.delete'), { kind: 'info' });
    } catch (err) { error(err, t('common.delete')); }
    finally { finish(task); }
  };

  const liveMenu = menu && currentOwner(menu);
  const menuItems: ContextMenuItem[] = menu && liveMenu ? (() => {
    const unavailable = busy.has(taskRecordKey(liveMenu));
    return [
      { id: 'pin', label: t(liveMenu.pinned ? 'sidebar.unpin' : 'sidebar.pin'), disabled: unavailable,
        icon: liveMenu.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />,
        onSelect: () => void pin(menu, !liveMenu.pinned) },
      { id: 'rename', label: t('common.rename'), icon: <Pencil className="h-3.5 w-3.5" />, disabled: unavailable,
        onSelect: () => { const task = currentOwner(menu); if (task && !lease.current.has(taskRecordKey(task))) menu.origin.rename(task, menu.opening.returnFocus ?? null); } },
      { id: 'move', label: t('sidebar.moveToProject'), icon: <FolderInput className="h-3.5 w-3.5" />, disabled: unavailable,
        onSelect: () => requestConfirmation('move', menu) },
      { id: 'archive', label: t('sidebar.archive'), icon: <Archive className="h-3.5 w-3.5" />, disabled: unavailable,
        onSelect: () => { if (currentOwner(menu)) void archive(menu.task); } },
      { id: 'delete', label: t('common.delete'), icon: <Trash2 className="h-3.5 w-3.5" />, disabled: unavailable,
        danger: true, dividerAbove: true, onSelect: () => requestConfirmation('delete', menu) },
    ];
  })() : [];
  const liveConfirmation = confirmation && !confirmation.retired && currentOwner(confirmation.owner);
  const moveSurface = confirmation?.kind === 'move' && ownsSurface(confirmation.owner);
  const targets = moveProjectLabels(projects, t);
  return <Context.Provider value={{
    menuId, pending: task => busy.has(taskRecordKey(task)),
    isOpen: (task, surface) => !!(menu?.opening.anchor && menu.origin.surface === surface && sameTaskRecord(menu.task, task)),
    openMenu, toggleMenu, dismissFrom, archive,
  }}>
    {children}
    {menu && liveMenu && <ContextMenu {...menu.opening} id={menuId}
      returnFocusFallback={menu.origin.fallbackFocus()} dismissOnScroll
      label={t('sidebar.taskActions') + ': ' + liveMenu.title} items={menuItems}
      onClose={() => setMenu(current => dismissContextMenu(current, menu))} />}
    {confirmation && moveSurface && <Dialog open
      onClose={() => closeConfirmation(confirmation)} returnFocus={confirmation.owner.opening.returnFocus}
      resolveExitFocus={() => confirmation.retired && ownsSurface(confirmation.owner) ? confirmation.owner.origin.fallbackFocus() : null}
      focusScopeName={taskActionScope(confirmation.owner.origin.surface)}
      title={t('sidebar.moveToProject')} description={liveConfirmation ? liveConfirmation.title : confirmation.owner.task.title} maxWidthClass="max-w-[380px]">
      <div ref={movePanel} tabIndex={-1} data-dialog-initial-focus className="space-y-1.5 max-h-[min(65dvh,calc(100dvh-10rem))] overflow-y-auto p-4 outline-none">
        {liveConfirmation ? <>
          <ProjectListFeedback focusAfterRetry={() => movePanel.current?.focus({ preventScroll: true })} />
          {projects.map((project, index) => <MoveDestinationAction key={JSON.stringify([project.id, project.createdAt, project.repoPath])}
            projectId={project.id} currentProjectId={liveConfirmation.projectId} label={targets[index]!}
            onSelect={() => void performMove(confirmation, project)} />)}
          <MoveDestinationAction projectId={null} currentProjectId={liveConfirmation.projectId} label={t('sidebar.unassigned')}
            onSelect={() => void performMove(confirmation, null)} />
        </> : <p role="alert" className="text-ui-12px text-[var(--text-muted)]">{t('sidebar.moveTaskUnavailable')}</p>}
      </div>
    </Dialog>}
    {confirmation && liveConfirmation && confirmation.kind === 'delete' && <ConfirmDialog open
      title={t('sidebar.deleteTaskTitle')} description={liveConfirmation.title + '\n' + t('sidebar.deleteTaskDesc')}
      confirmLabel={t('common.delete')} cancelLabel={t('common.cancel')} danger returnFocus={confirmation.owner.opening.returnFocus}
      focusScopeName={taskActionScope(confirmation.owner.origin.surface)} onClose={() => closeConfirmation(confirmation)} onConfirm={() => void performDelete(confirmation)} />}
  </Context.Provider>;
}
