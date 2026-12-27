import { ProjectSchema, type Project, type TaskSummary } from '@orkeva/shared';
import { sameTaskRecord } from './task-update-acknowledgement';
import { sameProjectRecord } from './project-update-acknowledgement';

export type ActiveProjectReadStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error';
export const projectRecordKey = (project: Project) => JSON.stringify([project.id, project.createdAt, project.repoPath]);

/** A delayed task detail is not newer metadata merely because the GET ended last. */
export function currentTaskMetadata(detail: TaskSummary, observed: readonly (TaskSummary | null | undefined)[],
  observedSinceRead: boolean): TaskSummary {
  let current = detail;
  for (const candidate of observed) {
    if (!candidate || !sameTaskRecord(candidate, detail)) continue;
    if (candidate.updatedAt > current.updatedAt || candidate.updatedAt === current.updatedAt &&
        (observedSinceRead || candidate.projectId !== current.projectId)) current = candidate;
  }
  return current;
}

export function projectReceiptFor(task: TaskSummary, project: unknown): Project | undefined {
  const result = ProjectSchema.safeParse(project);
  return result.success && Boolean(task.projectId) && result.data.id === task.projectId ? result.data : undefined;
}

type ProjectScope = {
  version: number;
  taskId: string;
  taskCreatedAt: number;
  project: Project;
};
type Workspace = {
  activeTaskId: string | null;
  activeTask: TaskSummary | null;
  activeProject: Project | null;
  activeProjectReadStatus: ActiveProjectReadStatus;
  activeProjectVersion: number;
  loadingTask: boolean;
};
export function captureActiveProjectScope(state: Workspace): ProjectScope | null {
  const { activeTask, activeProject, activeTaskId, activeProjectVersion } = state;
  return !state.loadingTask && activeTask && activeTask.id === activeTaskId && activeProject &&
    state.activeProjectReadStatus === 'ready' && activeProject.id === activeTask.projectId
    ? { version: activeProjectVersion, taskId: activeTask.id, taskCreatedAt: activeTask.createdAt, project: activeProject } : null;
}
export function ownsActiveProjectScope(scope: ProjectScope | null, state: Workspace, routeTaskId: string | null): boolean {
  const current = captureActiveProjectScope(state);
  return !!scope && !!current && routeTaskId === scope.taskId && current.version === scope.version &&
    current.taskId === scope.taskId && current.taskCreatedAt === scope.taskCreatedAt && sameProjectRecord(current.project, scope.project);
}
