import type { EventBusPort, GraphRepository, TaskRepository } from '@orkeva/core';
import type {
  CreateTaskRequest,
  ChatHistorySnapshot,
  TaskDetailResponse,
  TaskSummary,
  UpdateTaskRequest,
} from '@orkeva/shared';
import type { GraphService } from './graph-service.js';
import type { ProjectService } from './project-service.js';
import { assertGraphRoot, WorkspaceBindingError } from './workspace-binding.js';

export class TaskService {
  private beforeDeleteHook?: (taskId: string) => void;

  constructor(
    private readonly taskRepo: TaskRepository,
    private readonly graphRepo: GraphRepository,
    private readonly projectService: ProjectService,
    private readonly graphService: GraphService,
    private readonly eventBus: EventBusPort,
  ) {}

  public setBeforeDeleteHook(hook: (taskId: string) => void): void {
    this.beforeDeleteHook = hook;
  }

  public listTasks(projectId?: string | null, options?: { archived?: boolean }): TaskSummary[] {
    return this.taskRepo.list(projectId, options);
  }

  public async getTaskDetail(taskId: string): Promise<TaskDetailResponse | null> {
    const task = this.taskRepo.getById(taskId);
    if (!task) return null;
    const project = task.projectId ? await this.projectService.getProject(task.projectId) : null;
    const history = this.getChatHistory(taskId);
    if (!history) return null;
    const graph = this.graphService.getGraph(taskId);
    const runs = this.graphService.getRuns(taskId);
    return {
      // Project hydration may overlap a canvas edit. The summary's graph fields
      // describe the graph in this response, not the earlier task lookup.
      task: { ...task, nodeCount: graph?.nodes.length ?? 0, hasGraph: graph !== null },
      project, messages: history.messages, chatRevision: history.revision, graph, runs,
    };
  }

  public getChatHistory(taskId: string): ChatHistorySnapshot | null {
    if (this.taskRepo.getChatHistory) return this.taskRepo.getChatHistory(taskId);
    return this.taskRepo.getById(taskId) ? { revision: 0, messages: this.taskRepo.listMessages(taskId) } : null;
  }

  public async createTask(input: CreateTaskRequest): Promise<TaskSummary> {
    const now = Date.now();
    const project = input.projectId != null
      ? this.projectService.requireRegisteredProject(input.projectId)
      : await this.projectService.ensureDefaultProject();

    const task: TaskSummary = {
      id: `task_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: project.id,
      title: input.title?.trim() || '新任务',
      status: 'idle',
      pinned: false,
      archived: false,
      nodeCount: 0,
      hasGraph: false,
      model: input.model?.trim() || project.defaultModel || '',
      createdAt: now,
      updatedAt: now,
    };

    this.taskRepo.save(task);
    this.eventBus.emit({ type: 'task.updated', timestamp: now, task });
    return task;
  }

  public updateTask(taskId: string, patch: UpdateTaskRequest): TaskSummary | null {
    const existing = this.taskRepo.getById(taskId);
    if (!existing) return null;
    if (patch.projectId !== undefined && patch.projectId !== existing.projectId) {
      const project = patch.projectId === null
        ? null
        : this.projectService.requireRegisteredProject(patch.projectId);
      const graph = this.graphService.getGraph(taskId);
      if (graph) {
        if (!project) throw new WorkspaceBindingError('已创建任务图，不能解除原项目绑定。');
        // A pre-upgrade orphan or mismatch may be repaired only by restoring its original root.
        assertGraphRoot(graph, project);
      }
    }
    const updated: TaskSummary = {
      ...existing,
      title: patch.title?.trim() ?? existing.title,
      projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      archived: patch.archived !== undefined ? patch.archived : existing.archived,
      model: patch.model !== undefined ? patch.model : existing.model,
      updatedAt: Date.now(),
    };
    this.taskRepo.save(updated);
    this.eventBus.emit({ type: 'task.updated', timestamp: Date.now(), task: updated });
    return updated;
  }

  public deleteTask(taskId: string): boolean {
    this.beforeDeleteHook?.(taskId);
    void this.graphService.cleanupTask(taskId);
    this.graphRepo.deleteByTaskId(taskId);
    return this.taskRepo.delete(taskId);
  }
}
