import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { restoreVisibleFocus } from '../components/ui/focus-visibility';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { VerticalResizeHandle } from '../components/ui/SplitPane';
import { LiveCanvas } from '../features/canvas/LiveCanvas';
import { canConfirmNodeDelete, type PendingNodeDelete } from '../features/canvas/delete-selection';
import { confirmNodeDelete } from '../features/canvas/node-delete-actions';
import { ChangesDrawer } from '../features/changes/ChangesDrawer';
import { AssistantDrawer } from '../features/chat/AssistantDrawer';
import { clearAssistantViewHandoffs, settleAssistantFocus } from '../features/chat/assistant-view';
import { TaskDetailFeedback } from '../features/tasks/TaskReadFeedback';
import { TaskInstanceConflictNotice } from '../features/chat/TaskInstanceConflictNotice';
import { ConversationFeed } from '../features/chat/ConversationFeed';
import { NewTaskWelcome } from '../features/chat/NewTaskWelcome';
import { FilePreviewModal } from '../features/projects/FilePreviewModal';
import { NewProjectModal } from '../features/projects/NewProjectModal';
import { FileChooserHost } from '../subsystems/file-chooser/FileChooserHost';
import { ProjectSettingsDialog } from '../features/projects/ProjectSettingsDialog';
import { SettingsView } from '../features/settings/SettingsView';
import { wsClient } from '../services/ws-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useProviderStore } from '../stores/providerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { lastVisitedTask, rememberTaskVisit } from '../stores/last-task-visit';
import { sameTaskRecord } from '../stores/task-update-acknowledgement';
import { useI18n } from '../subsystems/i18n';
import { NotificationCenter } from '../subsystems/notifications/NotificationCenter';
import { useThemeSynchronizer } from '../subsystems/theme';
import { SearchEverywhere } from './SearchEverywhere';
import { Sidebar } from './Sidebar';
import { SidebarReveal } from './SidebarReveal';
import { useWorkbenchShortcuts } from './workbench-shortcuts';
import { useShortcutPending } from '../subsystems/keybindings/browser-host';
import { ShortcutKeycap } from '../components/ui/ShortcutHint';
import { TitleBar } from './TitleBar';
import { isSidebarTaskActionsFocus, TaskActionsProvider } from './TaskActions';
import { dockedChatPercent, sidebarSize } from '../stores/layout-sizing';
import './workbench-width.css';

