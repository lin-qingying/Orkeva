import { describe, expect, it } from 'vitest';
import { canvasNodeTargetName, namedCanvasAction } from './node-action-target';

describe('accessible Canvas action targets', () => {
  it('keeps genuine node titles and localized action/group phrasing, independent of internal IDs', () => {
    const a = { id: 'opaque-a', title: '  Alpine ' };
    const b = { id: 'opaque-b', title: 'Beach' };
    const graph = [a, b];
    expect(namedCanvasAction('Rerun', canvasNodeTargetName(graph, a, false), false)).toBe('Rerun: Alpine');
    expect(namedCanvasAction('Tool actions', canvasNodeTargetName(graph, b, false), false)).toBe('Tool actions: Beach');
    expect(namedCanvasAction('重跑', canvasNodeTargetName(graph, b, true), true)).toBe('重跑：Beach');
  });

  it('qualifies duplicate and blank graph titles by localized Canvas order without exposing IDs', () => {
    const a = { id: 'opaque-a', title: 'Café' };
    const b = { id: 'opaque-b', title: 'CAFE\u0301' };
    const c = { id: 'opaque-c', title: '   ' };
    const graph = [a, b, c];
    expect(canvasNodeTargetName(graph, a, false)).toBe('Café (node 1)');
    expect(canvasNodeTargetName(graph, b, true)).toBe('CAFE\u0301（节点 2）');
    expect(canvasNodeTargetName(graph, c, false)).toBe('Unnamed node 3');
    expect(canvasNodeTargetName(undefined, c, true)).toBe('未命名节点');
  });

  it('follows the next immutable graph snapshot after a title changes', () => {
    const node = { id: 'opaque', title: 'Old' };
    expect(canvasNodeTargetName([node], node, false)).toBe('Old');
    expect(canvasNodeTargetName([{ ...node, title: 'Renamed' }], node, false)).toBe('Renamed');
  });
});
