import { create } from 'zustand';
import type { CreateProjectRequest, Project, UpdateProjectRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface ProjectState {
  projects: Project[];
  loading: boolean;
  loadProjects: () => Promise<Project[]>;
  createProject: (input: CreateProjectRequest) => Promise<Project>;
  updateProject: (id: string, patch: UpdateProjectRequest) => Promise<Project | null>;
  deleteProject: (id: string) => Promise<void>;
}

export const useProjectStore = create<ProjectState>((set) => ({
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
    const { project } = await apiClient.updateProject(id, patch);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? project : p)),
    }));
    return project;
  },

  deleteProject: async (id) => {
    await apiClient.deleteProject(id);
    set((s) => ({
      projects: s.projects.filter((p) => p.id !== id),
    }));
  },
}));
