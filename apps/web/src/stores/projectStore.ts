import { create } from 'zustand';
import type { CreateProjectRequest, Project, UpdateProjectRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import { readProjectUpdateAcknowledgement, sameProjectRecord } from './project-update-acknowledgement';

interface ProjectState {
  projects: Project[];
  loading: boolean;
  loadProjects: () => Promise<Project[]>;
  createProject: (input: CreateProjectRequest) => Promise<Project>;
  updateProject: (id: string, patch: UpdateProjectRequest) => Promise<Project | null>;
  deleteProject: (id: string) => Promise<void>;
}

// updatedAt is server authority. Request order only resolves same-tick
// acknowledgements already observed in this client.
const projectUpdateOrder = new WeakMap<Project, number>();
let nextProjectUpdate = 0;

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  loading: false,

  loadProjects: async () => {
    set({ loading: true });
    try {
      const { projects } = await apiClient.listProjects();
      set({ projects, loading: false });
      return projects;
    } catch {
      set({ loading: false });
      return [];
    }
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
    await apiClient.deleteProject(id);
    set((s) => ({
      projects: s.projects.filter((p) => p.id !== id),
    }));
  },
}));
