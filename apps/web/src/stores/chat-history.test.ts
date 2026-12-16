import { ChatMessageSchema, TaskSummarySchema, type ChatHistorySnapshot } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';

const msg = (id: string, taskId = 'a') => ChatMessageSchema.parse({
  id, taskId, role: 'assistant', content: id, createdAt: 10,
});

describe('chat history sync', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useGraphStore.setState({ activeTaskId: null, messages: [], chatRevision: -1, streamingMessages: {} });
  });

  it('reloads the active revision after another tab switches it and ignores older messages', async () => {
    const current = useGraphStore.getState();
    useGraphStore.setState({ activeTaskId: 'a', messages: [msg('old')], chatRevision: 4 });
    vi.spyOn(apiClient, 'getChatHistory').mockResolvedValue({ messages: [msg('replacement')], revision: 6 });
    current.applyEvent({ type: 'chat.history.changed', taskId: 'a', revision: 5, timestamp: 10 });
    await vi.waitFor(() => expect(useGraphStore.getState().chatRevision).toBe(6));
    current.applyEvent({ type: 'chat.message', taskId: 'a', revision: 5, message: msg('stale'), timestamp: 10 });
    current.replaceMessages([msg('old snapshot')], 4);
    expect(useGraphStore.getState().messages.map((m) => m.id)).toEqual(['replacement']);
    current.applyEvent({ type: 'chat.message', taskId: 'a', revision: 7, message: msg('new append'), timestamp: 10 });
    expect(useGraphStore.getState().messages.map((m) => m.id)).toEqual(['replacement', 'new append']);
  });

  it('handles out-of-order snapshots and ignores a result after switching tasks', async () => {
    const current = useGraphStore.getState();
    useGraphStore.setState({ activeTaskId: 'a', messages: [msg('old')], chatRevision: 4 });
    let complete!: (snapshot: ChatHistorySnapshot) => void;
    vi.spyOn(apiClient, 'getChatHistory')
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockResolvedValueOnce({ messages: [msg('latest')], revision: 6 })
      .mockResolvedValueOnce({ messages: [msg('another')], revision: 7 });
    const before = current.syncChatHistory();
    await current.syncChatHistory();
    complete({ messages: [msg('out of date')], revision: 5 });
    await before;
    expect(useGraphStore.getState().messages.map((m) => m.id)).toEqual(['latest']);
    const pending = current.syncChatHistory();
    useGraphStore.setState({ activeTaskId: 'b', messages: [msg('other task', 'b')], chatRevision: 0 });
    await pending;
    expect(useGraphStore.getState().messages.map((m) => m.id)).toEqual(['other task']);
  });

  it('re-reads the current transcript after a socket reconnect', async () => {
    useGraphStore.setState({ activeTaskId: 'a', messages: [msg('before disconnect')], chatRevision: 2, graph: null });
    const task = TaskSummarySchema.parse({ id: 'a', projectId: null, title: 'Task', status: 'idle', createdAt: 10, updatedAt: 10 });
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValue({
      task, project: null, messages: [msg('after reconnect')], chatRevision: 3, graph: null, runs: {},
    });
    await useGraphStore.getState().syncActiveTaskSilently();
    expect(useGraphStore.getState().messages.map((m) => m.id)).toEqual(['after reconnect']);
    expect(useGraphStore.getState().chatRevision).toBe(3);
  });
});
