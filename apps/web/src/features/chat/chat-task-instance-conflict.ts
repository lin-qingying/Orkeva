import type { TaskSummary } from '@orkeva/shared';
import { useSyncExternalStore } from 'react';

type TaskIdentity = Pick<TaskSummary, 'id' | 'createdAt'>;
const key = (task: TaskIdentity) => JSON.stringify([task.id, task.createdAt]);

/** A server-proven retired task cannot send again, including after drawer
 * remount or returning to a stale same-ID detail. This state never transfers
 * to the replacement and does not modify either draft. */
export function createChatTaskInstanceConflicts() {
  const blocked = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    has(task: TaskIdentity | null | undefined) { return Boolean(task && blocked.has(key(task))); },
    mark(task: TaskIdentity) {
      if (blocked.has(key(task))) return;
      blocked.add(key(task));
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
const conflicts = createChatTaskInstanceConflicts();
export const isChatTaskInstanceConflicted = conflicts.has;
export const markChatTaskInstanceConflict = conflicts.mark;
const noConflict = () => false;
export function useChatTaskInstanceConflict(task: TaskIdentity | null | undefined) {
  return useSyncExternalStore(conflicts.subscribe, () => conflicts.has(task), noConflict);
}
