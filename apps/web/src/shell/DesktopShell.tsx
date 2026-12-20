import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { hasOpenDialogs, hasOpenPopovers } from '../components/ui/Dialog';
import { VerticalResizeHandle } from '../components/ui/SplitPane';
import { LiveCanvas } from '../features/canvas/LiveCanvas';
import { ChangesDrawer } from '../features/changes/ChangesDrawer';
import { AssistantDrawer } from '../features/chat/AssistantDrawer';
import { ConversationFeed } from '../features/chat/ConversationFeed';
import { NewTaskWelcome } from '../features/chat/NewTaskWelcome';
import { FilePreviewModal } from '../features/projects/FilePreviewModal';
import { NewProjectModal } from '../features/projects/NewProjectModal';
import { ProjectSettingsDialog } from '../features/projects/ProjectSettingsDialog';
import { SettingsView } from '../features/settings/SettingsView';
import { apiClient } from '../services/api-client';
import { wsClient } from '../services/ws-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useProviderStore } from '../stores/providerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { cutEdgeWithUndo } from '../features/canvas/cut-edge-with-undo';
import { MultiTapDetector } from '../subsystems/keybindings/multi-tap';
import { canonicalCombo, hasHigherTapBinding, mouseChordTokens } from '../subsystems/keybindings/registry';
import { getActiveScopes, matchesAnyBinding, resolveKeybinding, resolveSequence, type ResolvedKeybinding } from '../subsystems/keybindings/resolve';
import { getHeldKeyTokens, startHeldKeyTracking } from '../subsystems/keybindings/reveal';
import { NotificationCenter } from '../subsystems/notifications/NotificationCenter';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { useThemeSynchronizer } from '../subsystems/theme';
import { SearchEverywhere } from './SearchEverywhere';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';

