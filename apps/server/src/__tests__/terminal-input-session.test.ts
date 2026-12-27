import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphSchema } from '@orkeva/shared';
import { TerminalSessionManager } from '../infrastructure/tools/live-tool-runtime.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn,
}));
vi.mock('../infrastructure/tools/path-guard.js', () => ({
  resolveWorkspacePath: () => ({ absPath: 'synthetic-memory-workspace' }),
}));

class MemoryChild extends EventEmitter {
  readonly stdin = Object.assign(new EventEmitter(), { writable: true, write: vi.fn(() => true) });
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  // No PID: stopping this test fixture never runs process/OS code.
}

const text = 'literal terminal fixture';
const eol = process.platform === 'win32' ? '\r\n' : '\n';
const task = 'task-fixture';
const nodeId = 'terminal-fixture';
const pathname = `/${task}/nodes/${nodeId}/tool/input`;
const graph = () => GraphSchema.parse({
  id: 'graph-fixture', taskId: task, title: 'Synthetic graph', rootGoal: '',
  repoPath: 'synthetic-memory-workspace', createdAt: 1, updatedAt: 1, edges: [],
  nodes: [{ id: nodeId, type: 'tool', nodeKind: 'tool', title: 'Synthetic terminal', prompt: '',
    config: {}, position: { x: 0, y: 0 }, toolConfig: { toolKind: 'terminal' } }],
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

let manager: TerminalSessionManager;
beforeEach(() => {
  spawn.mockReset();
  manager = new TerminalSessionManager({ emit: vi.fn() });
});
afterEach(() => manager.shutdownAll());

function start(taskId = task, exactNode = nodeId) {
  const stream = new MemoryChild();
  spawn.mockReturnValueOnce(stream);
  const { sessionId } = manager.start({ taskId, nodeId: exactNode, repoPath: 'synthetic-memory-workspace' });
  if (!sessionId) throw new Error('Fixture did not get a server session identity');
  return { sessionId, stream: stream.stdin, child: stream };
}

describe('terminal input is tied to the current exact live stream', () => {
  it('refuses an absent or obsolete identity before any sink write and allows only the exact replacement identity', () => {
    const first = start();
    expect(manager.sendInput(task, nodeId, '', text)).toBe(false);
    expect(manager.sendInput(task, nodeId, 'not-issued', text)).toBe(false);
    expect(first.stream.write).not.toHaveBeenCalled();

    const replacement = start();
    expect(replacement.sessionId).not.toBe(first.sessionId);
    expect(manager.sendInput(task, nodeId, first.sessionId, text)).toBe(false);
    expect(first.stream.write).not.toHaveBeenCalled();
    expect(replacement.stream.write).not.toHaveBeenCalled();

    // Node streams return false for backpressure, not a rejected write.
    replacement.stream.write.mockReturnValueOnce(false);
    expect(manager.sendInput(task, nodeId, replacement.sessionId, text)).toBe(true);
    expect(replacement.stream.write).toHaveBeenCalledExactlyOnceWith(text + eol);
  });

  it('separates task/node pairs and preserves sibling task streams when a task stops', () => {
    const first = start('branch:private', 'shell');
    const second = start('branch', 'private:shell');
    const sibling = start('other', 'shell');
    expect(manager.sendInput('branch', 'private:shell', first.sessionId, text)).toBe(false);
    expect(manager.sendInput('other', 'shell', first.sessionId, text)).toBe(false);
    manager.stopByTask('branch');
    expect(manager.sendInput('branch', 'private:shell', second.sessionId, text)).toBe(false);
    expect(manager.sendInput('branch:private', 'shell', first.sessionId, text + '\n')).toBe(true);
    expect(manager.sendInput('other', 'shell', sibling.sessionId, text)).toBe(true);
    expect(first.stream.write).toHaveBeenCalledExactlyOnceWith(text + '\n');
    expect(second.stream.write).not.toHaveBeenCalled();
    expect(sibling.stream.write).toHaveBeenCalledExactlyOnceWith(text + eol);
  });

  it('returns false for closed and unwritable streams, and handles a synchronous stream failure', () => {
    const current = start();
    current.stream.writable = false;
    expect(manager.sendInput(task, nodeId, current.sessionId, text)).toBe(false);
    expect(current.stream.write).not.toHaveBeenCalled();
    current.stream.writable = true;
    current.stream.write.mockImplementationOnce(() => { throw new Error('synthetic stream stopped'); });
    expect(manager.sendInput(task, nodeId, current.sessionId, text)).toBe(false);
    expect(current.stream.write).toHaveBeenCalledExactlyOnceWith(text + eol);
    current.child.emit('close', 0);
    expect(manager.sendInput(task, nodeId, current.sessionId, text)).toBe(false);
    expect(current.stream.write).toHaveBeenCalledTimes(1);
  });
});

function routeFixture() {
  let latest = graph();
  const entered = deferred();
  const unblock = deferred();
  const getNodeWorkspace = vi.fn(async () => {
    entered.resolve();
    await unblock.promise;
    return 'synthetic-memory-workspace';
  });
  const requireWorkspace = vi.fn();
  const service = {
    getGraph: () => latest,
    getNodeWorkspace,
    requireWorkspace,
  } as unknown as GraphService;
  const app = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service, {
    terminalManager: manager,
  } as Parameters<typeof createTaskRoutes>[3]);
  return {
    entered, unblock, getNodeWorkspace, requireWorkspace,
    replace: (replacement: ReturnType<typeof graph>) => { latest = replacement; },
    get graph() { return latest; },
    post: (body: unknown) => app.request(pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }),
  };
}

