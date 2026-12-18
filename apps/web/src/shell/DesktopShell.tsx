import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { hasOpenDialogs, hasOpenPopovers } from '../components/ui/Dialog';
import { VerticalResizeHandle } from '../components/ui/SplitPane';
import { editorCurrent, requireEditor, sameEditorOwner, useEditorOrigin, type EditorOrigin } from '../features/canvas/editorOrigin';
import { createGraphBootstrapTransport } from '../services/graphBootstrapTransport';
import { LiveCanvas } from '../features/canvas/LiveCanvas';
import { ChangesDrawer } from '../features/changes/ChangesDrawer';
import { AssistantDrawer } from '../features/chat/AssistantDrawer';
import { ConversationFeed } from '../features/chat/ConversationFeed';
import { NewTaskWelcome } from '../features/chat/NewTaskWelcome';
import { FilePreviewModal } from '../features/projects/FilePreviewModal';
import { NewProjectModal } from '../features/projects/NewProjectModal';
import { ProjectHome } from '../features/projects/ProjectHome';
import { SettingsView } from '../features/settings/SettingsView';
import { apiClient } from '../services/api-client';
import { hasLocalSession, takeResumeTask } from '../services/local-session';
import { wsClient } from '../services/ws-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useProviderStore } from '../stores/providerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import {
  getEffectiveCombo,
  KEYBINDING_DEFINITIONS,
  matchesKeyEvent,
} from '../subsystems/keybindings/registry';
import { NotificationCenter } from '../subsystems/notifications/NotificationCenter';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { useThemeSynchronizer } from '../subsystems/theme';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';
import { VerifiedTaskSurface } from './VerifiedTaskSurface';

