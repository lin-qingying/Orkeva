import { create } from 'zustand';
import type { CreateProjectRequest, Project, UpdateProjectRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import { readProjectUpdateAcknowledgement, sameProjectRecord } from './project-update-acknowledgement';

interface ProjectState {
  projects: Project[];
  loading: boolean;
  loadStatus: 'idle' | 'loading' | 'ready' | 'error';
  loadProjects: () => Promise<Project[]>;
  createProject: (input: CreateProjectRequest) => Promise<Project>;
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
      const next = [...now.filter(p => changed.has(p.id)), ...projects.filter(p => !changed.has(p.id))];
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
    const { project } = await apiClient.createProject(input);
    set((s) => ({
      projects: [project, ...s.projects.filter((p) => p.id !== project.id)],
    }));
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
