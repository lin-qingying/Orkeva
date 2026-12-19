import { describe, expect, it } from 'vitest';
import { GraphSchema } from '@orkeva/shared';
import { captureChatNode, resolveChatNode, remainingDraftAttachments } from './chat-node-reference';

const graph = GraphSchema.parse({
  id: 'g', taskId: 't', title: 'Graph', rootGoal: 'Task', repoPath: '', status: 'idle', createdAt: 10, updatedAt: 10,
  nodes: ['a', 'b'].map(id => ({ id, type: 'explore', title: 'Same name', prompt: '', position: { x: 0, y: 0 } })),
  edges: [],
});
const scope = { graph, activeTaskId: 't', loadingTask: false, visit: 1 };

describe('single-message node reference', () => {
  it('carries only the explicit node identity, not the current selection, name or graph contents', () => {
    const ref = captureChatNode(scope, 'a');
    expect(ref).toEqual({ taskId: 't', graphId: 'g', graphCreatedAt: 10, visit: 1, nodeId: 'a' });
    expect(resolveChatNode(scope, null)).toBeUndefined();
    expect(resolveChatNode({ ...scope, graph: { ...graph, updatedAt: 20, nodes: graph.nodes.slice().reverse() } }, ref)?.id).toBe('a');
    expect(captureChatNode(scope, null)).toBeNull();
    expect(captureChatNode(scope, 'missing')).toBeNull();
  });
  it('does not resend old attachments or remove newly queued items when a referenced send succeeds', () => {
    const a = { kind: 'file' as const, label: 'Same name', value: 'a.txt' };
    const b = { ...a, value: 'b.txt' };
    const later = { ...a };
    expect(remainingDraftAttachments([a, later], [a, b])).toEqual([later]);
    expect(remainingDraftAttachments([b], [a, b])).toEqual([]);
  });
  it('never borrows a node from another task, visit or replacement graph', () => {
    const ref = captureChatNode(scope, 'a');
    for (const change of [{ activeTaskId: 'other' }, { visit: 2 }, { loadingTask: true }, { graph: null },
      { graph: { ...graph, taskId: 'other' } }, { graph: { ...graph, createdAt: 11 } },
      { graph: { ...graph, id: 'other' } }, { graph: { ...graph, nodes: graph.nodes.slice(1) } }]) {
      expect(resolveChatNode({ ...scope, ...change }, ref)).toBeUndefined();
    }
  });
});
