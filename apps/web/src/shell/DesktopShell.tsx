import { useEffect } from 'react';
import { hasOpenDialogs } from '../components/ui/Dialog';
import { VerticalResizeHandle } from '../components/ui/SplitPane';
import { LiveCanvas } from '../features/canvas/LiveCanvas';
import { ChangesDrawer } from '../features/changes/ChangesDrawer';
import { AssistantDrawer } from '../features/chat/AssistantDrawer';
import { NewTaskWelcome } from '../features/chat/NewTaskWelcome';
import { FilePreviewModal } from '../features/projects/FilePreviewModal';
import { NewProjectModal } from '../features/projects/NewProjectModal';
import { ProjectHome } from '../features/projects/ProjectHome';
import { SettingsView } from '../features/settings/SettingsView';
import { apiClient } from '../services/api-client';
import { wsClient } from '../services/ws-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useProviderStore } from '../stores/providerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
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

export function DesktopShell() {
  useThemeSynchronizer();

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const assistantWidth = useLayoutStore((s) => s.assistantWidth);
  const route = useLayoutStore((s) => s.route);

  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth);
  const setAssistantWidth = useLayoutStore((s) => s.setAssistantWidth);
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
  const setWsConnected = useGraphStore((s) => s.setWsConnected);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const notify = useNotificationStore((s) => s.notify);

  useEffect(() => {
    void (async () => {
      const [projects, tasks] = await Promise.all([
        loadProjects(),
        loadTasks(),
        loadSettings(),
        loadProviders(),
      ]);

      const settings = useSettingsStore.getState().settings;
      if (settings) {
        setFollowActive(settings.canvas.autoFollowActive);
      }

      if (
        settings?.appearance.startupBehavior === 'last_task' &&
        tasks[0] &&
        useLayoutStore.getState().route.kind === 'new_task'
      ) {
        setRoute({ kind: 'task', taskId: tasks[0].id });
        void openTask(tasks[0].id);
      } else if (projects[0] && useLayoutStore.getState().route.kind === 'new_task') {
        setRoute({ kind: 'new_task', projectId: projects[0].id });
      }
    })();

    wsClient.connect();
    const offStatus = wsClient.onStatus((ok) => setWsConnected(ok));
    const offEvent = wsClient.onEvent((event) => {
      if (event.type === 'task.updated') upsertTaskFromEvent(event.task);
      applyEvent(event);
    });

    return () => {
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
    setRoute,
    setWsConnected,
    upsertTaskFromEvent,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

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
            e.preventDefault();
            toggleSidebar();
            return;
          case 'toggleAssistant':
            if (useLayoutStore.getState().route.kind === 'task') {
              e.preventDefault();
              toggleAssistant();
            }
            return;
          case 'newTask':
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
            if (useLayoutStore.getState().route.kind === 'task') {
              e.preventDefault();
              void runAutoLayout(true);
            }
            return;
          case 'deleteEdge':
            if (selectedEdgeId && activeTaskId) {
              e.preventDefault();
              void apiClient.deleteEdge(activeTaskId, selectedEdgeId);
              selectEdge(null);
              notify('已断开选中连线');
            }
            return;
          case 'closeOverlay':
            if (hasOpenDialogs()) return;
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
    activeTaskId,
    clearActiveTask,
    closeSettings,
    keybindings,
    notify,
    openSettings,
    runAutoLayout,
    selectEdge,
    selectNode,
    selectedEdgeId,
    setAssistantOpen,
    setCommandPaletteOpen,
    setRoute,
    toggleAssistant,
    toggleSidebar,
  ]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {sidebarOpen && (
        <>
          <Sidebar />
          <VerticalResizeHandle onResize={(dx) => setSidebarWidth(sidebarWidth + dx)} />
        </>
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar />

        <main className="relative flex min-h-0 flex-1 overflow-hidden">
          {route.kind === 'new_task' && <NewTaskWelcome initialProjectId={route.projectId} />}

          {route.kind === 'project' && <ProjectHome projectId={route.projectId} />}

          {route.kind === 'task' && (
            <>
              {assistantOpen && assistantDocked && (
                <>
                  <div style={{ width: assistantWidth }} className="h-full shrink-0 overflow-hidden">
                    <AssistantDrawer />
                  </div>
                  <VerticalResizeHandle onResize={(dx) => setAssistantWidth(assistantWidth + dx)} />
                </>
              )}

              <div className="relative min-w-0 flex-1 overflow-hidden">
                <LiveCanvas />
                {assistantOpen && !assistantDocked && (
                  <div
                    style={{ width: assistantWidth }}
                    className="orkeva-panel-in absolute top-3 bottom-3 left-3 z-30 max-w-[calc(100%-24px)] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                  >
                    <AssistantDrawer />
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      <SettingsView />
      <CommandPalette />
      <NewProjectModal />
      <ChangesDrawer />
      <FilePreviewModal />
      <NotificationCenter />
    </div>
  );
}
