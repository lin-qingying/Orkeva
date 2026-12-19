import { describe, expect, it } from 'vitest';
import { isExpandedInspectorVisit } from './expanded-inspector-focus';

const origin = { taskId: 'task', graphId: 'graph', graphCreatedAt: 10, nodeId: 'node', visit: 4 };
const current = {
  activeTaskId: 'task', loadingTask: false,
  graph: { taskId: 'task', id: 'graph', createdAt: 10, nodes: [{ id: 'node', title: 'old title' }] },
  selectedNodeId: 'node', getTaskVisit: () => 4,
};

describe('expanded node-inspector focus ownership', () => {
  it('accepts the same visit, generation and node even when ordinary data changes', () => {
    expect(isExpandedInspectorVisit(origin, current)).toBe(true);
    const graph = { ...current.graph, nodes: [{ id: 'node', title: 'new title' }] };
    expect(isExpandedInspectorVisit(origin, { ...current, graph })).toBe(true);
  });

  it('rejects a task switch or a reload with the same IDs', () => {
    expect(isExpandedInspectorVisit(origin, { ...current, activeTaskId: 'other' })).toBe(false);
    expect(isExpandedInspectorVisit(origin, { ...current, loadingTask: true })).toBe(false);
    expect(isExpandedInspectorVisit(origin, { ...current, getTaskVisit: () => 5 })).toBe(false);
  });

  it('rejects a different graph generation or graph from a different task', () => {
    expect(isExpandedInspectorVisit(origin, { ...current, graph: null })).toBe(false);
    for (const patch of [{ id: 'other' }, { taskId: 'other' }, { createdAt: 11 }]) {
      expect(isExpandedInspectorVisit(origin, { ...current, graph: { ...current.graph, ...patch } })).toBe(false);
    }
  });

  it('rejects a different selection or missing node even when the selected ID has not cleared', () => {
    expect(isExpandedInspectorVisit(origin, { ...current, selectedNodeId: null })).toBe(false);
    expect(isExpandedInspectorVisit(origin, { ...current, selectedNodeId: 'other' })).toBe(false);
    expect(isExpandedInspectorVisit(origin, { ...current, graph: { ...current.graph, nodes: [] } })).toBe(false);
  });
});
