import { create } from 'zustand';
import type { CreateTaskRequest, TaskSummary, UpdateTaskRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface TaskState {
  tasks: TaskSummary[];
  loading: boolean;
  loadTasks: () => Promise<TaskSummary[]>;
  createTask: (input: CreateTaskRequest) => Promise<TaskSummary>;
  updateTask: (taskId: string, patch: UpdateTaskRequest) => Promise<TaskSummary>;
  deleteTask: (taskId: string) => Promise<void>;
  upsertTaskFromEvent: (task: TaskSummary) => void;
}

export const useTaskStore = create<TaskState>((set) => ({
  tasks: [],
  loading: false,

  loadTasks: async () => {
    set({ loading: true });
    try {
      const { tasks } = await apiClient.listTasks();
      set({ tasks, loading: false });
      return tasks;
    } catch {
      set({ loading: false });
      return [];
    }
  },

  createTask: async (input) => {
    const { task } = await apiClient.createTask(input);
    set((s) => ({
      tasks: [task, ...s.tasks.filter((t) => t.id !== task.id)],
    }));
    return task;
  },

  updateTask: async (taskId, patch) => {
    const { task } = await apiClient.updateTask(taskId, patch);
    set((s) => ({
      tasks: s.tasks
        .map((t) => (t.id === taskId ? task : t))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt),
    }));
    return task;
  },

  deleteTask: async (taskId) => {
    await apiClient.deleteTask(taskId);
    set((s) => ({
      tasks: s.tasks.filter((t) => t.id !== taskId),
    }));
  },

  upsertTaskFromEvent: (task) => {
    set((s) => {
      const exists = s.tasks.some((t) => t.id === task.id);
      const next = exists
        ? s.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...s.tasks];
      return {
        tasks: next.sort(
          (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
        ),
      };
    });
  },
}));