describe('terminal input route under an asynchronous workspace guard', () => {
  it('rejects a session replaced during the workspace wait, and explicitly accepts only the new exact session', async () => {
    const route = routeFixture();
    const first = start();
    const delayed = route.post({ sessionId: first.sessionId, data: text });
    await route.entered.promise;
    expect(route.requireWorkspace).not.toHaveBeenCalled();
    const next = start();
    route.unblock.resolve();

    const stale = await delayed;
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual({ ok: false });
    expect(route.requireWorkspace).toHaveBeenCalledExactlyOnceWith(task);
    expect(first.stream.write).not.toHaveBeenCalled();
    expect(next.stream.write).not.toHaveBeenCalled();

    const accepted = await route.post({ sessionId: next.sessionId, data: text });
    expect(await accepted.json()).toEqual({ ok: true });
    expect(route.requireWorkspace).toHaveBeenCalledTimes(2);
    expect(next.stream.write).toHaveBeenCalledExactlyOnceWith(text + eol);
  });

  it.each(['graph', 'node', 'fork binding'] as const)('rejects an opening %s replaced while the route waits', async target => {
    const route = routeFixture();
    const session = start();
    const delayed = route.post({ sessionId: session.sessionId, data: text });
    await route.entered.promise;
    if (target === 'graph') route.replace(graph()); // Even if a reloaded graph has the same persisted ID.
    else if (target === 'node') route.graph.nodes = graph().nodes;
    else route.graph.nodes[0]!.meta = { forkRootId: 'new-root', worktreePath: 'synthetic-other-worktree' };
    route.unblock.resolve();
    expect(await (await delayed).json()).toEqual({ ok: false });
    expect(session.stream.write).not.toHaveBeenCalled();
  });

  it('rejects malformed session payloads and a non-terminal node before even resolving a workspace', async () => {
    const route = routeFixture();
    const session = start();
    for (const body of [
      { data: text }, { sessionId: '', data: text }, { sessionId: ' ', data: text },
      { sessionId: '['.repeat(257), data: text }, { sessionId: session.sessionId, data: 123 },
      { sessionId: session.sessionId, data: text, nodeId: 'other' },
    ]) {
      expect((await route.post(body)).status).toBe(400);
    }
    route.graph.nodes[0]!.toolConfig = { toolKind: 'database' };
    expect((await route.post({ sessionId: session.sessionId, data: text })).status).toBe(404);
    expect(route.getNodeWorkspace).not.toHaveBeenCalled();
    expect(route.requireWorkspace).not.toHaveBeenCalled();
    expect(session.stream.write).not.toHaveBeenCalled();
  });
});