/** Explicit local-development experiment only. The normal desktop uses the legacy path. */
export function DesktopShell({ verifiedCanvas = false }: { verifiedCanvas?: boolean } = {}) {
  useThemeSynchronizer();
  const { t } = useI18n();
  const origin = useEditorOrigin();
  const canvasSync = useGraphStore(s => s.canvasSync);
  const lease = useGraphStore(s => s.canvasLease);
  const retryCanvas = useGraphStore(s => s.retryCanvas);

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const assistantDockedRatio = useLayoutStore((s) => s.assistantDockedRatio);
  const route = useLayoutStore((s) => s.route);
  const setChangesDrawerOpen = useLayoutStore((s) => s.setChangesDrawerOpen);
  const mainRef = useRef<HTMLElement>(null);
  const [startupReady, setStartupReady] = useState(false);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<{ taskId: string; id: string; title: string; origin: EditorOrigin } | null>(null);

  const adjustSidebarWidth = useLayoutStore((s) => s.adjustSidebarWidth);
  const adjustAssistantDockedRatio = useLayoutStore((s) => s.adjustAssistantDockedRatio);
  const resetAssistantDockedRatio = useLayoutStore((s) => s.resetAssistantDockedRatio);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const toggleAssistant = useLayoutStore((s) => s.toggleAssistant);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const setCommandPaletteOpen = useLayoutStore((s) => s.setCommandPaletteOpen);
  const openSettings = useLayoutStore((s) => s.openSettings);
  const closeSettings = useLayoutStore((s) => s.closeSettings);

  const loadProjects = useProjectStore((s) => s.loadProjects);
  const loadTasks = useTaskStore((s) => s.loadTasks);
  const upsertTaskFromEvent = useTaskStore((s) => s.upsertTaskFromEvent);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadProviders = useProviderStore((s) => s.loadProviders);
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);

  const applyEvent = useGraphStore((s) => s.applyEvent);
  const openTask = useGraphStore((s) => s.openTask);
  const syncActiveTaskSilently = useGraphStore((s) => s.syncActiveTaskSilently);
  const setWsConnected = useGraphStore((s) => s.setWsConnected);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeTask = useGraphStore((s) => s.activeTask);
  const graph = useGraphStore((s) => s.graph);
  const forceCanvasTaskId = useGraphStore((s) => s.forceCanvasTaskId);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const pushUndoEntry = useGraphStore((s) => s.pushUndoEntry);
  const undoCanvas = useGraphStore((s) => s.undoCanvas);
  const redoCanvas = useGraphStore((s) => s.redoCanvas);
  const notify = useNotificationStore((s) => s.notify);

  // WS is deliberately scoped to the active task. Keep the other sidebar
  // summaries current via authenticated reads, not cross-task broadcasts.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible' || !hasLocalSession()) return;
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

  useEffect(() => {
    if (activeTask) upsertTaskFromEvent(activeTask);
  }, [activeTask, upsertTaskFromEvent]);

  useEffect(() => {
    let cancelled = false;
    const startupRoute = useLayoutStore.getState().route;
    // The model catalog must not delay selecting the startup project or task.
    void loadProviders();
    void (async () => {
      const [projects, tasks] = await Promise.all([loadProjects(), loadTasks(), loadSettings()]);

      if (cancelled) return;
      const settings = useSettingsStore.getState().settings;
      if (settings) {
        setFollowActive(settings.canvas.autoFollowActive);
      }

      const resumeId = takeResumeTask();
      // Do not replace navigation the user made while these reads were pending.
      if (useLayoutStore.getState().route === startupRoute && startupRoute.kind === 'new_task') {
        const initial = resumeId
          ? tasks.find((task) => task.id === resumeId)
          : settings?.appearance.startupBehavior === 'last_task' ? tasks[0] : undefined;
        if (initial) {
          setRoute({ kind: 'task', taskId: initial.id });
          void openTask(initial.id);
        } else if (projects[0]) {
          setRoute({ kind: 'new_task', projectId: projects[0].id });
        }
      }
      // Only mount an editable new-task draft after any automatic navigation.
      setStartupReady(true);
    })();

    const scoped = verifiedCanvas ? createGraphBootstrapTransport({
      onState: state => {
        if (!scoped) return;
        if (state.phase !== 'trusted') setPendingDeleteNode(null);
        useGraphStore.getState().acceptCanvas(scoped, state);
      },
    }) : null;
    const unbind = scoped ? useGraphStore.getState().bindCanvas(scoped) : undefined;
    const offRoute = scoped ? useLayoutStore.subscribe((next, prev) => {
      if (prev.route.kind === 'task' && next.route.kind !== 'task') scoped.openTask(null);
    }) : undefined;
    const socket = scoped ?? wsClient;
    socket.connect();
    let hadConnectedOnce = false;
    let wasDisconnected = false;
    const offStatus = socket.onStatus((ok) => {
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
    const offEvent = socket.onEvent((event) => {
      if (event.type === 'task.updated') upsertTaskFromEvent(event.task);
      applyEvent(event);
    });

    return () => {
      cancelled = true;
      offStatus();
      offEvent();
      offRoute?.();
      if (scoped) { scoped.dispose(); unbind?.(); }
      else wsClient.disconnect();
    };
  }, [
    verifiedCanvas,
    applyEvent,
    loadProjects,
    loadProviders,
    loadSettings,
    loadTasks,
    openTask,
    setFollowActive,
    setRoute,
    setWsConnected,
    syncActiveTaskSilently,
    upsertTaskFromEvent,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      const modalBlocked = hasOpenDialogs() || hasOpenPopovers() || useLayoutStore.getState().changesDrawerOpen;

      // Canvas Undo / Redo (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y)
      if (!isTyping && !modalBlocked && useLayoutStore.getState().route.kind === 'task' && editorCurrent(origin)) {
        const mod = e.ctrlKey || e.metaKey;
        const keyLower = e.key.toLowerCase();
        if (mod && keyLower === 'z' && !e.shiftKey) {
          e.preventDefault();
          void undoCanvas()
            .then((label) => {
              if (label) notify(t('canvas.undone', { label }), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Undo failed', { kind: 'error' }),
            );
          return;
        }
        if ((mod && e.shiftKey && keyLower === 'z') || (mod && keyLower === 'y')) {
          e.preventDefault();
          void redoCanvas()
            .then((label) => {
              if (label) notify(t('canvas.redone', { label }), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Redo failed', { kind: 'error' }),
            );
          return;
        }
      }

      for (const def of KEYBINDING_DEFINITIONS) {
        if (isTyping && !def.allowWhileTyping) continue;
        const combo = getEffectiveCombo(def.id, keybindings);
        if (!matchesKeyEvent(e, combo)) continue;

        switch (def.id) {
          case 'commandPalette':
            e.preventDefault();
            setCommandPaletteOpen(!useLayoutStore.getState().commandPaletteOpen);
            return;
          case 'toggleSidebar':
            if (modalBlocked) return;
            e.preventDefault();
            toggleSidebar();
            return;
          case 'toggleAssistant':
            if (modalBlocked) return;
            if (useLayoutStore.getState().route.kind === 'task') {
              e.preventDefault();
              toggleAssistant();
            }
            return;
          case 'newTask':
            if (modalBlocked) return;
            e.preventDefault();
            clearActiveTask();
            setRoute({
              kind: 'new_task',
              projectId: useProjectStore.getState().projects[0]?.id ?? null,
            });
            return;
          case 'openSettings':
            e.preventDefault();
            if (useLayoutStore.getState().settingsOpen) closeSettings();
            else openSettings();
            return;
          case 'autoLayout':
            if (modalBlocked || !editorCurrent(origin)) return;
            if (useLayoutStore.getState().route.kind === 'task') {
              e.preventDefault();
              void runAutoLayout(true);
            }
            return;
          case 'deleteEdge':
            if (modalBlocked || useLayoutStore.getState().route.kind !== 'task') return;
            if (selectedEdgeId && activeTaskId && editorCurrent(origin, { edge: selectedEdgeId })) {
              e.preventDefault();
              const edge = graph?.edges.find((x) => x.id === selectedEdgeId);
              const edgeId = selectedEdgeId;
              void apiClient
                .deleteEdge(activeTaskId, edgeId)
                .then(() => {
                  if (!sameEditorOwner(origin)) return;
                  if (edge) {
                    let restoredId: string | null = null;
                    pushUndoEntry({
                      label: t('canvas.cutEdge'),
                      undo: async () => {
                        requireEditor(origin, { node: edge.source }, { node: edge.target });
                        const res = await apiClient.createEdge(
                          activeTaskId,
                          edge.source,
                          edge.target,
                          edge.payloadMode,
                          edge.edgeKind,
                        );
                        restoredId = res.edge.id;
                      },
                      redo: async () => {
                        if (!restoredId) return;
                        requireEditor(origin, { edge: restoredId });
                        await apiClient.deleteEdge(activeTaskId, restoredId);
                      },
                    });
                  }
                  selectEdge(null);
                  notify(t('canvas.edgeDisconnected'));
                })
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Failed to cut edge', { kind: 'error' }),
                );
            } else if (selectedNodeId && activeTaskId) {
              const targetNode = graph?.nodes.find((n) => n.id === selectedNodeId);
              if (targetNode && targetNode.type !== 'goal' && editorCurrent(origin, { node: targetNode.id })) {
                e.preventDefault();
                setPendingDeleteNode({
                  taskId: activeTaskId,
                  id: targetNode.id,
                  title: targetNode.title, origin,
                });
              }
            }
            return;
          case 'closeOverlay':
            if (hasOpenDialogs() || hasOpenPopovers()) return;
            if (useLayoutStore.getState().changesDrawerOpen) {
              e.preventDefault();
              setChangesDrawerOpen(false);
              return;
            }
            selectNode(null);
            selectEdge(null);
            if (!useLayoutStore.getState().assistantDocked && useLayoutStore.getState().assistantOpen) {
              setAssistantOpen(false);
            }
            return;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    origin, activeTaskId,
    clearActiveTask,
    closeSettings,
    graph,
    keybindings,
    notify,
    openSettings,
    pushUndoEntry,
    redoCanvas,
    runAutoLayout,
    selectEdge,
    selectNode,
    selectedEdgeId,
    selectedNodeId,
    setAssistantOpen,
    setCommandPaletteOpen,
    setRoute,
    t,
    toggleAssistant,
    toggleSidebar,
    undoCanvas,
  ]);

  const pendingCanvas = verifiedCanvas && route.kind === 'task' &&
    (canvasSync?.phase !== 'trusted' || canvasSync.taskId !== route.taskId);
  const lastGraph = (canvasSync?.phase === 'pending' || canvasSync?.phase === 'retry') &&
    route.kind === 'task' && canvasSync.taskId === route.taskId ? canvasSync.lastTrusted?.graph : null;
  const warmCanvas = canvasSync?.phase === 'pending' && canvasSync.stage === 'snapshot' &&
    canvasSync.lastTrusted !== null && lease?.visit === canvasSync.visit &&
    route.kind === 'task' && route.taskId === canvasSync.taskId;
  const status = pendingCanvas ? (
    <div role="status" data-canvas-sync={canvasSync?.phase ?? 'pending'} className="flex items-center gap-3 p-3 text-sm text-[var(--text-muted)]">
      {canvasSync?.phase === 'retry' ? t('canvas.syncUnavailable') : t('canvas.syncPending')}
      {canvasSync?.phase === 'retry' && <button type="button" className="underline" onClick={retryCanvas}>{t('canvas.syncRetry')}</button>}
      {lastGraph && !assistantOpen && <button type="button" className="underline" onClick={() => setAssistantOpen(true)}>{t('canvas.syncOpenChat')}</button>}
    </div>
  ) : null;
  // Retain the same surface for an already admitted gesture or composer draft
  // only across a warm refresh. Its graph data is display-only until verified.
  const useCanvasPane = pendingCanvas
    ? Boolean(lastGraph?.nodes.length || ((lastGraph || warmCanvas) && forceCanvasTaskId === activeTaskId))
    : Boolean(graph?.nodes.length || (activeTaskId && forceCanvasTaskId === activeTaskId));
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {sidebarOpen && (
        <>
          <Sidebar />
          <VerticalResizeHandle onResize={(dx) => adjustSidebarWidth(dx)} />
        </>
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar />

        <main ref={mainRef} className="relative flex min-h-0 flex-1 overflow-hidden">
          {route.kind === 'new_task' && (startupReady ? (
            <NewTaskWelcome key={route.projectId ?? 'none'} initialProjectId={route.projectId} />
          ) : (
            <div role="status" className="m-auto text-sm text-[var(--text-muted)]">
              {t('composer.loadingWorkspace')}
            </div>
          ))}

          {route.kind === 'project' && <ProjectHome projectId={route.projectId} />}

          {route.kind === 'task' && verifiedCanvas && (
            <VerifiedTaskSurface
              key={route.taskId + ':' + (canvasSync && canvasSync.phase !== 'idle' ? canvasSync.visit : 'starting')}
              showCanvas={useCanvasPane}
              canvas={(!pendingCanvas || warmCanvas) ? <LiveCanvas key={lease ? lease.visit + ':' + lease.generation : 'empty'} /> : null}
              status={status}
            />
          )}
          {route.kind === 'task' && !verifiedCanvas && (
            !useCanvasPane ? (
              <div className="h-full min-w-0 flex-1 overflow-hidden"><ConversationFeed standalone /></div>
            ) : (
              <>
                <div className="relative min-w-0 flex-1 overflow-hidden">
                  <LiveCanvas />
                  {assistantOpen && !assistantDocked && (
                    <div className="orkeva-panel-in absolute top-3 right-0 bottom-[58px] z-30 w-[364px] max-w-[calc(100%-16px)] overflow-hidden rounded-l-2xl border-y border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
                      <AssistantDrawer />
                    </div>
                  )}
                </div>

                {assistantOpen && assistantDocked && (
                  <>
                    <VerticalResizeHandle
                      onResize={(dx) => {
                        const totalW = mainRef.current?.clientWidth ?? window.innerWidth;
                        adjustAssistantDockedRatio(-dx, totalW);
                      }}
                      onDoubleClick={resetAssistantDockedRatio}
                    />
                    <div
                      style={{
                        width: `${
                          Math.round(
                            (Number.isFinite(assistantDockedRatio) ? assistantDockedRatio : 0.5) *
                              1000,
                          ) / 10
                        }%`,
                      }}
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
      <CommandPalette />
      <NewProjectModal />
      <ChangesDrawer />
      <FilePreviewModal />
      <NotificationCenter />

      <ConfirmDialog
        open={Boolean(pendingDeleteNode && editorCurrent(pendingDeleteNode.origin, { node: pendingDeleteNode.id }))}
        title={t('canvas.deleteNode')}
        description={pendingDeleteNode?.title ?? ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteNode(null)}
        onConfirm={() => {
          if (!pendingDeleteNode) return;
          const target = pendingDeleteNode;
          setPendingDeleteNode(null);
          if (!editorCurrent(target.origin, { node: target.id })) return;
          void apiClient
            .deleteNode(target.taskId, target.id)
            .then(() => {
              if (!sameEditorOwner(target.origin)) return;
              selectNode(null);
              notify(t('canvas.nodeDeleted', { title: target.title }));
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete node', { kind: 'error' }),
            );
        }}
      />
    </div>
  );
}
