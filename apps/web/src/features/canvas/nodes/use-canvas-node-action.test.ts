import { GraphSchema, NodeSchema, ToolNodeSnapshotSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { canRunCanvasTool, captureCanvasNodeAction, createCanvasNodeActions, settleCanvasNodeAction } from './use-canvas-node-action';

const running = NodeSchema.parse({
  id: 'source', type: 'tool', nodeKind: 'tool', title: 'Manuscript', prompt: '', position: { x: 0, y: 0 },
  toolConfig: { toolKind: 'terminal' }, toolSnapshot: { status: 'running' },
});
const fork = { ...running, id: 'new-fork' };
const graph = GraphSchema.parse({
  id: 'graph-a', taskId: 'task-a', title: 'Fixture', repoPath: '', rootGoal: '',
  createdAt: 10, updatedAt: 11, nodes: [running], edges: [],
});
const shown = {
  activeTaskId: 'task-a',
  graph,
  loadingTask: false,
  getTaskVisit: () => 1,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function mockApi() {
  return {
    forkNode: vi.fn(async (): Promise<{ node: typeof running }> => ({ node: fork })),
    stopToolNode: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
    runToolNode: vi.fn(async () => ({ snapshot: ToolNodeSnapshotSchema.parse({ status: 'running' }) })),
    resolveDecision: vi.fn(async (): Promise<{ node: typeof running }> => ({ node: running })),
  };
}

describe('canvas node mutation acknowledgements', () => {
  it('requires a different confirmed node ID, never the source or a missing response', async () => {
    const api = mockApi();
    const origin = captureCanvasNodeAction(shown, running.id, 'fork')!;
    await expect(settleCanvasNodeAction(origin, 'fork', () => shown, api)).resolves.toBe('accepted');
    expect(api.forkNode).toHaveBeenCalledExactlyOnceWith('task-a', 'source');
    expect(api.stopToolNode).not.toHaveBeenCalled();

    api.forkNode.mockResolvedValueOnce({ node: running }).mockResolvedValueOnce({ node: { ...running, id: '' } });
    await expect(settleCanvasNodeAction(origin, 'fork', () => shown, api)).resolves.toBe('rejected');
    await expect(settleCanvasNodeAction(origin, 'fork', () => shown, api)).resolves.toBe('rejected');
  });

  it('settles transport failure and an explicitly refused stop without exposing the error or retrying', async () => {
    const api = mockApi();
    const forkOrigin = captureCanvasNodeAction(shown, running.id, 'fork')!;
    api.forkNode.mockRejectedValueOnce(new Error('private tool details'));
    await expect(settleCanvasNodeAction(forkOrigin, 'fork', () => shown, api)).resolves.toBe('rejected');
    expect(api.forkNode).toHaveBeenCalledTimes(1);

    const stopOrigin = captureCanvasNodeAction(shown, running.id, 'stop')!;
    api.stopToolNode.mockResolvedValueOnce({ ok: false });
    await expect(settleCanvasNodeAction(stopOrigin, 'stop', () => shown, api)).resolves.toBe('rejected');
    expect(api.stopToolNode).toHaveBeenCalledExactlyOnceWith('task-a', 'source');
  });

  it('can acknowledge a stop after an earlier stream update, without starting another request on a stopped node', async () => {
    let state = shown;
    const wait = deferred<{ ok: boolean }>();
    const api = mockApi();
    api.stopToolNode.mockReturnValueOnce(wait.promise);
    const origin = captureCanvasNodeAction(state, running.id, 'stop')!;
    const result = settleCanvasNodeAction(origin, 'stop', () => state, api);
    const stopped = NodeSchema.parse({ ...running, toolSnapshot: { status: 'idle' } });
    state = { ...shown, graph: { ...graph, updatedAt: 12, nodes: [stopped] } };
    wait.resolve({ ok: true });
    await expect(result).resolves.toBe('accepted');

    expect(captureCanvasNodeAction(state, running.id, 'stop')).toBeNull();
    await expect(settleCanvasNodeAction(origin, 'stop', () => state, api)).resolves.toBe('obsolete');
    expect(api.stopToolNode).toHaveBeenCalledTimes(1);
  });

  it('shares one request across toolbar and menu activation and releases after settlement', async () => {
    const wait = deferred<{ node: typeof running }>();
    const api = mockApi();
    const publish = vi.fn();
    api.forkNode.mockReturnValueOnce(wait.promise);
    const actions = createCanvasNodeActions(() => shown, publish, api);
    const original = actions.run(running.id, 'fork', 'Manuscript', false);
    await actions.run(running.id, 'fork', 'Manuscript', false);
    expect(api.forkNode).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    wait.reject(new Error('/unpublished/tool/secrets'));
    await original;
    expect(publish).toHaveBeenCalledExactlyOnceWith('Could not fork node: Manuscript', { kind: 'error', announce: true });

    await actions.run(running.id, 'fork', '稿件', true);
    expect(api.forkNode).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith('已创建分叉：稿件', { kind: 'success', announce: true });
  });

  it('can bind shared stop feedback to the initiating workbench generation without losing the shared lease', async () => {
    const wait = deferred<{ ok: boolean }>();
    const api = mockApi();
    api.stopToolNode.mockReturnValueOnce(wait.promise);
    const publish = vi.fn();
    const actions = createCanvasNodeActions(() => shown, publish, api);
    let ownsOpening = true;
    const old = actions.run(running.id, 'stop', 'Manuscript', false, undefined, undefined, () => ownsOpening);
    ownsOpening = false;
    await actions.run(running.id, 'stop', 'Manuscript', false);
    expect(api.stopToolNode).toHaveBeenCalledTimes(1);
    wait.reject(new Error('private backend'));
    await old;
    expect(publish).not.toHaveBeenCalled();

    api.stopToolNode.mockResolvedValueOnce({ ok: false });
    await actions.run(running.id, 'stop', 'Manuscript', false, undefined, undefined, () => true);
    expect(publish).toHaveBeenCalledExactlyOnceWith('Could not stop tool: Manuscript', { kind: 'error', announce: true });

    api.stopToolNode.mockResolvedValueOnce({ ok: false });
    const publishInModal = vi.fn();
    await actions.run(running.id, 'stop', 'Manuscript', false, undefined, undefined, () => true, publishInModal);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publishInModal).toHaveBeenCalledExactlyOnceWith('Could not stop tool: Manuscript', { kind: 'error', announce: true });
  });

  it('allows a configured default terminal once and rejects a 200 tool-error snapshot', async () => {
    const idle = { ...running, toolSnapshot: ToolNodeSnapshotSchema.parse({ status: 'idle' }) };
    const state = { ...shown, graph: { ...graph, nodes: [idle] } };
    const api = mockApi();
    const publish = vi.fn();
    const record = vi.fn();
    const wait = deferred<Awaited<ReturnType<typeof api.runToolNode>>>();
    api.runToolNode.mockReturnValueOnce(wait.promise);
    const actions = createCanvasNodeActions(() => state, publish, api, record);
    const led = actions.run(idle.id, 'run', idle.title, false);
    await actions.run(idle.id, 'run', idle.title, false);
    expect(api.runToolNode).toHaveBeenCalledExactlyOnceWith('task-a', 'source');
    expect(publish).not.toHaveBeenCalled();
    wait.resolve({ snapshot: ToolNodeSnapshotSchema.parse({ status: 'error' }) });
    await led;
    expect(record).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledExactlyOnceWith('Could not run tool: Manuscript', { kind: 'error', announce: true });

    await actions.run(idle.id, 'run', idle.title, false);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ nodeId: idle.id }),
      expect.objectContaining({ kind: 'run', accepted: expect.objectContaining({ status: 'running' }) }));
    expect(publish).toHaveBeenLastCalledWith('Tool run accepted: Manuscript', { kind: 'success', announce: true });
    expect(canRunCanvasTool(running)).toBe(false);
    expect(canRunCanvasTool({ ...idle, toolConfig: undefined })).toBe(false);
    expect(canRunCanvasTool({ ...idle, toolConfig: { toolKind: 'http_client', url: ' ' } })).toBe(false);
    expect(canRunCanvasTool(idle)).toBe(true); // intentionally blank interactive shell command
  });

  it.each([
    ['new visit to the same task', { ...shown, getTaskVisit: () => 3 }],
    ['new generation of the same graph', { ...shown, graph: { ...graph, createdAt: 12 } }],
    ['source node removed', { ...shown, graph: { ...graph, nodes: [] } }],
  ])('suppresses acknowledgements and failures in a %s', async (_, destination) => {
    let state = shown;
    const wait = deferred<{ node: typeof running }>();
    const pendingStop = deferred<{ ok: boolean }>();
    const api = mockApi();
    api.forkNode.mockReturnValueOnce(wait.promise);
    api.stopToolNode.mockReturnValueOnce(pendingStop.promise);
    const forkOrigin = captureCanvasNodeAction(state, running.id, 'fork')!;
    const stopOrigin = captureCanvasNodeAction(state, running.id, 'stop')!;
    const forkResult = settleCanvasNodeAction(forkOrigin, 'fork', () => state, api);
    const stopResult = settleCanvasNodeAction(stopOrigin, 'stop', () => state, api);
    state = destination;
    wait.resolve({ node: fork });
    pendingStop.reject(new Error('private tool details'));
    await expect(forkResult).resolves.toBe('obsolete');
    await expect(stopResult).resolves.toBe('obsolete');
  });
});
