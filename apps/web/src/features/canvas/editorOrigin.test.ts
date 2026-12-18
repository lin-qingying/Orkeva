import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Graph } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { afterEditorRead, editorCurrent, getEditorOrigin, requireEditor, sameEditorOwner } from './editorOrigin';

const lease = () => ({ taskId: 'a', visit: 1, generation: 1 });
const graph = { id: 'g', taskId: 'a', nodes: [{ id: 'n' }], edges: [{ id: 'e' }] } as Graph;
const trusted = (revision: number, value: Graph | null = graph) => ({
  phase: 'trusted' as const, taskId: 'a', visit: 1, snapshot: { revision, generation: 1, graph: value },
});
const refresh = () => useGraphStore.setState({
  graph: null, canvasSync: { phase: 'pending', stage: 'snapshot', taskId: 'a', visit: 1, lastTrusted: trusted(1).snapshot },
});

describe('canvas editor command origin', () => {
  let restore: () => void;
  beforeEach(() => {
    const oldGraph = useGraphStore.getState(), oldLayout = useLayoutStore.getState();
    restore = () => { useGraphStore.setState(oldGraph, true); useLayoutStore.setState(oldLayout, true); };
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'a' } });
    useGraphStore.setState({ activeTaskId: 'a', canvasLease: lease(), canvasSync: trusted(1), durableCanvasGraph: graph, graph });
  });
  afterEach(() => restore());

  it('admits only members at dispatch, while a confirmed empty canvas permits first creation', () => {
    const origin = getEditorOrigin();
    expect(editorCurrent(origin, { edge: 'e' })).toBe(true);
    expect(() => requireEditor(origin, { node: 'missing' })).toThrow();
    useGraphStore.setState({ canvasSync: trusted(2, null), durableCanvasGraph: null, graph: null });
    expect(editorCurrent(origin)).toBe(true);
    expect(editorCurrent(origin, { node: 'n' })).toBe(false);
  });

  it('does not start new writes while pending; a continuation can finish only after confirmation', async () => {
    const origin = getEditorOrigin();
    refresh();
    expect(editorCurrent(origin)).toBe(false);
    const a = afterEditorRead(origin, { node: 'n' });
    const b = afterEditorRead(origin, { node: 'removed' });
    useGraphStore.setState({ canvasSync: trusted(2), graph });
    await expect(a).resolves.toBe(true);
    await expect(b).resolves.toBe(false);
  });

  it('never rebinds an outstanding continuation to another visit, even A→B→A', async () => {
    const origin = getEditorOrigin();
    refresh();
    const pending = afterEditorRead(origin);
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'b' } });
    useGraphStore.setState({ canvasLease: lease(), canvasSync: trusted(2), graph });
    useLayoutStore.setState({ route: { kind: 'task', taskId: 'a' } });
    await expect(pending).resolves.toBe(false);
    expect(sameEditorOwner(origin)).toBe(false);
    expect(editorCurrent(getEditorOrigin())).toBe(true);
  });

  it('cancels on retry or generation change, without retrying commands', async () => {
    const origin = getEditorOrigin();
    refresh();
    const a = afterEditorRead(origin);
    useGraphStore.setState({ canvasSync: { phase: 'retry', taskId: 'a', visit: 1, reason: 'timeout', lastTrusted: trusted(1).snapshot } });
    await expect(a).resolves.toBe(false);
    useGraphStore.setState({ canvasLease: { ...lease(), generation: 2 }, canvasSync: trusted(3) });
    expect(editorCurrent(origin)).toBe(false);
  });

  it('does not gate legacy commands or turn an old legacy closure into a verified canvas action', () => {
    useGraphStore.setState({ canvasSync: null, canvasLease: null });
    const origin = getEditorOrigin();
    expect(editorCurrent(origin, { node: 'unknown' })).toBe(true);
    useGraphStore.setState({ canvasSync: trusted(3), canvasLease: lease() });
    expect(editorCurrent(origin)).toBe(false);
  });
});
