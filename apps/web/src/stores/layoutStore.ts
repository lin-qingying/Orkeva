import { create } from 'zustand';
import { boundedPaneSize, dockedChatPercent, sidebarSize } from './layout-sizing';
import { useProjectRegistrationStore } from './projectRegistrationStore';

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
  | { kind: 'task'; taskId: string };

const STORAGE_KEY = 'orkeva.desktop.layout.v3';

export interface FilePreviewSelection {
  displayTitle?: string;
  truncated?: boolean;
  projectId: string;
  path: string;
  content?: string;
  projectCreatedAt?: number;
  history?: { taskId: string; expectedTaskCreatedAt: number; messageId: string; index: number };
}

interface PersistedLayout {
  sidebarOpen: boolean;
  sidebarWidth: number;
  assistantOpen: boolean;
  assistantDocked: boolean;
  assistantWidth: number;
  assistantDockedRatio: number;
}

function loadLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
      return {
        sidebarOpen: parsed.sidebarOpen ?? true,
        sidebarWidth: boundedPaneSize(parsed.sidebarWidth ?? sidebarSize.initial, sidebarSize),
        assistantOpen: parsed.assistantOpen ?? false,
        assistantDocked: parsed.assistantDocked ?? false,
        assistantWidth: Math.max(280, Math.min(520, parsed.assistantWidth ?? 320)),
        assistantDockedRatio: boundedPaneSize((parsed.assistantDockedRatio ?? 0.5) * 100, dockedChatPercent) / 100,
      };
    }
  } catch {
    // ignore
  }
  return {
    sidebarOpen: true,
    sidebarWidth: sidebarSize.initial,
    assistantOpen: false,
    assistantDocked: false,
    assistantWidth: 320,
    assistantDockedRatio: 0.5,
  };
}

