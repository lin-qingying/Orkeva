import type { TaskSummary } from '@orkeva/shared';
import { sameTaskRecord, type TaskIdentity } from './task-update-acknowledgement';

const key = 'orkeva.desktop.lastTask.v1';

/** Local navigation history, not task metadata. Never store project paths, titles or drafts. */
export function rememberTaskVisit(task: TaskIdentity) {
  try { localStorage.setItem(key, JSON.stringify({ id: task.id, createdAt: task.createdAt })); }
  catch { /* Storage can be unavailable; selection must still work. */ }
}

export function lastVisitedTask(tasks: readonly TaskSummary[]): TaskSummary | undefined {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!saved || typeof saved !== 'object' || !('id' in saved) || typeof saved.id !== 'string' ||
        !saved.id.trim() || !('createdAt' in saved) || typeof saved.createdAt !== 'number' || !Number.isFinite(saved.createdAt)) return;
    const identity = { id: saved.id, createdAt: saved.createdAt };
    return tasks.find(task => !task.archived && sameTaskRecord(task, identity));
  } catch { return undefined; }
}
