import { create } from 'zustand';
import type { Project } from '@orkeva/shared';
import { apiClient, type WorkspaceFolderSelection } from '../services/api-client';

export type FolderNote = 'unavailable' | 'busy' | 'error';

type ScopedRegistration = { owner: symbol; onCreated(project: Project): void };
type RegistrationContext = { returnFocus?: HTMLElement | null; scope?: ScopedRegistration };
type Registration = RegistrationContext & { id: number };
type ProjectRegistration =
  | (Registration & { state: 'picking' })
  | (Registration & { state: 'ready'; initialPath: string; folderNote: FolderNote | null });

interface ProjectRegistrationState {
  request: ProjectRegistration | null;
  start(context?: RegistrationContext): boolean;
  dismiss(id?: number): void;
  dismissScope(owner: symbol): void;
  chooseFolder(): Promise<WorkspaceFolderSelection>;
}

/** The browser verifies only the path shape; the Orkeva host verifies the directory. */
export function isAbsoluteProjectPath(input: string): boolean {
  const value = input.trim();
  return !value.includes('\0') && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\[^\\/]+[\\/][^\\/]+/.test(value));
}

function activeAnchor() {
  if (typeof document === 'undefined') return null;
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

function restoreAfterPicker(anchor: HTMLElement | null | undefined, stillCurrent: () => boolean) {
  if (!anchor?.isConnected) return;
  const owner = anchor.ownerDocument;
  owner.defaultView?.requestAnimationFrame(() => {
    if (!anchor.isConnected || !stillCurrent()) return;
    const active = owner.activeElement;
    if (!active || active === owner.body || active === owner.documentElement) anchor.focus({ preventScroll: true });
  });
}

/** One native session lock for every entry point, including a retry inside the fallback form. */
export function createProjectRegistrationStore(select = apiClient.selectWorkspaceFolder) {
  let generation = 0;
  let pickerRunning = false;
  return create<ProjectRegistrationState>((set, get) => ({
    request: null,
    async chooseFolder() {
      if (pickerRunning) return { status: 'busy' };
      pickerRunning = true;
      try {
        const result = await select();
        if (result?.status === 'selected') {
          return typeof result.path === 'string' && isAbsoluteProjectPath(result.path) ? result : { status: 'error' };
        }
        if (result?.status === 'cancelled' || result?.status === 'unavailable' || result?.status === 'busy' || result?.status === 'error') {
          return result;
        }
        return { status: 'error' };
      } catch {
        return { status: 'error' };
      } finally {
        pickerRunning = false;
      }
    },
    start(context = {}) {
      if (pickerRunning || get().request) return false;
      const id = ++generation;
      const request = { ...context, id, returnFocus: context.returnFocus ?? activeAnchor() };
      set({ request: { ...request, state: 'picking' } });
      void get().chooseFolder().then(result => {
        if (get().request?.id !== id) return;
        if (result.status === 'cancelled' || result.status === 'busy') {
          set({ request: null });
          restoreAfterPicker(request.returnFocus, () => generation === id && !get().request);
          return;
        }
        set({ request: {
          ...request,
          state: 'ready',
          initialPath: result.status === 'selected' ? result.path : '',
          folderNote: result.status === 'selected' ? null : result.status,
        } });
      });
      return true;
    },
    dismiss(id) {
      if (id !== undefined && get().request?.id !== id) return;
      generation += 1;
      if (get().request) set({ request: null });
    },
    dismissScope(owner) {
      const request = get().request;
      if (request?.scope?.owner === owner) get().dismiss(request.id);
    },
  }));
}

export const useProjectRegistrationStore = createProjectRegistrationStore();
