import { TaskSummarySchema, type TaskSummary, type UpdateTaskRequest } from '@orkeva/shared';

export type TaskIdentity = Pick<TaskSummary, 'id' | 'createdAt'>;

export function sameTaskRecord(a: TaskIdentity, b: TaskIdentity): boolean {
  return a.id === b.id && a.createdAt === b.createdAt;
}
export const taskRecordKey = (task: TaskSummary) => JSON.stringify([task.id, task.createdAt]);

const fields = ['title', 'projectId', 'pinned', 'archived', 'model'] as const;
export function taskContainsUpdate(task: TaskSummary, patch: UpdateTaskRequest): boolean {
  return fields.every(field => {
    const expected = patch[field];
    return expected === undefined || task[field] === (field === 'title' && typeof expected === 'string' ? expected.trim() : expected);
  });
}
export function readTaskUpdateAcknowledgement(response: unknown, opening: TaskSummary, patch: UpdateTaskRequest): TaskSummary | null {
  if (!response || typeof response !== 'object' || !('task' in response) || !response.task ||
      typeof response.task !== 'object' || fields.some(field => patch[field] !== undefined &&
        Object.getOwnPropertyDescriptor(response.task, field)?.value === undefined)) return null;
  const parsed = TaskSummarySchema.safeParse(response.task);
  return parsed.success && sameTaskRecord(parsed.data, opening) && parsed.data.updatedAt >= opening.updatedAt &&
    taskContainsUpdate(parsed.data, patch) ? parsed.data : null;
}
