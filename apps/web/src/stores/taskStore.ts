import { create } from 'zustand';
import type { CreateTaskRequest, TaskSummary, UpdateTaskRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface TaskState {
  tasks: TaskSummary[];
  archivedTasks: TaskSummary[];
  loading: boolean;
  loadTasks: () => Promise<TaskSummary[]>;
  loadArchivedTasks: () => Promise<TaskSummary[]>;
  createTask: (input: CreateTaskRequest) => Promise<TaskSummary>;
  updateTask: (taskId: string, patch: UpdateTaskRequest) => Promise<TaskSummary>;
  deleteTask: (taskId: string) => Promise<void>;
  upsertTaskFromEvent: (task: TaskSummary) => void;
}

const taskOrder = (a: TaskSummary, b: TaskSummary) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt;

const withTask = (list: TaskSummary[], task: TaskSummary, include: boolean) =>
  (include ? [task, ...list.filter((t) => t.id !== task.id)] : list.filter((t) => t.id !== task.id))
    .sort(taskOrder);

let listRequest = 0;
let archivedListRequest = 0;
export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  archivedTasks: [],
  loading: false,

  loadTasks: async () => {
    const request = ++listRequest;
    const before = new Map(get().tasks.map((task) => [task.id, task]));
    set({ loading: true });
    try {
      const { tasks } = await apiClient.listTasks();
      if (request !== listRequest) return get().tasks;
      // Preserve mutations and newer socket events that raced this read.
      const byId = new Map(tasks.map((task) => [task.id, task]));
      for (const task of get().tasks) {
        const incoming = byId.get(task.id);
        if (task !== before.get(task.id) && (!incoming || task.updatedAt >= incoming.updatedAt)) {
          byId.set(task.id, task);
        }
        before.delete(task.id);
      }
      for (const deleted of before.keys()) byId.delete(deleted);
      const next = [...byId.values()].sort(taskOrder);
      set({ tasks: next, loading: false });
      return next;
    } catch {
      if (request === listRequest) set({ loading: false });
      return get().tasks;
    }
  },

  loadArchivedTasks: async () => {
    const request = ++archivedListRequest;
    try {
      const { tasks } = await apiClient.listTasks(undefined, { archived: true });
      if (request !== archivedListRequest) return get().archivedTasks;
      const next = [...tasks].sort((a, b) => b.updatedAt - a.updatedAt);
      set({ archivedTasks: next });
      return next;
    } catch {
      return get().archivedTasks;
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
      tasks: withTask(s.tasks, task, !task.archived),
      archivedTasks: withTask(s.archivedTasks, task, task.archived),
    }));
    return task;
  },

  deleteTask: async (taskId) => {
    await apiClient.deleteTask(taskId);
    set((s) => ({
      tasks: s.tasks.filter((t) => t.id !== taskId),
      archivedTasks: s.archivedTasks.filter((t) => t.id !== taskId),
    }));
  },

  upsertTaskFromEvent: (task) => {
    set((s) => {
      const existing = s.tasks.find((t) => t.id === task.id);
      if (existing === task || (existing && existing.updatedAt > task.updatedAt)) return s;
      const next = existing
        ? s.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...s.tasks];
      const archivedNext = s.archivedTasks.some((t) => t.id === task.id)
        ? s.archivedTasks
            .map((t) => (t.id === task.id ? task : t))
            .filter((t) => t.archived)
            .sort(taskOrder)
        : s.archivedTasks;
      return { tasks: next.filter((t) => !t.archived).sort(taskOrder), archivedTasks: archivedNext };
    });
  },
}));
