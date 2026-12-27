import { ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginOwnedTaskRename, leaveOwnedTask, moveProjectLabels, TaskActionsButton, TaskActionsProvider, type TaskActionOrigin } from './TaskActions';
import type { useInlineRename } from '../components/ui/InlineRename';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useTaskStore } from '../stores/taskStore';
import { apiClient } from '../services/api-client';
import { taskRecordKey } from '../stores/task-update-acknowledgement';
import { translate, type TranslationKey } from '../subsystems/i18n';

const task = TaskSummarySchema.parse({ id: 'actions-task', projectId: 'p', title: 'Example', status: 'idle', createdAt: 10, updatedAt: 11 });
const originalGraph = useGraphStore.getState();
const originalLayout = useLayoutStore.getState();
const originalTasks = useTaskStore.getState();
const clear = vi.fn();
const setRoute = vi.fn();

beforeEach(() => {
  clear.mockClear(); setRoute.mockClear();
  useTaskStore.setState({ tasks: [task], archivedTasks: [] });
  useGraphStore.setState({ activeTask: task, activeTaskId: task.id, taskReadStatus: 'ready', clearActiveTask: clear });
  useLayoutStore.setState({ route: { kind: 'task', taskId: task.id }, setRoute });
});
afterEach(() => {
  vi.restoreAllMocks(); useTaskStore.setState(originalTasks); useGraphStore.setState(originalGraph); useLayoutStore.setState(originalLayout);
});

describe('shared task actions ownership', () => {
  it('uses the same accessible action trigger in row and active title, without requiring project ownership', () => {
    const origin: TaskActionOrigin = { surface: 'sidebar', rename: vi.fn(), fallbackFocus: () => null };
    const noProject = { ...task, projectId: null };
    const html = renderToStaticMarkup(<TaskActionsProvider>
      <TaskActionsButton task={task} origin={origin} contextual ariaLabel="Row task actions" />
      <TaskActionsButton task={noProject} origin={{ ...origin, surface: 'titlebar' }} ariaLabel="Active task actions" />
    </TaskActionsProvider>);
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(2);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html.match(/data-active-task-actions=/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Row task actions"');
    expect(html).toContain('aria-label="Active task actions"');
  });
  it.each(['en-US', 'zh-CN'] as const)('uses actual distinguishing project paths and reserves the null destination in %s', locale => {
    const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);
    const nullLabel = t('sidebar.unassigned');
    const project = (id: string, name: string, repoPath: string) =>
      ProjectSchema.parse({ id, name, repoPath, createdAt: 1, updatedAt: 2 });
    const label = t('sidebar.numberedProjectTarget', { name: nullLabel, number: 1 });
    const labels = moveProjectLabels([
      project('reserved', nullLabel, '/synthetic/real'),
      project('explicit', label, '/synthetic/explicit'),
      project('east', 'Atlas', '/synthetic/east/app'),
      project('west', 'Atlas', '/synthetic/west/app'),
    ], t);
    expect(new Set([...labels, nullLabel]).size).toBe(5);
    expect(labels[0]).not.toBe(label);
    expect(labels[1]).toBe(label);
    expect(labels.slice(2)).toEqual(['Atlas · east/app', 'Atlas · west/app']);
    expect(moveProjectLabels([], t)).toEqual([]);
  });
  it('does not leave a different active task or a replacement with the same id after a late receipt', () => {
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'different' } });
    leaveOwnedTask(task, null); expect(clear).not.toHaveBeenCalled(); expect(setRoute).not.toHaveBeenCalled();
    useLayoutStore.setState({ route: { kind: 'task', taskId: task.id } });
    const replacement = { ...task, createdAt: 12, updatedAt: 13 };
    useTaskStore.setState({ tasks: [replacement] });
    leaveOwnedTask(task, null); expect(clear).not.toHaveBeenCalled(); expect(setRoute).not.toHaveBeenCalled();
    useGraphStore.setState({ activeTask: replacement });
    leaveOwnedTask(task, null); expect(clear).not.toHaveBeenCalled();
  });
  it('leaves the confirmed exact archived record even if it moved projects since the menu opened', () => {
    const archived = { ...task, projectId: 'q', archived: true, updatedAt: 15 };
    useTaskStore.setState({ tasks: [], archivedTasks: [archived] });
    useGraphStore.setState({ activeTask: archived });
    leaveOwnedTask(task, archived.projectId);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(setRoute).toHaveBeenCalledExactlyOnceWith({ kind: 'new_task', projectId: 'q' });
  });
  it('routes both rename surfaces through exact acknowledged task updates, rejecting replacement', async () => {
    const begin = vi.fn();
    const controller = { begin } as unknown as ReturnType<typeof useInlineRename>;
    const spy = vi.spyOn(apiClient, 'updateTask').mockResolvedValue({ task: { ...task, title: 'Changed', updatedAt: 14 } });
    beginOwnedTaskRename(controller, taskRecordKey(task), task, null);
    const [, , read, commit] = begin.mock.calls[0]!;
    expect(read()).toBe(task.title);
    expect(await commit('Changed')).toBe(true);
    expect(spy).toHaveBeenCalledExactlyOnceWith(task.id, { title: 'Changed' });
    useTaskStore.setState({ tasks: [{ ...task, title: 'Replacement', createdAt: 15, updatedAt: 16 }] });
    expect(read()).toBeUndefined();
    await expect(commit('Old title')).rejects.toThrow('Task is no longer available');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
