import { create } from 'zustand';
import { TaskSummarySchema, type CreateTaskRequest, type TaskSummary, type UpdateTaskRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import { readTaskUpdateAcknowledgement, sameTaskRecord, taskContainsUpdate, taskRecordKey } from './task-update-acknowledgement';

interface TaskState {
  tasks: TaskSummary[];
  archivedTasks: TaskSummary[];
  loading: boolean;
  loadStatus: 'idle' | 'loading' | 'ready' | 'refreshing' | 'retrying' | 'error';
  hasConfirmedList: boolean;
  loadTasks: () => Promise<TaskSummary[]>;
  loadArchivedTasks: () => Promise<TaskSummary[]>;
  createTask: (input: CreateTaskRequest) => Promise<TaskSummary>;
  updateTask: (taskId: string, patch: UpdateTaskRequest, expected?: TaskSummary) => Promise<TaskSummary>;
  deleteTask: (taskId: string, expected?: TaskSummary) => Promise<void>;
  upsertTaskFromEvent: (task: TaskSummary) => TaskSummary | null;
}

const taskOrder = (a: TaskSummary, b: TaskSummary) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt;

const withTask = (list: TaskSummary[], task: TaskSummary, include: boolean) =>
  (include ? [task, ...list.filter((t) => t.id !== task.id)] : list.filter((t) => t.id !== task.id))
    .sort(taskOrder);

const findTask = (state: TaskState, id: string) =>
  state.tasks.find(task => task.id === id) ?? state.archivedTasks.find(task => task.id === id);
const withRecord = (state: TaskState, task: TaskSummary) => ({
  tasks: withTask(state.tasks, task, !task.archived),
  archivedTasks: withTask(state.archivedTasks, task, task.archived),
});
// A task's metadata mutations, from every entry point, are sent in deliberate
// submission order. Distinct tasks can continue independently.
const writeTails = new Map<string, Promise<unknown>>();
function orderedTaskWrite<T>(id: string, work: () => Promise<T>): Promise<T> {
  const previous = writeTails.get(id);
  const next = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(work);
  writeTails.set(id, next);
  return next.finally(() => { if (writeTails.get(id) === next) writeTails.delete(id); });
}

const acknowledged = new WeakSet<TaskSummary>();
const deletedRecords = new Set<string>();

function reconcileRead(before: Map<string, TaskSummary>, live: TaskSummary[], incoming: TaskSummary[]) {
  const byId = new Map(incoming.filter(task => !deletedRecords.has(taskRecordKey(task))).map(task => [task.id, task]));
  for (const task of live) {
    const received = byId.get(task.id);
    if ((!received && task !== before.get(task.id)) || received && (
      task.createdAt > received.createdAt || sameTaskRecord(task, received) && (
        task.updatedAt > received.updatedAt || task.updatedAt === received.updatedAt && task !== before.get(task.id)
      )
    )) byId.set(task.id, task);
    before.delete(task.id);
  }
  for (const removed of before.values()) byId.delete(removed.id);
  return [...byId.values()].sort(taskOrder);
}

let listRequest = 0;
let archivedListRequest = 0;
export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  archivedTasks: [],
  loading: false,
  loadStatus: 'idle',
  hasConfirmedList: false,

  loadTasks: async () => {
    const request = ++listRequest;
    const before = new Map(get().tasks.map((task) => [task.id, task]));
    const prior = get();
    set({ loading: true, loadStatus: prior.loadStatus === 'error' || prior.loadStatus === 'retrying' ? 'retrying'
      : prior.hasConfirmedList ? 'refreshing' : 'loading' });
    try {
      const { tasks } = await apiClient.listTasks();
      if (request !== listRequest) return get().tasks;
      // Preserve authoritative records and concurrent archive/delete operations.
      const next = reconcileRead(before, get().tasks, tasks.filter(task => !task.archived));
      set({ tasks: next, loading: false, loadStatus: 'ready', hasConfirmedList: true });
      return next;
    } catch {
      if (request === listRequest) set({ loading: false, loadStatus: 'error' });
      return get().tasks;
    }
  },

  loadArchivedTasks: async () => {
    const request = ++archivedListRequest;
    const before = new Map(get().archivedTasks.map(task => [task.id, task]));
    try {
      const { tasks } = await apiClient.listTasks(undefined, { archived: true });
      if (request !== archivedListRequest) return get().archivedTasks;
      const next = reconcileRead(before, get().archivedTasks, tasks.filter(task => task.archived))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      set({ archivedTasks: next });
      return next;
    } catch {
      return get().archivedTasks;
    }
  },

  createTask: async (input) => {
    const { task } = await apiClient.createTask(input);
    const parsed = TaskSummarySchema.safeParse(task);
    if (!parsed.success || !parsed.data.id.trim() || parsed.data.projectId !== (input.projectId ?? null) || parsed.data.archived) {
      throw new Error('Task creation was not confirmed.');
    }
    // A task event or removal can arrive before the create receipt. Use the
    // same authoritative reconciliation as the other task-list entry points.
    const current = get().upsertTaskFromEvent(parsed.data);
    if (!current || !sameTaskRecord(current, parsed.data) || current.projectId !== parsed.data.projectId || current.archived) {
      throw new Error('Created task is no longer available.');
    }
    return current;
  },

  updateTask: (taskId, patch, expected) => {
    const opening = findTask(get(), taskId);
    if (!opening || expected && !sameTaskRecord(opening, expected)) return Promise.reject(new Error('Task is no longer available.'));
    return orderedTaskWrite(taskId, async () => {
      const current = findTask(get(), taskId);
      if (!current || !sameTaskRecord(opening, current)) throw new Error('Task is no longer available.');
      if (taskContainsUpdate(current, patch)) return current;
      const response = await apiClient.updateTask(taskId, patch);
      const received = readTaskUpdateAcknowledgement(response, current, patch);
      if (!received) throw new Error('Task update was not confirmed.');
      let authoritative: TaskSummary | undefined;
      set(state => {
        const live = findTask(state, taskId);
        if (!live || !sameTaskRecord(live, opening)) return state;
        if (live.updatedAt > received.updatedAt) { authoritative = live; return state; }
        acknowledged.add(received);
        authoritative = received;
        return withRecord(state, received);
      });
      if (!authoritative) throw new Error('Task is no longer available.');
      return authoritative;
    });
  },

  deleteTask: (taskId, expected) => {
    const opening = findTask(get(), taskId);
    if (!opening || expected && !sameTaskRecord(opening, expected)) return Promise.reject(new Error('Task is no longer available.'));
    return orderedTaskWrite(taskId, async () => {
      const current = findTask(get(), taskId);
      if (!current || !sameTaskRecord(current, opening)) throw new Error('Task is no longer available.');
      const result = await apiClient.deleteTask(taskId);
      if (result?.ok !== true) throw new Error('Task deletion was not confirmed.');
      deletedRecords.add(taskRecordKey(opening));
      set(state => {
        const live = findTask(state, taskId);
        return live && sameTaskRecord(live, opening) ? {
          tasks: state.tasks.filter(t => !sameTaskRecord(t, opening)),
          archivedTasks: state.archivedTasks.filter(t => !sameTaskRecord(t, opening)),
        } : state;
      });
    });
  },

  upsertTaskFromEvent: (task) => {
    let authoritative: TaskSummary | null = null;
    set(state => {
      if (deletedRecords.has(taskRecordKey(task))) return state;
      const existing = findTask(state, task.id);
      if (existing && (existing.createdAt > task.createdAt ||
          sameTaskRecord(existing, task) && (existing === task || existing.updatedAt > task.updatedAt ||
            existing.updatedAt === task.updatedAt && acknowledged.has(existing)))) {
        authoritative = existing;
        return state;
      }
      authoritative = task;
      return withRecord(state, task);
    });
    return authoritative;
  },
}));