export function DesktopShell() {
  useThemeSynchronizer();
  const { t, locale } = useI18n();

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const assistantDockedRatio = useLayoutStore((s) => s.assistantDockedRatio);
  const route = useLayoutStore((s) => s.route);
  const welcomeVisit = useLayoutStore(s => s.welcomeVisit);
  const mainRef = useRef<HTMLElement>(null);
  const sidebarFrameRef = useRef<HTMLDivElement>(null);
  const lastSidebarFocus = useRef<EventTarget | null>(null);
  const sidebarFocusHandoff = useRef<{ open: boolean; from: HTMLElement } | null>(null);
  // Capture only focus that the reversible layout transition will remove.
  // React's focus capture also observes Sidebar-owned portals; focus held by
  // another surface (e.g. the composer when Ctrl+B is pressed) must stay put.
  useLayoutEffect(() => useLayoutStore.subscribe((state, previous) => {
    if (state.sidebarOpen === previous.sidebarOpen) return;
    const frame = sidebarFrameRef.current;
    const active = frame?.ownerDocument.activeElement;
    const affected = active instanceof HTMLElement && (state.sidebarOpen
      ? active.hasAttribute('data-sidebar-reveal')
      : frame?.contains(active) || lastSidebarFocus.current === active || isSidebarTaskActionsFocus(active));
    sidebarFocusHandoff.current = affected ? { open: state.sidebarOpen, from: active } : null;
  }), []);
  useLayoutEffect(() => {
    const handoff = sidebarFocusHandoff.current;
    sidebarFocusHandoff.current = null;
    const frame = sidebarFrameRef.current, doc = frame?.ownerDocument;
    if (!handoff || handoff.open !== sidebarOpen || !doc?.hasFocus()) return;
    // Neither a late receipt nor a later unrelated focus move authorizes a
    // focus jump. The removed control (or its native body fallback) is ours.
    if (doc.activeElement !== doc.body && doc.activeElement !== handoff.from) return;
    const destination = sidebarOpen ? frame?.querySelector<HTMLElement>('[data-sidebar-collapse]')
      : doc.querySelector<HTMLElement>('[data-sidebar-reveal]');
    restoreVisibleFocus(destination, mainRef.current);
  }, [sidebarOpen]);
  const [startupReady, setStartupReady] = useState(false);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<PendingNodeDelete | null>(null);
  // Two mutually exclusive interaction surfaces only while a viewport
  // inspector actually overlaps the ordinary sidebar. No persisted layout
  // preference or graph selection is changed by this temporary view switch.
  const [overlapScope, setOverlapScope] = useState<string | null>(null);
  const [shownNavigationScope, setShownNavigationScope] = useState<string | null>(null);
  const navigationRevealed = overlapScope !== null && shownNavigationScope === overlapScope;
  const priorSidebarOpen = useRef(sidebarOpen);
  const revealOnOverlap = useRef(false);
  useLayoutEffect(() => {
    if (sidebarOpen !== priorSidebarOpen.current) {
      priorSidebarOpen.current = sidebarOpen;
      // The permanent Expand Sidebar action really opens navigation.
      // With details selected, its first overlapping layout must honor
      // that explicit choice instead of immediately masking the list.
      const selection = useGraphStore.getState();
      revealOnOverlap.current = sidebarOpen && (selection.selectedNodeId !== null || selection.selectedEdgeId !== null);
    }
    if (!overlapScope || !sidebarOpen) setShownNavigationScope(null);
    else if (revealOnOverlap.current) {
      revealOnOverlap.current = false;
      setShownNavigationScope(overlapScope);
    }
  }, [overlapScope, sidebarOpen]);
  useLayoutEffect(() => useGraphStore.subscribe((state, previous) => {
    if (state.loadingTask || state.activeTaskId !== previous.activeTaskId ||
        state.activeTask?.createdAt !== previous.activeTask?.createdAt ||
        state.selectedNodeId !== previous.selectedNodeId || state.selectedEdgeId !== previous.selectedEdgeId ||
        state.graph?.id !== previous.graph?.id || state.graph?.createdAt !== previous.graph?.createdAt) {
      revealOnOverlap.current = false;
      setShownNavigationScope(null);
    }
  }), []);


  const adjustSidebarWidth = useLayoutStore((s) => s.adjustSidebarWidth);
  const adjustAssistantDockedRatio = useLayoutStore((s) => s.adjustAssistantDockedRatio);
  const setAssistantDockedPercent = useLayoutStore((s) => s.setAssistantDockedPercent);
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth);
  const chatPercent = Math.round(assistantDockedRatio * 1000) / 10;

  const loadProjects = useProjectStore((s) => s.loadProjects);
  const loadTasks = useTaskStore((s) => s.loadTasks);
  const upsertTaskFromEvent = useTaskStore((s) => s.upsertTaskFromEvent);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadProviders = useProviderStore((s) => s.loadProviders);

  const applyEvent = useGraphStore((s) => s.applyEvent);
  const resumeTask = useGraphStore((s) => s.resumeTask);
  const syncActiveTaskSilently = useGraphStore((s) => s.syncActiveTaskSilently);
  const setWsConnected = useGraphStore((s) => s.setWsConnected);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeTask = useGraphStore((s) => s.activeTask);
  const taskReadStatus = useGraphStore(s => s.taskReadStatus);
  const activeSummary = useTaskStore(s => s.tasks.find(task => task.id === activeTaskId) ??
    s.archivedTasks.find(task => task.id === activeTaskId));
  const graph = useGraphStore((s) => s.graph);
  const forceCanvasTaskId = useGraphStore((s) => s.forceCanvasTaskId);
  const liveDelete = useGraphStore(s => pendingDeleteNode && canConfirmNodeDelete(route, s, pendingDeleteNode) ? pendingDeleteNode : null);
  useEffect(() => { if (pendingDeleteNode && !liveDelete) setPendingDeleteNode(null); }, [pendingDeleteNode, liveDelete]);

  const viewedId = activeTask?.id, viewedCreatedAt = activeTask?.createdAt;
  // All selection paths meet here, but loading, failed and off-route details
  // are not visits. A rename, project move or background refresh isn't one either.
  useLayoutEffect(() => {
    if (route.kind === 'task' && route.taskId === viewedId && viewedCreatedAt !== undefined && taskReadStatus === 'ready') {
      rememberTaskVisit({ id: viewedId, createdAt: viewedCreatedAt });
    }
  }, [route, viewedId, viewedCreatedAt, taskReadStatus]);

  // WS is scoped to the active task; periodic reads refresh the other summaries.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (!useGraphStore.getState().wsConnected || useTaskStore.getState().loading) return;
      void loadTasks();
    };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadTasks]);

  // List refreshes and WS receipts both enter the same incarnation transition
  // before a later UI event can act on the superseded active record.
  useLayoutEffect(() => useTaskStore.subscribe(state => {
    const workspace = useGraphStore.getState();
    const summary = state.tasks.find(task => task.id === workspace.activeTaskId) ??
      state.archivedTasks.find(task => task.id === workspace.activeTaskId);
    if (summary) {
      workspace.applyEvent({ type: 'task.updated', timestamp: summary.updatedAt, task: summary });
    }
  }), []);

  useEffect(() => {
    if (!activeTask) return;
    // The task list and the active graph have one metadata authority. HTTP
    // receipts must update the active title even without a live socket.
    if (activeSummary && (activeSummary.createdAt > activeTask.createdAt ||
        sameTaskRecord(activeSummary, activeTask) && activeSummary.updatedAt >= activeTask.updatedAt)) {
      if (activeSummary !== activeTask) applyEvent({ type: 'task.updated', timestamp: activeSummary.updatedAt, task: activeSummary });
    } else upsertTaskFromEvent(activeTask);
  }, [activeTask, activeSummary, applyEvent, upsertTaskFromEvent]);

  useEffect(() => {
    let cancelled = false;
    const startupRoute = useLayoutStore.getState().route;
    // The model catalog must not delay selecting the startup project or task.
    void loadProviders();
    void (async () => {
      await Promise.all([loadProjects(), loadTasks(), loadSettings()]);

      if (cancelled) return;
      const settings = useSettingsStore.getState().settings;
      if (settings) {
        setFollowActive(settings.canvas.autoFollowActive);
      }

      // Do not replace navigation the user made while these reads were pending.
      if (useLayoutStore.getState().route === startupRoute && startupRoute.kind === 'new_task') {
        const list = useTaskStore.getState();
        if (settings?.appearance.startupBehavior === 'last_task' && useSettingsStore.getState().readStatus === 'loaded' &&
            list.loadStatus === 'ready') {
          const initial = lastVisitedTask(list.tasks);
          if (initial) void resumeTask(initial);
        }
      }
      // Only mount an editable new-task draft after any automatic navigation.
      setStartupReady(true);
    })();

    wsClient.connect();
    let hadConnectedOnce = false;
    let wasDisconnected = false;
    const offStatus = wsClient.onStatus((ok) => {
      setWsConnected(ok);
      if (ok) {
        if (hadConnectedOnce && wasDisconnected) {
          // Silently catch up missed task & graph state after network/server reconnect
          void loadTasks();
          void syncActiveTaskSilently();
        }
        hadConnectedOnce = true;
        wasDisconnected = false;
      } else if (hadConnectedOnce) {
        wasDisconnected = true;
      }
    });
    const offEvent = wsClient.onEvent((event) => {
      if (event.type === 'task.updated') {
        const accepted = upsertTaskFromEvent(event.task);
        if (accepted) applyEvent({ ...event, task: accepted });
      } else applyEvent(event);
    });

    return () => {
      cancelled = true;
      offStatus();
      offEvent();
      wsClient.disconnect();
    };
  }, [
    applyEvent,
    loadProjects,
    loadProviders,
    loadSettings,
    loadTasks,
    resumeTask,
    setFollowActive,
    setWsConnected,
    syncActiveTaskSilently,
    upsertTaskFromEvent,
  ]);

  useWorkbenchShortcuts(t, locale, setPendingDeleteNode);
  useLayoutEffect(() => { settleAssistantFocus(mainRef.current); }, [assistantOpen, assistantDocked, route, activeTaskId, forceCanvasTaskId]);
  useLayoutEffect(() => clearAssistantViewHandoffs, []);

  return (
    <TaskActionsProvider>
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      <div id="workbench-sidebar" ref={sidebarFrameRef} hidden={!sidebarOpen} inert={!sidebarOpen || undefined}
        aria-hidden={!sidebarOpen || undefined} className="orkeva-sidebar-frame shrink-0"
        style={{ width: sidebarWidth, display: sidebarOpen ? undefined : 'none' }}
        onFocusCapture={event => { lastSidebarFocus.current = event.target; }}>
        {/* Collapse is a reversible layout change, not the lifetime of the
            task/project editor, expansion tree, or pending action receipts. */}
        <Sidebar visible={sidebarOpen} detailsNavigation={overlapScope ? { revealed: navigationRevealed, onToggle: () => setShownNavigationScope(scope => scope === overlapScope ? null : overlapScope) } : undefined} />
      </div>
      {sidebarOpen && <VerticalResizeHandle className="orkeva-sidebar-resize"
        controls="workbench-sidebar" label={t('layout.sidebarWidth')} primarySide="left" range={sidebarSize}
        value={sidebarWidth} valueText={`${sidebarWidth} px`} onValueChange={setSidebarWidth} onResize={adjustSidebarWidth} />}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar />
        {route.kind === 'new_task' && !sidebarOpen && (
          <div className="relative z-10 flex h-[44px] shrink-0 items-center px-3">
            <SidebarReveal />
          </div>
        )}

        {route.kind === 'task' && <TaskInstanceConflictNotice />}
        {route.kind === 'task' && <TaskDetailFeedback taskId={route.taskId} background focusAfterRetry={() => mainRef.current?.focus({ preventScroll: true })} />}
        <main ref={mainRef} tabIndex={-1} className="relative flex min-h-0 flex-1 overflow-hidden">
          {route.kind === 'new_task' && (startupReady ? (
            <NewTaskWelcome key={welcomeVisit} />
          ) : (
            <div role="status" className="m-auto text-sm text-[var(--text-muted)]">
              {t('composer.loadingWorkspace')}
            </div>
          ))}

          {route.kind === 'task' && (
            activeTaskId !== route.taskId || taskReadStatus !== 'ready' ?
              <TaskDetailFeedback taskId={route.taskId} focusAfterRetry={() => mainRef.current?.focus({ preventScroll: true })} /> :
            !((graph && graph.nodes.length > 0) || (activeTaskId && forceCanvasTaskId === activeTaskId)) ? (
              <div data-shortcut-scope="assistant" className="h-full min-w-0 flex-1 overflow-hidden">
                <ConversationFeed standalone />
              </div>
            ) : (
              <>
                <div data-shortcut-scope="canvas" className="relative min-w-0 flex-1 overflow-hidden">
                  <LiveCanvas onNavigationOverlap={setOverlapScope} revealedNavigationScope={shownNavigationScope} floatingAssistant={assistantOpen && !assistantDocked ? (
                    <div data-shortcut-scope="assistant" className="orkeva-panel-in absolute top-3 right-0 bottom-[58px] z-30 w-[364px] max-w-[calc(100%-16px)] overflow-hidden rounded-l-2xl border-y border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
                      <AssistantDrawer />
                    </div>
                  ) : undefined} />
                </div>

                {assistantOpen && assistantDocked && (
                  <>
                    <VerticalResizeHandle
                      onResize={(dx) => {
                        const totalW = mainRef.current?.clientWidth ?? window.innerWidth;
                        adjustAssistantDockedRatio(-dx, totalW);
                      }}
                      controls="workbench-docked-chat" label={t('layout.chatWidth')} primarySide="right" range={dockedChatPercent}
                      value={chatPercent} valueText={`${chatPercent}%`} onValueChange={setAssistantDockedPercent}
                    />
                    <div
                      id="workbench-docked-chat" data-shortcut-scope="assistant"
                      style={{ width: `${chatPercent}%` }}
                      className="h-full shrink-0 overflow-hidden"
                    >
                      <AssistantDrawer />
                    </div>
                  </>
                )}
              </>
            )
          )}
        </main>
      </div>

      <SettingsView />
      <SearchEverywhere />
      <NewProjectModal />
      <FileChooserHost />
      <ProjectSettingsDialog />
      <ChangesDrawer />
      <FilePreviewModal />
      <NotificationCenter />
      <ShortcutContinuationHint />

      <ConfirmDialog
        open={Boolean(liveDelete)}
        title={t('canvas.deleteNode')}
        description={liveDelete ? `“${liveDelete.title}” ${t('canvas.deleteNodeDesc')}` : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteNode(null)}
        onConfirm={() => {
          if (!liveDelete) return;
          const target = liveDelete;
          setPendingDeleteNode(null);
          void confirmNodeDelete(target, t('canvas.nodeDeleted', { title: target.title }), locale === 'zh-CN');
        }}
      />
    </div>
    </TaskActionsProvider>
  );
}

function ShortcutContinuationHint() {
  const { locale } = useI18n();
  const nextShortcuts = useShortcutPending();
  if (!nextShortcuts.length) return null;
  return (
    <div role="status" className="pointer-events-none fixed right-4 bottom-4 z-[80] flex max-w-[75vw] flex-wrap items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-xs shadow-lg">
      <span>{locale === 'zh-CN' ? '后续快捷键：' : 'Next shortcut keys:'}</span>
      {nextShortcuts.map(step => <ShortcutKeycap key={step} combo={step} />)}
    </div>
  );
}
