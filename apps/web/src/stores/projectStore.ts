import { create } from 'zustand';
import { ProjectSchema, type CreateProjectRequest, type Project, type ProjectRegistrationResponse, type UpdateProjectRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import { readProjectRegistrationAcknowledgement } from './project-registration-acknowledgement';
import { readProjectUpdateAcknowledgement, sameProjectRecord } from './project-update-acknowledgement';

interface ProjectState {
  projects: Project[];
  loading: boolean;
  loadStatus: 'idle' | 'loading' | 'ready' | 'error';
  loadProjects: () => Promise<Project[]>;
  createProject: (input: CreateProjectRequest) => Promise<ProjectRegistrationResponse | null>;
  acceptProjectRead: (project: Project, opening: Project | undefined) => Project | null;
  acceptRegisteredProject: (project: Project, opening: Project | null) => Project | null;
  updateProject: (id: string, patch: UpdateProjectRequest) => Promise<Project | null>;
  deleteProject: (id: string) => Promise<void>;
}

// updatedAt is server authority. Request order only resolves same-tick
// acknowledgements already observed in this client.
const projectUpdateOrder = new WeakMap<Project, number>();
let nextProjectUpdate = 0;
let listFlight: Promise<Project[]> | null = null;

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  loading: false,

  loadStatus: 'idle',
  loadProjects: () => {
    if (listFlight) return listFlight;
    const before = get().projects;
    listFlight = Promise.resolve().then(() => apiClient.listProjects()).then(({ projects }) => {
      // A delayed list must not roll back a create, edit or delete confirmed since it started.
      const now = get().projects;
      const changed = new Set<string>();
      if (before !== now) {
        const initial = new Map(before.map(p => [p.id, p]));
        for (const p of now) {
          if (initial.get(p.id) !== p) changed.add(p.id);
          initial.delete(p.id);
        }
        for (const id of initial.keys()) changed.add(id);
      }
      const currentById = new Map(now.map(project => [project.id, project]));
      const receivedById = new Map(projects.map(project => [project.id, project]));
      const newest = (current: Project, received: Project, changedDuringRead: boolean) => {
        if (received.createdAt > current.createdAt) return received;
        if (!sameProjectRecord(current, received) || current.updatedAt > received.updatedAt ||
            changedDuringRead && current.updatedAt === received.updatedAt) return current;
        return received;
      };
      // A task-detail/narrow read can establish a missing row during a list
      // refresh. Preserve local creates/deletes and newer confirmed edits,
      // without treating an older read insertion as a newer mutation.
      const next = [
        ...now.filter(project => changed.has(project.id)).map(project => {
          const received = receivedById.get(project.id);
          return received ? newest(project, received, true) : project;
        }),
        ...projects.filter(project => !changed.has(project.id)).map(project => {
          const current = currentById.get(project.id);
          return current ? newest(current, project, false) : project;
        }),
      ];
      set({ projects: next, loading: false, loadStatus: 'ready' });
      return next;
    }).catch(() => {
      set({ loading: false, loadStatus: 'error' });
      return get().projects;
    }).finally(() => { listFlight = null; });
    set({ loading: true, loadStatus: 'loading' });
    return listFlight;
  },

  createProject: async (input) => {
    const before = get().projects;
    const receipt = readProjectRegistrationAcknowledgement(await apiClient.createProject(input), input);
    if (!receipt) return null;
    if (receipt.disposition === 'existing') return receipt;
    // A new success may not reuse an ID already present before the request.
    if (before.some(project => project.id === receipt.project.id)) return null;
    const project = get().acceptRegisteredProject(receipt.project, null);
    return project ? { ...receipt, project } : null;
  },

  // Task-detail and narrow project GET receipts feed the same registered
  // collection. A read may not resurrect a row removed since it began or
  // replace a different/newer project incarnation already known here.
  acceptProjectRead: (project, opening) => {
    const parsed = ProjectSchema.safeParse(project);
    if (!parsed.success || !parsed.data.id.trim()) return null;
    const received = parsed.data;
    const current = get().projects.find(item => item.id === received.id);
    if (current) {
      if (current !== opening || current.createdAt > received.createdAt ||
          (current.createdAt === received.createdAt &&
            (!sameProjectRecord(current, received) || current.updatedAt >= received.updatedAt))) return current;
    } else if (opening) return null;
    const replacement = { ...received, taskCount: received.taskCount ?? (current && sameProjectRecord(current, received) ? current.taskCount : undefined) };
    set(state => ({ projects: current ? state.projects.map(item => item === current ? replacement : item)
      : [...state.projects, replacement] }));
    return replacement;
  },

  acceptRegisteredProject: (project, opening) => {
    const current = get().projects.find(item => item.id === project.id);
    if ((opening && !current) || (current && !sameProjectRecord(current, project))) return null;
    if (current && (current.updatedAt > project.updatedAt ||
      (current.updatedAt === project.updatedAt && current !== opening))) return current;
    set(s => ({ projects: [project, ...s.projects.filter(item => item.id !== project.id)] }));
    return project;
  },

  updateProject: async (id, patch) => {
    const opening = get().projects.find(project => project.id === id);
    if (!opening) return null;
    const order = ++nextProjectUpdate;
    const response = await apiClient.updateProject(id, patch);
    const received = readProjectUpdateAcknowledgement(response, opening, patch);
    if (!received) throw new Error('Project update was not confirmed.');
    let authoritative: Project | null = null;
    set(state => {
      const live = state.projects.find(project => project.id === id);
      if (!live || !sameProjectRecord(opening, live)) return state;
      if (received.updatedAt < live.updatedAt ||
          (received.updatedAt === live.updatedAt && (projectUpdateOrder.get(live) ?? 0) > order)) {
        authoritative = live;
        return state;
      }
      const replacement = { ...received, taskCount: live.taskCount ?? received.taskCount };
      projectUpdateOrder.set(replacement, order);
      authoritative = replacement;
      return { projects: state.projects.map(project => project === live ? replacement : project) };
    });
    return authoritative;
  },

  deleteProject: async (id) => {
    const opening = get().projects.find(project => project.id === id);
    if (!opening) throw new Error('Project is no longer available.');
    const receipt = await apiClient.deleteProject(id);
    if (receipt?.ok !== true) throw new Error('Project deletion was not confirmed.');
    set(s => ({ projects: s.projects.filter(project => !sameProjectRecord(project, opening)) }));
  },
}));
