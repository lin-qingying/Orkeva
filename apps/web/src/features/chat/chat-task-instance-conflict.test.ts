import { describe, expect, it, vi } from 'vitest';
import { createChatTaskInstanceConflicts } from './chat-task-instance-conflict';

describe('task instance conflict feedback', () => {
  it('persists the exact retired record across editors without blocking a replacement or unrelated task', () => {
    const conflicts = createChatTaskInstanceConflicts();
    const old = { id: 'task', createdAt: 10 };
    const listener = vi.fn();
    const unsubscribe = conflicts.subscribe(listener);
    expect(conflicts.has(old)).toBe(false);
    conflicts.mark(old);
    expect(conflicts.has({ ...old })).toBe(true);
    expect(conflicts.has({ ...old, createdAt: 20 })).toBe(false);
    expect(conflicts.has({ ...old, id: 'other' })).toBe(false);
    expect(conflicts.has(null)).toBe(false);
    conflicts.mark(old);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    conflicts.mark({ ...old, id: 'other' });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
