import type { ChatMessage, TaskSummary } from '@orkeva/shared';

export type HistoryActionKind = 'regenerate' | 'edit';
export type HistoryScope = Readonly<{ taskId: string; createdAt: number; projectId: string | null; visit: number; revision: number }>;
type HistoryState = {
  activeTaskId: string | null;
  activeTask: Pick<TaskSummary, 'id' | 'createdAt' | 'projectId'> | null;
  getTaskVisit: () => number;
  chatRevision: number;
  loadingTask: boolean;
  sendingMessage: boolean;
  messages: readonly ChatMessage[];
};

export function captureHistoryScope(state: HistoryState): HistoryScope | undefined {
  const task = state.activeTask;
  if (!task || task.id !== state.activeTaskId || state.loadingTask || state.chatRevision < 0) return undefined;
  return { taskId: task.id, createdAt: task.createdAt, projectId: task.projectId, visit: state.getTaskVisit(), revision: state.chatRevision };
}

export function sameHistoryVisit(scope: HistoryScope, state: HistoryState): boolean {
  return !state.loadingTask && state.activeTaskId === scope.taskId && state.activeTask?.id === scope.taskId &&
    state.activeTask.createdAt === scope.createdAt && state.getTaskVisit() === scope.visit;
}

export function historyLeaseKey(scope: Pick<HistoryScope, 'taskId' | 'createdAt'>): string {
  return JSON.stringify([scope.taskId, scope.createdAt]);
}

/** An edit replaces its own question and response; regeneration replaces its
 * selected reply. Confirm when visible conversation material from later turns
 * would additionally leave the current history. Internal orchestration events
 * do not turn the ordinary latest user turn into a historical mutation. */
export function laterHistoryMessages(messages: readonly ChatMessage[], kind: HistoryActionKind, id: string): number | undefined {
  const index = messages.findIndex(m => m.id === id);
  const source = messages[index];
  if (!source || source.role !== (kind === 'edit' ? 'user' : 'assistant')) return undefined;
  let later = messages.slice(index + 1);
  if (kind === 'edit') {
    const followingTurn = later.findIndex(m => m.role === 'user');
    if (followingTurn < 0) return 0;
    later = later.slice(followingTurn);
  }
  return later.filter(m => m.role !== 'system' && m.eventKind !== 'orchestration').length;
}

export function currentHistoryAction(
  scope: HistoryScope, state: HistoryState, kind: HistoryActionKind, messageId: string,
): boolean {
  return sameHistoryVisit(scope, state) && state.activeTask?.projectId === scope.projectId && state.chatRevision === scope.revision &&
    !state.sendingMessage && laterHistoryMessages(state.messages, kind, messageId) !== undefined;
}

/** A successful history replacement must acknowledge a newer revision for the same task. */
export function acknowledgedHistory(scope: HistoryScope, response: {messages?: ChatMessage[]; chatRevision?: number}): boolean {
  return Number.isInteger(response.chatRevision) && response.chatRevision! > scope.revision &&
    Array.isArray(response.messages) && response.messages.every(message => message?.taskId === scope.taskId);
}
