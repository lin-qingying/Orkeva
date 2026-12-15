import type { EventBusPort, GraphRepository, TaskRepository } from '@orkeva/core';
import type {
  CreateTaskRequest,
  TaskDetailResponse,
  TaskSummary,
  UpdateTaskRequest,
} from '@orkeva/shared';
import type { GraphService } from './graph-service.js';
import type { ProjectService } from './project-service.js';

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

  public listTasks(projectId?: string | null): TaskSummary[] {
    return this.taskRepo.list(projectId);
  }

  public async getTaskDetail(taskId: string): Promise<TaskDetailResponse | null> {
    const task = this.taskRepo.getById(taskId);
    if (!task) return null;
    const project = task.projectId ? await this.projectService.getProject(task.projectId) : null;
    const messages = this.taskRepo.listMessages(taskId);
    const graph = this.graphService.getGraph(taskId);
    const runs = this.graphService.getRuns(taskId);
    return { task, project, messages, graph, runs };
  }

  public async createTask(input: CreateTaskRequest): Promise<TaskSummary> {
    const now = Date.now();
    const project = input.projectId
      ? await this.projectService.getProject(input.projectId)
      : await this.projectService.ensureDefaultProject();

    const task: TaskSummary = {
      id: `task_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: project?.id ?? null,
      title: input.title?.trim() || '新任务',
      status: 'idle',
      pinned: false,
      archived: false,
      nodeCount: 0,
      hasGraph: false,
      model: input.model?.trim() || project?.defaultModel || '',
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
