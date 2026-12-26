import { tablePreviewQuery } from './tool-workbench-session';
import { GraphSchema, NodeSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { createActionLeases } from '../../components/ui/action-leases';
import { useGraphStore } from '../../stores/graphStore';
import {
  acceptedTerminalInput, confirmedFixNode, currentToolWorkbenchNode, runningTerminalSession,
  sameToolReturnSurface, sameWorkbenchRuntime, settleTerminalInputDraft, workbenchLeaseKey, type ToolWorkbenchOpening,
} from './tool-workbench-session';

const terminal = NodeSchema.parse({
  id: 'terminal-a', type: 'tool', nodeKind: 'tool', title: 'Fixture terminal', prompt: '', position: { x: 0, y: 0 },
  toolConfig: { toolKind: 'terminal', command: 'fixture default' }, toolSnapshot: { status: 'running', sessionId: 'session-a' },
});

const graph = GraphSchema.parse({
  id: 'graph-a', taskId: 'task-a', title: 'Fixture', repoPath: '', rootGoal: '',
  createdAt: 10, updatedAt: 11, nodes: [terminal], edges: [],
});
const opening: ToolWorkbenchOpening = {
  visit: { taskId: 'task-a', graphId: 'graph-a', graphCreatedAt: 10, visit: 4 },
  nodeId: terminal.id, generation: 12, toolKind: 'terminal',
};
const state = {
  activeToolWorkbenchNodeId: terminal.id, toolWorkbenchOpening: 12, activeTaskId: 'task-a',
  graph, loadingTask: false, getTaskVisit: () => 4,
};

describe('tool workbench opening and terminal transport', () => {
  it('keeps a direct editor independent of the active return surface', () => {
    const origin = { selectedNodeId: 'existing-inspector', selectedEdgeId: null, boxMoveSelection: null,
      reviewInputInspection: null, inspectorTab: 'config', activeToolWorkbenchNodeId: null, toolWorkbenchOpening: 1 };
    expect(sameToolReturnSurface(origin, { ...origin })).toBe(true);
    for (const changed of [
      { ...origin, selectedNodeId: 'new-selection' }, { ...origin, selectedEdgeId: 'edge-a' },
      { ...origin, boxMoveSelection: { nodeIds: ['a'] } }, { ...origin, reviewInputInspection: {} },
      { ...origin, inspectorTab: 'execution' }, { ...origin, activeToolWorkbenchNodeId: 'new-modal' },
      { ...origin, toolWorkbenchOpening: 2 },
    ]) expect(sameToolReturnSurface(origin, changed)).toBe(false);
  });

  it('owns only the same workbench opening, exact graph visit and current node/tool kind', () => {
    expect(currentToolWorkbenchNode(opening, state)?.id).toBe(terminal.id);
    for (const stale of [
      { ...state, activeToolWorkbenchNodeId: null },
      { ...state, activeToolWorkbenchNodeId: 'another-tool' },
      { ...state, toolWorkbenchOpening: 14 },
      { ...state, getTaskVisit: () => 5 },
      { ...state, loadingTask: true },
      { ...state, graph: { ...graph, createdAt: 18 } },
      { ...state, graph: { ...graph, nodes: [] } },
    ]) expect(currentToolWorkbenchNode(opening, stale)).toBeUndefined();
    expect(currentToolWorkbenchNode({ ...opening, toolKind: 'database' }, state)).toBeUndefined();
  });

  it('increments only on real openings including a synchronous close/reopen of the same shape', () => {
    const store = useGraphStore.getState();
    const originalId = store.activeToolWorkbenchNodeId;
    const originalGeneration = store.toolWorkbenchOpening;
    try {
      store.openToolWorkbench('fixture-popup');
      const first = useGraphStore.getState().toolWorkbenchOpening;
      expect(first).toBe(originalGeneration + 1);
      store.openToolWorkbench('fixture-popup');
      expect(useGraphStore.getState().toolWorkbenchOpening).toBe(first);
      store.closeToolWorkbench();
      store.openToolWorkbench('fixture-popup');
      expect(useGraphStore.getState().toolWorkbenchOpening).toBe(first + 1);
      store.openToolWorkbench('fixture-b');
      store.openToolWorkbench('fixture-popup');
      expect(useGraphStore.getState().toolWorkbenchOpening).toBe(first + 3);
    } finally {
      useGraphStore.setState({ activeToolWorkbenchNodeId: originalId, toolWorkbenchOpening: originalGeneration });
    }
  });

  it('only sends against a running terminal with an actual opaque process session', () => {
    expect(runningTerminalSession(terminal)).toBe('session-a');
    const snapshot = terminal.toolSnapshot!;
    for (const node of [
      { ...terminal, toolSnapshot: { ...snapshot, sessionId: '' } },
      { ...terminal, toolSnapshot: { ...snapshot, sessionId: '   ' } },
      { ...terminal, toolSnapshot: { ...snapshot, status: 'idle' as const } },
      { ...terminal, toolConfig: { ...terminal.toolConfig!, toolKind: 'browser' as const } },
    ]) expect(runningTerminalSession(node)).toBeUndefined();
  });

  it('keeps the transport lease through reopening but does not block a truly replaced session', () => {
    const nextOpening = { ...opening, generation: opening.generation + 1,
      visit: { ...opening.visit, visit: opening.visit.visit + 2 } };
    const key = workbenchLeaseKey(opening, 'stdin', 'session-a');
    expect(workbenchLeaseKey(nextOpening, 'stdin', 'session-a')).toBe(key);
    const replacement = workbenchLeaseKey(nextOpening, 'stdin', 'session-b');
    const run = workbenchLeaseKey(opening, 'run');
    expect(workbenchLeaseKey(nextOpening, 'run')).toBe(run);
    expect(workbenchLeaseKey({ ...nextOpening, nodeId: 'different-node' }, 'run')).not.toBe(run);
    expect(workbenchLeaseKey({ ...nextOpening, visit: { ...nextOpening.visit, taskId: 'different-task' } }, 'run')).not.toBe(run);
    expect(workbenchLeaseKey({ ...nextOpening, visit: { ...nextOpening.visit, graphCreatedAt: 19 } }, 'run')).not.toBe(run);
    expect(run).not.toBe(key);
    expect(workbenchLeaseKey(opening, 'fix', 'session-a')).not.toBe(workbenchLeaseKey(nextOpening, 'fix', 'session-b'));
    expect(sameWorkbenchRuntime(opening, terminal, 'session-a')).toBe(true);
    expect(sameWorkbenchRuntime(opening, terminal, 'retired-process')).toBe(false);
    expect(sameWorkbenchRuntime(opening, undefined, 'session-a')).toBe(false);
    const leases = createActionLeases();
    const change = vi.fn();
    const unsubscribe = leases.subscribe(change);
    const release = leases.begin(key)!;
    expect(change).toHaveBeenCalledTimes(1);
    expect(leases.busy(key)).toBe(true);
    expect(leases.begin(key)).toBeNull();
    const releaseOther = leases.begin(replacement)!;
    expect(leases.busy(replacement)).toBe(true);
    release();
    const next = leases.begin(key)!;
    release(); // A late duplicate release must not unlock a newer lease.
    expect(leases.busy(key)).toBe(true);
    releaseOther();
    next();
    unsubscribe();
    expect(leases.busy(key)).toBe(false);
    expect(leases.busy(replacement)).toBe(false);
  });

  it('acknowledges exact transport success and never clears later-authored text or a refused send', () => {
    const submitted = { text: '  deliberate literal  ' };
    const newer = { text: submitted.text };
    expect(acceptedTerminalInput({ ok: true })).toBe(true);
    for (const response of [{ ok: false }, { ok: 'true' }, {}, undefined, null]) expect(acceptedTerminalInput(response)).toBe(false);
    expect(settleTerminalInputDraft(submitted, submitted, false)).toBe(submitted);
    expect(settleTerminalInputDraft(newer, submitted, true)).toBe(newer);
    expect(settleTerminalInputDraft(submitted, submitted, true)).toEqual({ text: '' });
  });

  it('confirms only the new requested fix node, not its parent, malformed payloads, or unrelated replies', () => {
    const node = { id: 'new-fix', type: 'fix', title: 'Fix · Fixture terminal', prompt: 'fixture prompt' };
    const confirms = (response: unknown) => confirmedFixNode(response, terminal.id, node.title, node.prompt);
    expect(confirms({ node })).toBe(true);
    for (const wrong of [
      undefined, { ok: true }, { node: { ...node, id: terminal.id } }, { node: { ...node, id: ' ' } },
      { node: { ...node, type: 'tool' } }, { node: { ...node, title: 'another target' } },
      { node: { ...node, prompt: 'different intent' } },
    ]) expect(confirms(wrong)).toBe(false);
  });
});

it('quotes normal SQLite table names for the table preview UI', () => {
  expect(tablePreviewQuery('some table')).toBe('SELECT * FROM "some table" LIMIT 50;');
  expect(tablePreviewQuery('qa"odd')).toBe('SELECT * FROM "qa""odd" LIMIT 50;');
});
