import type { ActiveProjectReadStatus } from '../../stores/active-task-project';
import type { Graph, Project, TaskSummary } from '@orkeva/shared';
import { useShallow } from 'zustand/react/shallow';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore, type MainRoute } from '../../stores/layoutStore';

type ChangesWorkspace<G, P> = {
  loadingTask: boolean;
  activeTaskId: string | null;
  activeTask: Pick<TaskSummary, 'id' | 'projectId'> | null;
  graph: G | null;
  activeProject: P | null;
  activeProjectReadStatus?: ActiveProjectReadStatus;
};

const unavailable = { taskId: null, graph: null, project: null, enabled: false } as const;

/** Changes may show a task-owned graph, or the existing Git view of its registered project. */
export function resolveChangesAvailability<G extends Pick<Graph, 'taskId'>, P extends Pick<Project, 'id'>>(
  route: MainRoute,
  { loadingTask, activeTaskId, activeTask, graph, activeProject, activeProjectReadStatus }: ChangesWorkspace<G, P>,
) {
  if (route.kind !== 'task' || loadingTask || route.taskId !== activeTaskId || activeTask?.id !== activeTaskId) {
    return unavailable;
  }
  const taskGraph = graph?.taskId === route.taskId ? graph : null;
  const project = (!activeProjectReadStatus || activeProjectReadStatus === 'ready') && activeTask.projectId && activeProject?.id === activeTask.projectId ? activeProject : null;
  return { taskId: route.taskId, graph: taskGraph, project, enabled: Boolean(taskGraph || project) };
}

export function currentChangesAvailability() {
  return resolveChangesAvailability(useLayoutStore.getState().route, useGraphStore.getState());
}

export function useChangesAvailability() {
  const route = useLayoutStore(state => state.route);
  return useGraphStore(useShallow(state => resolveChangesAvailability(route, state)));
}
