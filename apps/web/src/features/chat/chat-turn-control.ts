import { useSyncExternalStore } from 'react';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { isChatTaskInstanceConflicted } from './chat-task-instance-conflict';
import { createChatTurnOwner } from './chat-turn-owner';

function currentView() {
  const state = useGraphStore.getState(), task = state.activeTask, route = useLayoutStore.getState().route;
  if (!task || state.loadingTask || state.activeTaskId !== task.id || route.kind !== 'task' || route.taskId !== task.id ||
      isChatTaskInstanceConflicted(task)) return null;
  return { taskId: task.id, createdAt: task.createdAt, activity: state.chatActivity };
}

export const chatTurnOwner = createChatTurnOwner({
  currentView,
  canBegin: origin => {
    const view = currentView();
    return Boolean(view && view.taskId === origin.taskId && view.createdAt === origin.createdAt &&
      useGraphStore.getState().getTaskVisit() === origin.visit);
  },
  createId: () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''),
  abort: (taskId, body) => apiClient.abortChatMessage(taskId, body),
});

useGraphStore.subscribe((state, previous) => {
  if (!state.activeTask || !state.chatActivity || (state.chatActivity === previous.chatActivity && state.activeTask === previous.activeTask)) return;
  chatTurnOwner.observe({ taskId: state.activeTask.id, createdAt: state.activeTask.createdAt, activity: state.chatActivity });
});

export function chatGenerationBusy() {
  const state = useGraphStore.getState();
  return state.sendingMessage || Boolean(chatTurnOwner.read(currentView())) ||
    (state.chatActivityStatus !== 'ready' && Object.keys(state.streamingMessages).length > 0);
}

export function useChatGenerationControl() {
  useSyncExternalStore(chatTurnOwner.subscribe, chatTurnOwner.revision, () => 0);
  const task = useGraphStore(s => s.activeTask);
  const loading = useGraphStore(s => s.loadingTask);
  const activity = useGraphStore(s => s.chatActivity);
  const status = useGraphStore(s => s.chatActivityStatus);
  const streaming = useGraphStore(s => Object.keys(s.streamingMessages).length > 0);
  const sending = useGraphStore(s => s.sendingMessage);
  const route = useLayoutStore(s => s.route);
  const view = !loading && task && route.kind === 'task' && route.taskId === task.id && !isChatTaskInstanceConflicted(task)
    ? { taskId: task.id, createdAt: task.createdAt, activity } : null;
  const stop = chatTurnOwner.read(view);
  const unverified = !stop && streaming && status !== 'ready';
  return { stop, unverified, status, busy: sending || Boolean(stop) || unverified };
}
