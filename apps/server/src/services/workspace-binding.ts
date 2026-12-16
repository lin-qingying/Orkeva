import fs from 'node:fs';
import path from 'node:path';
import type { ProjectRepository } from '@orkeva/core';
import type { Graph, Project, TaskSummary } from '@orkeva/shared';

export class WorkspaceBindingError extends Error {
  constructor(message: string, public readonly status: 404 | 409 = 409) {
    super(message);
  }
}

/** Resolve the physical directory, never a missing path or the server's current directory. */
export function workspaceRoot(repoPath: string): string {
  try {
    if (path.isAbsolute(repoPath) && fs.statSync(repoPath).isDirectory()) {
      return fs.realpathSync(repoPath);
    }
  } catch {
    // Don't include a server path or a low-level filesystem error in an API response.
  }
  throw new WorkspaceBindingError('项目工作区不存在或无法访问，请检查项目目录。');
}

export function assertGraphRoot(graph: Graph, project: Project): string {
  const root = workspaceRoot(project.repoPath);
  // The graph pins the physical root at creation. Do not reinterpret an old path that
  // now redirects elsewhere as a successful project migration.
  if (!path.isAbsolute(graph.repoPath) || path.relative(root, graph.repoPath) !== '') {
    throw new WorkspaceBindingError('任务图已绑定其他工作区。请重新关联原项目，或在目标项目中新建任务。');
  }
  return root;
}

export function requireTaskWorkspace(
  task: TaskSummary | null,
  projects: ProjectRepository | undefined,
  graph: Graph | null,
  requestedRoot?: string,
) {
  if (!task) throw new WorkspaceBindingError('Task not found', 404);
  const project = task.projectId ? projects?.getById(task.projectId) : null;
  if (!project || project.id !== task.projectId || (graph && graph.taskId !== task.id)) {
    throw new WorkspaceBindingError('当前任务没有有效的项目绑定，请先关联原项目。');
  }
  const repoPath = graph ? assertGraphRoot(graph, project) : workspaceRoot(project.repoPath);
  if (requestedRoot !== undefined && path.relative(repoPath, workspaceRoot(requestedRoot)) !== '') {
    throw new WorkspaceBindingError('请求的工作区与任务绑定的项目不一致。');
  }
  return { task, project, repoPath };
}
