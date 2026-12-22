import { describe, expect, it } from 'vitest';
import { resolveChangesAvailability } from './changes-availability';

const route = { kind: 'task', taskId: 'task' } as const;
const activeTask = { id: 'task', projectId: 'project' };
const activeProject = { id: 'project' };
const graph = { taskId: 'task' };
const ready = { loadingTask: false, activeTaskId: 'task', activeTask, activeProject, graph };

describe('shared Changes command availability', () => {
  it('allows both current graph and registered project, including graphless project Git', () => {
    expect(resolveChangesAvailability(route, ready)).toEqual({ taskId: 'task', graph, project: activeProject, enabled: true });
    expect(resolveChangesAvailability(route, { ...ready, graph: null })).toEqual({
      taskId: 'task', graph: null, project: activeProject, enabled: true,
    });
    expect(resolveChangesAvailability(route, { ...ready, activeProject: null })).toMatchObject({ graph, project: null, enabled: true });
  });

  it('never uses stale/cross-project sources, and disables the action without an owned source', () => {
    expect(resolveChangesAvailability(route, { ...ready, graph: { taskId: 'different-task' } }))
      .toMatchObject({ graph: null, project: activeProject, enabled: true });
    expect(resolveChangesAvailability(route, { ...ready, activeProject: { id: 'different-project' } }))
      .toMatchObject({ graph, project: null, enabled: true });
    expect(resolveChangesAvailability(route, { ...ready, graph: null, activeTask: { id: 'task', projectId: null } }))
      .toMatchObject({ graph: null, project: null, enabled: false });
  });

  it('requires an actually loaded matching task, not a welcome route or stale/loading selection', () => {
    for (const state of [{ ...ready, loadingTask: true }, { ...ready, activeTaskId: 'old' },
      { ...ready, activeTask: { id: 'old', projectId: activeProject.id } }, { ...ready, activeTask: null }]) {
      expect(resolveChangesAvailability(route, state)).toEqual({ taskId: null, graph: null, project: null, enabled: false });
    }
    expect(resolveChangesAvailability({ kind: 'new_task', projectId: activeProject.id }, ready)).toMatchObject({ enabled: false });
  });
});
