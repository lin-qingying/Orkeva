import { afterEach, describe, expect, it } from 'vitest';
import { useLayoutStore } from './layoutStore';
import { currentShortcutWorkspace, shortcutWorkspaceFor } from '../subsystems/keybindings/runtime';
import { TaskSummarySchema } from '@orkeva/shared';

const layout = () => useLayoutStore.getState();
afterEach(() => layout().setRoute({ kind: 'new_task', projectId: null }));

describe('shared welcome project ownership', () => {
  it('changes the live route and workspace together without replacing the welcome visit', () => {
    layout().setRoute({ kind: 'new_task', projectId: 'orchid' });
    const first = layout().route;
    const visit = layout().welcomeVisit;
    expect(currentShortcutWorkspace()).toBe('orchid');
    layout().selectWelcomeProject('maple');
    const second = layout().route;
    expect(second).not.toBe(first);
    expect(layout().welcomeVisit).toBe(visit);
    expect(currentShortcutWorkspace()).toBe('maple');
    layout().selectWelcomeProject('maple');
    expect(layout().route).toBe(second);
    layout().selectWelcomeProject('orchid');
    expect(layout().route).not.toBe(first); // prevent A→B→A stale owner
    expect(layout().welcomeVisit).toBe(visit);
    layout().setRoute({ kind: 'new_task', projectId: 'maple' });
    expect(layout().welcomeVisit).toBe(visit + 1);
  });
  it('rejects welcome selection after navigating to a task and ignores unrelated graph metadata', () => {
    const make = (id: string, projectId: string) => TaskSummarySchema.parse({ id, projectId, title: id, status: 'idle', createdAt: 1, updatedAt: 1 });
    layout().setRoute({ kind: 'task', taskId: 'b' });
    const route = layout().route;
    layout().selectWelcomeProject('orchid');
    expect(layout().route).toBe(route);
    expect(shortcutWorkspaceFor(route, make('a','orchid'), [make('b','maple')])).toBe('maple');
    expect(shortcutWorkspaceFor(route, make('b','moved'), [make('b','maple')])).toBe('moved');
  });
});
