import { GraphSchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { captureBoxMoveDrag, completedBoxMoves, isCurrentBoxMoveDrag } from './box-move-drag';
import type { BoxMoveSelection } from './box-move-selection';

const sample = () => {
  const graph = GraphSchema.parse({
    taskId: 'task', id: 'graph', title: 'Graph', repoPath: '', rootGoal: '', createdAt: 4, updatedAt: 5,
    nodes: [
      { id: 'a', type: 'group', title: 'Group', prompt: '', position: { x: 0, y: 10 } },
      { id: 'b', type: 'plan', title: 'Card', prompt: '', position: { x: 100, y: 110 } },
    ], edges: [],
  });
  const opening: BoxMoveSelection = { taskId: 'task', graphId: 'graph', graphCreatedAt: 4, visit: 3, nodeIds: ['a', 'b'] };
  const layout = { a: { x: 10, y: 10 }, b: { x: 100, y: 110 } };
  return { graph, opening, layout };
};

describe('native box-move ownership', () => {
  it('stages only a complete final pair and writes neither a partial pair nor no-op nodes', () => {
    const { graph, opening, layout } = sample();
    const drag = captureBoxMoveDrag(opening, 'a', 1, ['a', 'b'], graph, layout);
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', graph, 3, layout)).toBe(true);
    drag.preview.a = { x: 40, y: 50 };
    expect(completedBoxMoves(drag)).toEqual([]);
    drag.preview.b = { x: 130, y: 150 };
    expect(completedBoxMoves(drag)).toEqual([{ id: 'a', position: { x: 40, y: 50 } }, { id: 'b', position: { x: 130, y: 150 } }]);
    drag.preview.b = layout.b;
    expect(completedBoxMoves(drag)).toEqual([{ id: 'a', position: { x: 40, y: 50 } }]);
  });

  it('retires an unexpected SDK member instead of exposing partial persistence to other gestures', () => {
    const { graph, opening, layout } = sample();
    const drag = captureBoxMoveDrag(opening, 'a', 1, ['a', 'c'], graph, layout);
    expect(drag.retired).toBe(true);
    expect([...drag.memberIds].sort()).toEqual(['a', 'b', 'c']);
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', graph, 3, layout)).toBe(false);
  });

  it('abandons locally previewed positions on Escape, reset, replacement or a legitimate non-preview move', () => {
    const { graph, opening, layout } = sample();
    const drag = captureBoxMoveDrag(opening, 'a', 1, ['a', 'b'], graph, layout);
    expect(isCurrentBoxMoveDrag(drag, null, 'task', graph, 3, layout)).toBe(false);
    expect(isCurrentBoxMoveDrag(drag, { ...opening }, 'task', graph, 3, layout)).toBe(false);
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', graph, 4, layout)).toBe(false);
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', { ...graph, createdAt: 6 }, 3, layout)).toBe(false);
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', graph, 3, { ...layout, b: { x: 123, y: 180 } })).toBe(false);
    const moved = structuredClone(graph);
    moved.nodes[1]!.position.x = 600;
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', moved, 3, layout)).toBe(false);
    const statusOnly = structuredClone(graph);
    statusOnly.nodes[1]!.status = 'running';
    expect(isCurrentBoxMoveDrag(drag, opening, 'task', statusOnly, 3, layout)).toBe(true);
    drag.retired = true;
    drag.preview = { a: { x: 20, y: 10 }, b: { x: 110, y: 110 } };
    expect(completedBoxMoves(drag)).toEqual([]);
  });
});