function saveLayout(state: PersistedLayout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export type PendingSettingsNavigation =
  | { kind: 'section'; section: SettingsSectionId }
  | { kind: 'close' };

interface LayoutState extends PersistedLayout {
  route: MainRoute;
  /** Explicit navigation may retire a welcome draft; changing its selected project must not. */
  welcomeVisit: number;
  settingsOpen: boolean;
  settingsSection: SettingsSectionId;
  hasUnsavedSettingsDraft: boolean;
  pendingSettingsNav: PendingSettingsNavigation | null;
  searchEverywhereOpen: boolean;
  projectSettingsId: string | null;
  projectSettingsOpening: number;
  changesDrawerOpen: boolean;
  filePreview: FilePreviewSelection | null;

  setRoute: (route: MainRoute) => void;
  selectWelcomeProject: (projectId: string | null) => void;
  openSettings: (section?: SettingsSectionId) => void;
  setSettingsSection: (section: SettingsSectionId) => void;
  closeSettings: () => void;
  setHasUnsavedSettingsDraft: (dirty: boolean) => void;
  confirmDiscardSettingsDraft: () => void;
  cancelDiscardSettingsDraft: () => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  adjustSidebarWidth: (delta: number) => void;
  setAssistantOpen: (open: boolean) => void;
  toggleAssistant: () => void;
  setAssistantDocked: (docked: boolean) => void;
  setAssistantWidth: (width: number) => void;
  adjustAssistantWidth: (delta: number) => void;
  adjustAssistantDockedRatio: (deltaPx: number, containerWidth: number) => void;
  setAssistantDockedPercent: (value: number) => void;
  setSearchEverywhereOpen: (open: boolean) => void;
  setNewProjectOpen: (open: boolean, trigger?: HTMLElement | null) => void;
  openProjectSettings: (projectId: string) => void;
  closeProjectSettings: () => void;
  setChangesDrawerOpen: (open: boolean) => void;
  setFilePreview: (file: FilePreviewSelection | null) => void;
}

const initial = loadLayout();

export const useLayoutStore = create<LayoutState>((set, get) => ({
  ...initial,
  route: { kind: 'new_task', projectId: null },
  welcomeVisit: 0,
  settingsOpen: false,
  settingsSection: 'general',
  hasUnsavedSettingsDraft: false,
  pendingSettingsNav: null,
  searchEverywhereOpen: false,
  projectSettingsId: null,
  projectSettingsOpening: 0,
  changesDrawerOpen: false,
  filePreview: null,

  setRoute: (route) => {
    const before = get().route;
    const sameRoute = before.kind === 'new_task' && route.kind === 'new_task' ? before.projectId === route.projectId
      : before.kind === 'task' && route.kind === 'task' && before.taskId === route.taskId;
    if (!sameRoute) useProjectRegistrationStore.getState().dismiss();
    set(s => ({ route, changesDrawerOpen: false,
      welcomeVisit: s.welcomeVisit + Number(!sameRoute && route.kind === 'new_task') }));
  },
  selectWelcomeProject: (projectId) => {
    const current = get().route;
    if (current.kind !== 'new_task' || current.projectId === projectId) return;
    // Atomic route identity change invalidates old async owners and pending
    // shortcut gestures. The same welcome visit keeps its existing draft lease.
    set({ route: { kind: 'new_task', projectId } });
  },

  openSettings: (section) =>
    set((s) => {
      if (s.settingsOpen && section && section !== s.settingsSection && s.hasUnsavedSettingsDraft) {
        return { pendingSettingsNav: { kind: 'section', section } };
      }
      return {
        settingsOpen: true,
        settingsSection: section ?? s.settingsSection,
      };
    }),

  setSettingsSection: (settingsSection) =>
    set((s) => {
      if (s.hasUnsavedSettingsDraft && settingsSection !== s.settingsSection) {
        return { pendingSettingsNav: { kind: 'section', section: settingsSection } };
      }
      return { settingsSection, pendingSettingsNav: null };
    }),
  closeSettings: () =>
    set((s) => {
      if (s.hasUnsavedSettingsDraft) {
        return { pendingSettingsNav: { kind: 'close' } };
      }
      return { settingsOpen: false, pendingSettingsNav: null };
    }),
  setHasUnsavedSettingsDraft: (hasUnsavedSettingsDraft) => set({ hasUnsavedSettingsDraft }),
  confirmDiscardSettingsDraft: () =>
    set((s) => {
      const pending = s.pendingSettingsNav;
      if (pending?.kind === 'section') {
        return {
          hasUnsavedSettingsDraft: false,
          pendingSettingsNav: null,
          settingsSection: pending.section,
        };
      }
      return {
        hasUnsavedSettingsDraft: false,
        pendingSettingsNav: null,
        settingsOpen: false,
      };
    }),
  cancelDiscardSettingsDraft: () => set({ pendingSettingsNav: null }),

  toggleSidebar: () =>
    set((s) => {
      const next = { ...s, sidebarOpen: !s.sidebarOpen };
      saveLayout(next);
      return { sidebarOpen: next.sidebarOpen };
    }),

  setSidebarWidth: (width) =>
    set((s) => {
      const clamped = boundedPaneSize(Math.round(width), sidebarSize);
      saveLayout({ ...s, sidebarWidth: clamped });
      return { sidebarWidth: clamped };
    }),

  adjustSidebarWidth: (delta) =>
    set((s) => {
      const clamped = boundedPaneSize(Math.round(s.sidebarWidth + delta), sidebarSize);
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
      const assistantDockedRatio = assistantDocked ? 0.5 : s.assistantDockedRatio;
      saveLayout({ ...s, assistantDocked, assistantDockedRatio });
      return { assistantDocked, assistantDockedRatio };
    }),

  setAssistantWidth: (width) =>
    set((s) => {
      const clamped = Math.max(280, Math.min(520, Math.round(width)));
      saveLayout({ ...s, assistantWidth: clamped });
      return { assistantWidth: clamped };
    }),

  adjustAssistantWidth: (delta) =>
    set((s) => {
      const clamped = Math.max(280, Math.min(520, Math.round(s.assistantWidth + delta)));
      saveLayout({ ...s, assistantWidth: clamped });
      return { assistantWidth: clamped };
    }),

  adjustAssistantDockedRatio: (deltaPx, containerWidth) =>
    set((s) => {
      if (containerWidth <= 0) return s;
      const base = Number.isFinite(s.assistantDockedRatio) ? s.assistantDockedRatio : 0.5;
      const next = boundedPaneSize((base + deltaPx / containerWidth) * 100, dockedChatPercent) / 100;
      saveLayout({ ...s, assistantDockedRatio: next });
      return { assistantDockedRatio: next };
    }),

  setAssistantDockedPercent: (value) =>
    set((s) => {
      const assistantDockedRatio = boundedPaneSize(value, dockedChatPercent) / 100;
      saveLayout({ ...s, assistantDockedRatio });
      return { assistantDockedRatio };
    }),

  setSearchEverywhereOpen: (searchEverywhereOpen) => set({ searchEverywhereOpen }),
  setNewProjectOpen: (open, trigger) => {
    const registration = useProjectRegistrationStore.getState();
    if (open) registration.start({ returnFocus: trigger });
    else registration.dismiss();
  },
  openProjectSettings: (projectSettingsId) => set(state =>
    state.projectSettingsId === projectSettingsId ? state : {
      projectSettingsId, projectSettingsOpening: state.projectSettingsOpening + 1,
    }),
  closeProjectSettings: () => set({ projectSettingsId: null }),
  setChangesDrawerOpen: (changesDrawerOpen) => set({ changesDrawerOpen }),
  // A new opening owns its own read, even when the caller reuses the same selection object.
  setFilePreview: (filePreview) => set({ filePreview: filePreview ? { ...filePreview } : null }),
}));
