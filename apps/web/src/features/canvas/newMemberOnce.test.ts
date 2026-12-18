import type { Graph, GraphNode } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { getEditorOrigin } from './editorOrigin';
import { beginNewMemberOnce } from './newMemberOnce';

const member = { id: 'created', type: 'tool', nodeKind: 'tool', toolConfig: { toolKind: 'browser' } } as GraphNode;
const graph = (...nodes: GraphNode[]) => ({ id: 'g', taskId: 'a', nodes, edges: [] }) as unknown as Graph;
const lease = (generation = 1) => ({ taskId: 'a', visit: 1, generation });
const trusted = (revision: number, value: Graph | null, generation = 1) => ({
  phase: 'trusted' as const, taskId: 'a', visit: 1, snapshot: { revision, generation, graph: value },
});
const accept = (revision: number, value: Graph | null, generation = 1) => useGraphStore.setState({
  canvasSync: trusted(revision, value, generation), durableCanvasGraph: value,
});
const pending = (stage: 'snapshot' | 'connection' = 'snapshot') => useGraphStore.setState({
  canvasSync: { phase: 'pending', stage, taskId: 'a', visit: 1, lastTrusted: trusted(1, graph()).snapshot },
});
const ticket = () => beginNewMemberOnce(getEditorOrigin(), 'tool', 'browser')!;
const expectWaiting = async (action: ReturnType<typeof vi.fn>) => {
  await Promise.resolve();
  expect(action).not.toHaveBeenCalled();
};

describe('one confirmed follow-up to an admitted create', () => {
  let restore: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    const oldGraph = useGraphStore.getState(), oldLayout = useLayoutStore.getState();
    restore = () => { useGraphStore.setState(oldGraph, true); useLayoutStore.setState(oldLayout, true); };
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'a' } });
    useGraphStore.setState({ activeTaskId: 'a', canvasLease: lease() });
    accept(1, graph());
  });
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });

  it('waits for an actually present newer member if HTTP is first, then follows once', async () => {
    const pendingCreate = ticket();
    const action = vi.fn();
    const finish = pendingCreate.finish(member, action);
    await expectWaiting(action);
    pending();
    accept(2, graph()); // An unrelated newer version is not a rejection or admission.
    await expectWaiting(action);
    pending();
    accept(3, graph(member));
    await expect(finish).resolves.toBe(true);
    await expect(pendingCreate.finish(member, action)).resolves.toBe(false);
    expect(action).toHaveBeenCalledExactlyOnceWith('created');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('accepts the confirmed member that arrived before the POST response', async () => {
    const pendingCreate = ticket();
    pending();
    accept(2, graph(member));
    const action = vi.fn();
    await expect(pendingCreate.finish(member, action)).resolves.toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith('created');
  });

  it('does not spend the wait budget while the already admitted HTTP write is outstanding', async () => {
    const pendingCreate = ticket();
    await vi.advanceTimersByTimeAsync(20_000);
    pending();
    accept(2, graph(member));
    const action = vi.fn();
    await expect(pendingCreate.finish(member, action)).resolves.toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith('created');
  });

  it('does not adopt an ID that existed before create or matches only a type mismatch', async () => {
    accept(1, graph(member));
    const action = vi.fn();
    await expect(ticket().finish(member, action)).resolves.toBe(false);
    accept(2, graph());
    const wrong = ticket().finish(member, action);
    accept(3, graph({ ...member, toolConfig: { toolKind: 'terminal' } }));
    await expectWaiting(action);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(wrong).resolves.toBe(false);
    expect(action).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels across A→B→A even if the HTTP finishes only after returning to A', async () => {
    const pendingCreate = ticket();
    const action = vi.fn();
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'b' } });
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'a' } });
    accept(2, graph(member));
    await expect(pendingCreate.finish(member, action)).resolves.toBe(false);
    expect(action).not.toHaveBeenCalled();
  });

  it('cancels upon disconnect, retry or a changed generation, and never restarts', async () => {
    const action = vi.fn();
    let wait = ticket().finish(member, action);
    pending('connection');
    accept(2, graph(member));
    await expect(wait).resolves.toBe(false);

    accept(3, graph());
    wait = ticket().finish(member, action);
    useGraphStore.setState({
      canvasSync: { phase: 'retry', reason: 'timeout', taskId: 'a', visit: 1, lastTrusted: trusted(3, graph()).snapshot },
    });
    await expect(wait).resolves.toBe(false);

    useGraphStore.setState({ canvasLease: lease(0) });
    accept(4, null, 0);
    wait = ticket().finish(member, action);
    useGraphStore.setState({ canvasLease: lease(1) });
    accept(5, graph(member));
    await expect(wait).resolves.toBe(false);
    expect(action).not.toHaveBeenCalled();
  });

  it('rechecks just before dispatch instead of allowing a synchronous later invalidation', async () => {
    const action = vi.fn();
    const wait = ticket().finish(member, action);
    accept(2, graph(member));
    pending();
    await expect(wait).resolves.toBe(false);
    expect(action).not.toHaveBeenCalled();
  });

  it('performs the legacy follow-up with no coherent read', async () => {
    useGraphStore.setState({ canvasSync: null });
    const action = vi.fn();
    await expect(ticket().finish(member, action)).resolves.toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith('created');
  });
});
