import { create } from 'zustand';

export type SettingsSectionId =
  | 'general'
  | 'providers'
  | 'pricing'
  | 'network'
  | 'canvas'
  | 'keybindings'
  | 'mcp'
  | 'storage';

export type MainRoute =
  | { kind: 'new_task'; projectId: string | null }
  | { kind: 'task'; taskId: string }
  | { kind: 'project'; projectId: string };

const STORAGE_KEY = 'orkeva.desktop.layout.v2';

interface PersistedLayout {
  sidebarOpen: boolean;
  sidebarWidth: number;
  assistantOpen: boolean;
  assistantDocked: boolean;
  assistantWidth: number;
}

function loadLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
      return {
        sidebarOpen: parsed.sidebarOpen ?? true,
        sidebarWidth: Math.max(216, Math.min(340, parsed.sidebarWidth ?? 252)),
        assistantOpen: parsed.assistantOpen ?? false,
        assistantDocked: parsed.assistantDocked ?? false,
        assistantWidth: Math.max(320, Math.min(480, parsed.assistantWidth ?? 360)),
      };
    }
  } catch {
    // ignore
  }
  return {
    sidebarOpen: true,
    sidebarWidth: 252,
    assistantOpen: false,
    assistantDocked: false,
    assistantWidth: 360,
  };
}

function saveLayout(state: PersistedLayout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

interface LayoutState extends PersistedLayout {
  route: MainRoute;
  settingsOpen: boolean;
  settingsSection: SettingsSectionId;
  commandPaletteOpen: boolean;
  newProjectOpen: boolean;
  changesDrawerOpen: boolean;
  filePreview: { projectId: string; path: string } | null;

  setRoute: (route: MainRoute) => void;
  openSettings: (section?: SettingsSectionId) => void;
  setSettingsSection: (section: SettingsSectionId) => void;
  closeSettings: () => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setAssistantOpen: (open: boolean) => void;
  toggleAssistant: () => void;
  setAssistantDocked: (docked: boolean) => void;
  setAssistantWidth: (width: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setNewProjectOpen: (open: boolean) => void;
  setChangesDrawerOpen: (open: boolean) => void;
  setFilePreview: (file: { projectId: string; path: string } | null) => void;
}

const initial = loadLayout();

export const useLayoutStore = create<LayoutState>((set) => ({
  ...initial,
  route: { kind: 'new_task', projectId: null },
  settingsOpen: false,
  settingsSection: 'general',
  commandPaletteOpen: false,
  newProjectOpen: false,
  changesDrawerOpen: false,
  filePreview: null,

  setRoute: (route) => set({ route, changesDrawerOpen: false }),

  openSettings: (section) =>
    set((s) => ({
      settingsOpen: true,
      settingsSection: section ?? s.settingsSection,
    })),

  setSettingsSection: (settingsSection) => set({ settingsSection }),
  closeSettings: () => set({ settingsOpen: false }),

  toggleSidebar: () =>
    set((s) => {
      const next = { ...s, sidebarOpen: !s.sidebarOpen };
      saveLayout(next);
      return { sidebarOpen: next.sidebarOpen };
    }),

  setSidebarWidth: (width) =>
    set((s) => {
      const clamped = Math.max(216, Math.min(340, Math.round(width)));
      saveLayout({ ...s, sidebarWidth: clamped });
      return { sidebarWidth: clamped };
    }),

  setAssistantOpen: (assistantOpen) =>
    set((s) => {
      saveLayout({ ...s, assistantOpen });
      return { assistantOpen };
    }),

  toggleAssistant: () =>
    set((s) => {
      const assistantOpen = !s.assistantOpen;
      saveLayout({ ...s, assistantOpen });
      return { assistantOpen };
    }),

  setAssistantDocked: (assistantDocked) =>
    set((s) => {
      saveLayout({ ...s, assistantDocked });
      return { assistantDocked };
    }),

  setAssistantWidth: (width) =>
    set((s) => {
      const clamped = Math.max(320, Math.min(480, Math.round(width)));
      saveLayout({ ...s, assistantWidth: clamped });
      return { assistantWidth: clamped };
    }),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setNewProjectOpen: (newProjectOpen) => set({ newProjectOpen }),
  setChangesDrawerOpen: (changesDrawerOpen) => set({ changesDrawerOpen }),
  setFilePreview: (filePreview) => set({ filePreview }),
}));
