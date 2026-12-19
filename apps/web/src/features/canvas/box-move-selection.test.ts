import { GraphSchema } from '@orkeva/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../stores/graphStore';
import { boxedMoveNodeIds } from './box-move-selection';

const g = useGraphStore.getState;
const open = () => {
  const graph = GraphSchema.parse({
    taskId: 'a', id: 'graph', title: 'Canvas', repoPath: '', rootGoal: '', createdAt: 1, updatedAt: 2,
    nodes: ['a', 'b', 'c'].map(id => ({ id, type: 'plan', title: id, prompt: '', position: { x: 0, y: 0 } })),
    edges: [{ id: 'ab', source: 'a', target: 'b' }],
  });
  useGraphStore.setState({ activeTaskId: 'a', graph, selectedNodeId: null, selectedEdgeId: null, loadingTask: false, boxMoveSelection: null });
  return graph;
};

afterEach(() => g().clearActiveTask());

const shape = (id: string, x: number, y: number, width = 25, height = 25) => ({
  id, measured: { width, height }, internals: { positionAbsolute: { x, y } },
});

describe('fully enclosed independent move nodes', () => {
  it('translates the last pan/zoom frame and ignores partial, hidden, or not yet measured nodes', () => {
    // Flow-space rectangle: [50, 150] by [20, 100].
    const candidates = [
      shape('inside', 55, 25), shape('boundary', 125, 75), shape('partial', 140, 80),
      shape('contains-the-frame', 1, 1, 1000, 1000), shape('not-measured', 60, 40, 0, 0),
      { ...shape('hidden', 55, 55), hidden: true }, { ...shape('locked', 55, 55), draggable: false },
      { ...shape('not-selectable', 55, 55), selectable: false },
    ];
    expect(boxedMoveNodeIds({ x: 200, y: 50, width: 200, height: 160 }, [100, 10, 2], candidates))
      .toEqual(['inside', 'boundary']);
    expect(boxedMoveNodeIds({ x: 200, y: 50, width: 0, height: 160 }, [100, 10, 2], candidates)).toEqual([]);
  });

  it('never implicitly moves a parent, a child, or a hidden child via its otherwise visible parent', () => {
    expect(boxedMoveNodeIds({ x: 0, y: 0, width: 300, height: 300 }, [0, 0, 1], [
      shape('container', 5, 5, 200, 150),
      { ...shape('hidden-child', 50, 50), parentId: 'container', hidden: true },
      { ...shape('child', 60, 50), parentId: 'container' },
      shape('visual-group-without-parenting', 5, 5, 225, 220),
    ])).toEqual(['visual-group-without-parenting']);
  });
});

describe('box selection does not select a node for inspection or an edge for commands', () => {
  it('has a separate exact scope and clears only as the existing explicit selection changes', () => {
    const graph = open();
    g().selectNode('c');
    const opening = g().beginBoxMoveSelection()!;
    g().finishBoxMoveSelection(opening, ['a', 'b', 'a', 'old']);
    expect(g().boxMoveSelection?.nodeIds).toEqual(['a', 'b']);
    expect(g().selectedNodeId).toBeNull();
    expect(g().selectedEdgeId).toBeNull();
    expect(g().graph).toBe(graph); // Selection did not edit the task.
    g().selectNode('a');
    expect(g().boxMoveSelection).toBeNull();
    expect(g().selectedNodeId).toBe('a');
    const next = g().beginBoxMoveSelection()!;
    g().finishBoxMoveSelection(next, ['a', 'b']);
    g().selectEdge('ab');
    expect(g().boxMoveSelection).toBeNull();
    expect(g().selectedEdgeId).toBe('ab');
  });

  it('drops a late marquee end after Escape or a new visit, even with identical graph and node IDs', () => {
    open();
    const opening = g().beginBoxMoveSelection()!;
    g().selectNode(null); // Existing keyboard/blank-pane exit.
    g().finishBoxMoveSelection(opening, ['a']);
    expect(g().boxMoveSelection).toBeNull();

    const before = g().beginBoxMoveSelection()!;
    g().clearActiveTask();
    open();
    const now = g().beginBoxMoveSelection()!;
    g().finishBoxMoveSelection(before, ['a']);
    expect(g().boxMoveSelection).toBe(now);
    g().finishBoxMoveSelection(now, ['b']);
    expect(g().boxMoveSelection?.nodeIds).toEqual(['b']);
    expect(g().selectedNodeId).toBeNull();
  });

  it('does not promote a leftover move node to the inspector after deletion or carry it through reset', () => {
    open();
    g().finishBoxMoveSelection(g().beginBoxMoveSelection()!, ['a', 'b']);
    g().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'graph', timestamp: 7, removeNodeIds: ['a'] });
    expect(g().boxMoveSelection?.nodeIds).toEqual(['b']);
    expect(g().selectedNodeId).toBeNull();
    g().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'graph', timestamp: 8, reset: true });
    expect(g().boxMoveSelection).toBeNull();
  });
});