export function DesktopShell() {
  useThemeSynchronizer();
  const { t, locale } = useI18n();

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const assistantDockedRatio = useLayoutStore((s) => s.assistantDockedRatio);
  const route = useLayoutStore((s) => s.route);
  const setChangesDrawerOpen = useLayoutStore((s) => s.setChangesDrawerOpen);
  const mainRef = useRef<HTMLElement>(null);
  const [startupReady, setStartupReady] = useState(false);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<{ taskId: string; id: string; title: string } | null>(null);

  const adjustSidebarWidth = useLayoutStore((s) => s.adjustSidebarWidth);
  const adjustAssistantDockedRatio = useLayoutStore((s) => s.adjustAssistantDockedRatio);
  const resetAssistantDockedRatio = useLayoutStore((s) => s.resetAssistantDockedRatio);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const toggleAssistant = useLayoutStore((s) => s.toggleAssistant);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const setSearchEverywhereOpen = useLayoutStore((s) => s.setSearchEverywhereOpen);
  const openSettings = useLayoutStore((s) => s.openSettings);
  const closeSettings = useLayoutStore((s) => s.closeSettings);

  const loadProjects = useProjectStore((s) => s.loadProjects);
  const loadTasks = useTaskStore((s) => s.loadTasks);
  const upsertTaskFromEvent = useTaskStore((s) => s.upsertTaskFromEvent);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadProviders = useProviderStore((s) => s.loadProviders);
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);
  const tapIntervalMs = useSettingsStore((s) => s.settings?.keybindingTapIntervalMs ?? 400);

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
  const undoCanvas = useGraphStore((s) => s.undoCanvas);
  const redoCanvas = useGraphStore((s) => s.redoCanvas);
  const notify = useNotificationStore((s) => s.notify);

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

  useEffect(() => {
    if (activeTask) upsertTaskFromEvent(activeTask);
  }, [activeTask, upsertTaskFromEvent]);

  useEffect(() => {
    let cancelled = false;
    const startupRoute = useLayoutStore.getState().route;
    // The model catalog must not delay selecting the startup project or task.
    void loadProviders();
    void (async () => {
      const [, tasks] = await Promise.all([loadProjects(), loadTasks(), loadSettings()]);

      if (cancelled) return;
      const settings = useSettingsStore.getState().settings;
      if (settings) {
        setFollowActive(settings.canvas.autoFollowActive);
      }

      // Do not replace navigation the user made while these reads were pending.
      if (useLayoutStore.getState().route === startupRoute && startupRoute.kind === 'new_task') {
        const initial = settings?.appearance.startupBehavior === 'last_task' ? tasks[0] : undefined;
        if (initial) {
          setRoute({ kind: 'task', taskId: initial.id });
          void openTask(initial.id);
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
      if (event.type === 'task.updated') upsertTaskFromEvent(event.task);
      applyEvent(event);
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
    openTask,
    setFollowActive,
    setRoute,
    setWsConnected,
    syncActiveTaskSilently,
    upsertTaskFromEvent,
  ]);

  useEffect(() => {
    startHeldKeyTracking();
    const dispatchResolved = (
      resolved: ResolvedKeybinding,
      layout: ReturnType<typeof useLayoutStore.getState>,
      modalBlocked: boolean,
      previewOwnsFocus: boolean,
      e?: KeyboardEvent,
    ) => {
      switch (resolved.definition.id) {
        case 'searchEverywhere':
          e?.preventDefault();
          setSearchEverywhereOpen(!useLayoutStore.getState().searchEverywhereOpen);
          return;
        case 'toggleSidebar':
          if (modalBlocked) return;
          e?.preventDefault();
          toggleSidebar();
          return;
        case 'toggleAssistant':
          if (modalBlocked) return;
          if (layout.route.kind === 'task') {
            e?.preventDefault();
            toggleAssistant();
          }
          return;
        case 'newTask':
          if (modalBlocked) return;
          e?.preventDefault();
          clearActiveTask();
          setRoute({
            kind: 'new_task',
            projectId: null,
          });
          return;
        case 'openSettings':
          e?.preventDefault();
          if (useLayoutStore.getState().settingsOpen) closeSettings();
          else openSettings();
          return;
        case 'autoLayout':
          if (previewOwnsFocus) return;
          if (modalBlocked) return;
          if (layout.route.kind === 'task') {
            e?.preventDefault();
            void runAutoLayout(true);
          }
          return;
        case 'deleteEdge':
          if (previewOwnsFocus) return;
          if (modalBlocked || layout.route.kind !== 'task') return;
          if (selectedEdgeId && activeTaskId) {
            e?.preventDefault();
            const edge = graph?.edges.find((x) => x.id === selectedEdgeId);
            const edgeId = selectedEdgeId;
            void cutEdgeWithUndo(activeTaskId, edgeId, edge ? { ...edge } : null, t('canvas.cutEdge'), locale === 'zh-CN')
              .then(() => {
                selectEdge(null);
                notify(t('canvas.edgeDisconnected'));
              })
              .catch((err) =>
                notify(err instanceof Error ? err.message : 'Failed to cut edge', { kind: 'error' }),
              );
          } else if (selectedNodeId && activeTaskId) {
            const targetNode = graph?.nodes.find((n) => n.id === selectedNodeId);
            if (targetNode && targetNode.type !== 'goal') {
              e?.preventDefault();
              setPendingDeleteNode({
                taskId: activeTaskId,
                id: targetNode.id,
                title: targetNode.title,
              });
            }
          }
          return;
        case 'closeOverlay':
          if (hasOpenDialogs() || hasOpenPopovers()) return;
          if (useLayoutStore.getState().changesDrawerOpen) {
            e?.preventDefault();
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
    };

    // Timed multi-tap gestures (e.g. Triple F when a higher tap count is configured)
    // fire after the burst interval instead of on a keydown.
    let pendingSequence: string[] = [];
    const dispatchGesture = (gestureCombo: string) => {
      pendingSequence = [];
      const layout = useLayoutStore.getState();
      const modalBlocked = hasOpenDialogs() || hasOpenPopovers() || layout.changesDrawerOpen;
      const activeEl = document.activeElement as HTMLElement | null;
      const isTyping =
        activeEl?.tagName === 'INPUT' ||
        activeEl?.tagName === 'TEXTAREA' ||
        Boolean(activeEl?.isContentEditable);
      const settingsOpen = layout.settingsOpen;
      const resolved = resolveKeybinding({
        activeScopes: getActiveScopes({ settingsOpen, routeKind: layout.route.kind }),
        heldTokens: [],
        gesture: gestureCombo,
        overrides: keybindings,
        isTyping,
        modalBlocked: !settingsOpen && modalBlocked,
      });
      if (resolved) dispatchResolved(resolved, layout, modalBlocked, false);
    };

    const multiTap = new MultiTapDetector({
      intervalMs: tapIntervalMs,
      shouldWaitForMore: (keyToken, count) => hasHigherTapBinding(keyToken, count, keybindings),
      onGesture: (gestureCombo) => dispatchGesture(gestureCombo),
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      // IME composition keydowns must never trigger shortcuts or gestures.
      if (e.isComposing || e.key === 'Process') return;
      const gesture = multiTap.handleKeyDown(e, Date.now());
      if (gesture) pendingSequence = [];
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      const layout = useLayoutStore.getState();
      const modalBlocked = hasOpenDialogs() || hasOpenPopovers() || layout.changesDrawerOpen;
      // Controls in a read-only canvas preview own focus, not the real graph.
      // Keep other shortcuts (in particular Escape) and native keys available.
      const previewOwnsFocus = target instanceof Element && target.closest('[data-canvas-read-only-preview]') !== null;

      // Canvas Undo / Redo (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y)
      if (!isTyping && !modalBlocked && !previewOwnsFocus && layout.route.kind === 'task') {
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

      const heldTokens = getHeldKeyTokens();
      if (heldTokens.length === 0 && !gesture) return;

      const settingsOpen = layout.settingsOpen;
      const activeScopes = getActiveScopes({ settingsOpen, routeKind: layout.route.kind });
      // The settings dialog dismisses itself; other modals yield only to explicit commands.
      const modalBlockedForResolve = !settingsOpen && modalBlocked;

      // Multi-step key sequences (e.g. Ctrl+K then Ctrl+S) take precedence while in progress.
      if (!gesture && heldTokens.length > 0) {
        const stepCombo = canonicalCombo(heldTokens.join('+'));
        if (pendingSequence.length > 0 && stepCombo === 'Escape') {
          pendingSequence = [];
          e.preventDefault();
          return;
        }
        const sequence = resolveSequence({
          activeScopes,
          stepCombo,
          pendingSteps: pendingSequence,
          overrides: keybindings,
          isTyping,
          modalBlocked: modalBlockedForResolve,
        });
        if (sequence?.kind === 'pending') {
          pendingSequence = sequence.steps;
          e.preventDefault();
          return;
        }
        if (sequence?.kind === 'fired') {
          pendingSequence = [];
          e.preventDefault();
          dispatchResolved(
            { definition: sequence.definition, combo: sequence.combo },
            layout,
            modalBlocked,
            previewOwnsFocus,
            e,
          );
          return;
        }
        pendingSequence = [];
      }

      const resolved = resolveKeybinding({
        activeScopes,
        heldTokens,
        gesture,
        overrides: keybindings,
        isTyping,
        modalBlocked: modalBlockedForResolve,
      });

      if (!resolved) {
        // Swallow combos the app owns but has disabled in this context (e.g. while typing
        // or while settings is open) so they do not trigger browser-level defaults.
        if (!isTyping && matchesAnyBinding(heldTokens, keybindings)) e.preventDefault();
        return;
      }

      dispatchResolved(resolved, layout, modalBlocked, previewOwnsFocus, e);
    };

    // Mouse bindings (standalone or with Ctrl/Shift/Alt) and mouse sequence steps.
    let suppressContextMenu = false;
    const onMouseDown = (e: MouseEvent) => {
      const tokens = mouseChordTokens(e.button, e);
      if (!tokens) return;
      const layout = useLayoutStore.getState();
      const modalBlocked = hasOpenDialogs() || hasOpenPopovers() || layout.changesDrawerOpen;
      const settingsOpen = layout.settingsOpen;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.isContentEditable);
      const previewOwnsFocus =
        target instanceof Element && target.closest('[data-canvas-read-only-preview]') !== null;
      const activeScopes = getActiveScopes({ settingsOpen, routeKind: layout.route.kind });
      const modalBlockedForResolve = !settingsOpen && modalBlocked;
      const stepCombo = canonicalCombo(tokens.join('+'));

      const sequence = resolveSequence({
        activeScopes,
        stepCombo,
        pendingSteps: pendingSequence,
        overrides: keybindings,
        isTyping,
        modalBlocked: modalBlockedForResolve,
      });
      if (sequence?.kind === 'pending') {
        pendingSequence = sequence.steps;
        e.preventDefault();
        return;
      }
      if (sequence?.kind === 'fired') {
        pendingSequence = [];
        e.preventDefault();
        if (tokens.includes('Mouse:Right')) suppressContextMenu = true;
        dispatchResolved(
          { definition: sequence.definition, combo: sequence.combo },
          layout,
          modalBlocked,
          previewOwnsFocus,
        );
        return;
      }
      pendingSequence = [];

      const resolved = resolveKeybinding({
        activeScopes,
        heldTokens: tokens,
        overrides: keybindings,
        isTyping,
        modalBlocked: modalBlockedForResolve,
      });
      if (!resolved) return;
      if (e.cancelable) e.preventDefault();
      if (tokens.includes('Mouse:Right')) suppressContextMenu = true;
      dispatchResolved(resolved, layout, modalBlocked, previewOwnsFocus);
    };
    const onBlurClear = () => {
      pendingSequence = [];
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!suppressContextMenu) return;
      suppressContextMenu = false;
      e.preventDefault();
    };
    const clearSuppress = () => {
      suppressContextMenu = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('mouseup', clearSuppress);
    window.addEventListener('blur', onBlurClear);
    return () => {
      multiTap.reset();
      pendingSequence = [];
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('mouseup', clearSuppress);
      window.removeEventListener('blur', onBlurClear);
    };
  }, [
    activeTaskId,
    clearActiveTask,
    closeSettings,
    graph,
    keybindings,
    notify,
    openSettings,
    locale,
    redoCanvas,
    runAutoLayout,
    selectEdge,
    selectNode,
    selectedEdgeId,
    selectedNodeId,
    setAssistantOpen,
    setSearchEverywhereOpen,
    setRoute,
    tapIntervalMs,
    t,
    toggleAssistant,
    toggleSidebar,
    undoCanvas,
  ]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {sidebarOpen && (
        <>
          <Sidebar />
          <VerticalResizeHandle onResize={(dx) => adjustSidebarWidth(dx)} />
        </>
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {route.kind !== 'new_task' && <TitleBar />}

        <main ref={mainRef} className="relative flex min-h-0 flex-1 overflow-hidden">
          {route.kind === 'new_task' && (startupReady ? (
            <NewTaskWelcome key={route.projectId ?? 'none'} initialProjectId={route.projectId} />
          ) : (
            <div role="status" className="m-auto text-sm text-[var(--text-muted)]">
              {t('composer.loadingWorkspace')}
            </div>
          ))}

          {route.kind === 'task' && (
            !((graph && graph.nodes.length > 0) || (activeTaskId && forceCanvasTaskId === activeTaskId)) ? (
              <div className="h-full min-w-0 flex-1 overflow-hidden">
                <ConversationFeed standalone />
              </div>
            ) : (
              <>
                <div className="relative min-w-0 flex-1 overflow-hidden">
                  <LiveCanvas floatingAssistant={assistantOpen && !assistantDocked ? (
                    <div className="orkeva-panel-in absolute top-3 right-0 bottom-[58px] z-30 w-[364px] max-w-[calc(100%-16px)] overflow-hidden rounded-l-2xl border-y border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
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
      <SearchEverywhere />
      <NewProjectModal />
      <ProjectSettingsDialog />
      <ChangesDrawer />
      <FilePreviewModal />
      <NotificationCenter />

      <ConfirmDialog
        open={Boolean(pendingDeleteNode)}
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
          void apiClient
            .deleteNode(target.taskId, target.id)
            .then(() => {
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
