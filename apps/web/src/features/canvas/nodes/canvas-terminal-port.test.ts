import { NodeSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { captureCanvasTerminalPort, openCanvasTerminalPort } from './canvas-terminal-port';

const port = 31871;
const base = { title: 'Synthetic target', type: 'tool' as const, nodeKind: 'tool' as const,
  position: { x: 1, y: 1 }, prompt: '' };
const source = NodeSchema.parse({ ...base, id: 'terminal-a', toolConfig: { toolKind: 'terminal' },
  toolSnapshot: { status: 'running', ports: [port], sessionId: 'term-fixture-a' } });
const browser = NodeSchema.parse({ ...base, id: 'browser-fixture-a',
  toolConfig: { toolKind: 'browser', url: `http://localhost:${port}` } });
const probe = { snapshot: { status: 'ok' as const, ports: [], logTail: [], consoleErrors: [], networkErrors: [] } };

function fixture({ hasBrowser = false } = {}) {
  const state = {
    activeTaskId: 'task-a', getTaskVisit: () => 1, loadingTask: false,
    graph: { taskId: 'task-a', id: 'graph-a', createdAt: 1, nodes: hasBrowser ? [source, browser] : [source] },
    activeToolWorkbenchNodeId: null as string | null, toolWorkbenchOpening: 5,
  };
  const opening = captureCanvasTerminalPort(state, source.id, port);
  if (!opening) throw new Error('Initial synthetic port unavailable');
  const api = { appendNode: vi.fn(async () => ({ node: browser })), runToolNode: vi.fn(async () => probe) };
  const controls = {
    read: () => state, ownsFocus: vi.fn(() => true), api,
    reconcile: vi.fn(async () => { state.graph.nodes = [source, browser]; }), show: vi.fn(),
  };
  return { state, opening, api, controls };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { resolve, promise };
}

describe('opening a terminal port in the canvas', () => {
  it('checks the actual detected integer port and only opens its confirmed loopback browser node', async () => {
    const { state, opening, api, controls } = fixture();
    for (const unavailable of [0, 65536, port + 1, port + .1]) {
      expect(captureCanvasTerminalPort(state, source.id, unavailable)).toBeNull();
    }
    await expect(openCanvasTerminalPort(opening, controls)).resolves.toBe('opened');
    expect(api.appendNode).toHaveBeenCalledExactlyOnceWith('task-a', source.id, expect.objectContaining({
      autoRun: false, toolConfig: { toolKind: 'browser', url: `http://localhost:${port}`, viewport: 'desktop' },
    }));
    expect(api.runToolNode).toHaveBeenCalledExactlyOnceWith('task-a', browser.id);
    expect(controls.reconcile).toHaveBeenCalledTimes(1);
    expect(controls.show).toHaveBeenCalledExactlyOnceWith(browser.id);
  });

  it.each(['new dialog', 'reopened origin', 'new graph', 'new terminal session', 'new focus'])('ignores an acknowledged first stage after %s', async change => {
    const { state, opening, api, controls } = fixture();
    const pending = deferred<{ node: typeof browser }>();
    api.appendNode.mockReturnValueOnce(pending.promise);
    const action = openCanvasTerminalPort(opening, controls);
    switch (change) {
      case 'new dialog': state.activeToolWorkbenchNodeId = 'tool-b'; break;
      case 'reopened origin': state.toolWorkbenchOpening += 1; break;
      case 'new graph': state.graph.createdAt += 1; break;
      case 'new terminal session': state.graph.nodes = [{ ...source, toolSnapshot: { ...source.toolSnapshot!, sessionId: 'other-term' } }]; break;
      case 'new focus': controls.ownsFocus.mockReturnValue(false); break;
    }
    pending.resolve({ node: browser });
    await expect(action).resolves.toBe('obsolete');
    expect(api.runToolNode).not.toHaveBeenCalled();
    expect(controls.reconcile).not.toHaveBeenCalled();
    expect(controls.show).not.toHaveBeenCalled();
  });

  it('does not open a second-stage response after a view change or use an unexpected returned node', async () => {
    const { state, opening, api, controls } = fixture({ hasBrowser: true });
    api.appendNode.mockResolvedValueOnce({ node: source });
    await expect(openCanvasTerminalPort(opening, controls)).resolves.toBe('failed');
    expect(api.runToolNode).not.toHaveBeenCalled();

    const pending = deferred<typeof probe>();
    api.runToolNode.mockReturnValueOnce(pending.promise);
    const action = openCanvasTerminalPort(opening, controls);
    await Promise.resolve();
    expect(api.runToolNode).toHaveBeenCalledTimes(1);
    state.toolWorkbenchOpening += 1;
    pending.resolve(probe);
    await expect(action).resolves.toBe('obsolete');
    expect(controls.show).not.toHaveBeenCalled();
  });

  it('does not run when the acknowledged browser is no longer the exact expected node', async () => {
    const { state, opening, api, controls } = fixture({ hasBrowser: true });
    state.graph.nodes = [source, { ...browser, toolConfig: { ...browser.toolConfig!, url: 'http://localhost:1' } }];
    controls.reconcile.mockResolvedValueOnce(undefined);
    await expect(openCanvasTerminalPort(opening, controls)).resolves.toBe('failed');
    expect(api.runToolNode).not.toHaveBeenCalled();
    expect(controls.show).not.toHaveBeenCalled();
  });

  it('fails the owning action without retrying or opening after rejection, but accepts a new deliberate action', async () => {
    const { opening, api, controls } = fixture({ hasBrowser: true });
    api.appendNode.mockRejectedValueOnce(new Error('Private fixture failure'));
    await expect(openCanvasTerminalPort(opening, controls)).resolves.toBe('failed');
    expect(api.appendNode).toHaveBeenCalledTimes(1);
    expect(api.runToolNode).not.toHaveBeenCalled();
    expect(controls.show).not.toHaveBeenCalled();
    await expect(openCanvasTerminalPort(opening, controls)).resolves.toBe('opened');
    expect(api.appendNode).toHaveBeenCalledTimes(2);
    expect(api.runToolNode).toHaveBeenCalledTimes(1);
    expect(controls.reconcile).not.toHaveBeenCalled();
  });
});
