import { create } from 'zustand';
import type { Project } from '@orkeva/shared';

type ScopedRegistration = { owner: symbol; onCreated(project: Project): void };
type RegistrationContext = { returnFocus?: HTMLElement | null; scope?: ScopedRegistration };
type Registration = RegistrationContext & { id: number };
type ProjectRegistration =
  | (Registration & { state: 'picking' })
  | (Registration & { state: 'ready'; path: string });

interface ProjectRegistrationState {
  request: ProjectRegistration | null;
  start(context?: RegistrationContext): boolean;
  selectDirectory(id: number, path: string): void;
  dismiss(id?: number): void;
  dismissScope(owner: symbol): void;
}

function activeAnchor() {
  if (typeof document === 'undefined') return null;
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/** There is only one project registration flow; closing or changing route disposes it. */
export function createProjectRegistrationStore() {
  let sequence = 0;
  return create<ProjectRegistrationState>((set, get) => ({
    request: null,
    start(context = {}) {
      if (get().request) return false;
      set({ request: { ...context, id: ++sequence, returnFocus: context.returnFocus ?? activeAnchor(), state: 'picking' } });
      return true;
    },
    selectDirectory(id, path) {
      const request = get().request;
      if (request?.id !== id || request.state !== 'picking' || !path) return;
      set({ request: { ...request, state: 'ready', path } });
    },
    dismiss(id) {
      if (id !== undefined && get().request?.id !== id) return;
      if (get().request) set({ request: null });
    },
    dismissScope(owner) {
      const request = get().request;
      if (request?.scope?.owner === owner) get().dismiss(request.id);
    },
  }));
}

export const useProjectRegistrationStore = createProjectRegistrationStore();
