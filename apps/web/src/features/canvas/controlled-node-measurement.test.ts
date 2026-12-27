import { NodeSchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { retainedControlledNodeMeasurement } from './controlled-node-measurement';

const node = NodeSchema.parse({ id: 'same', title: 'Decision', type: 'decision', nodeKind: 'decision',
  position: { x: 0, y: 0 }, prompt: '', decisionState: { question: '?', options: [], allowCustom: true } });
const visit = { taskId: 'task', visit: 1, graphId: 'graph', graphCreatedAt: 0 };
const previous = { measured: { width: 312, height: 187 }, data: { node, measurementVisit: visit } };

describe('controlled node presentation measurement', () => {
  it('retains only measured dimensions for the same logical card across semantic graph acknowledgements', () => {
    expect(retainedControlledNodeMeasurement(previous, visit, { ...node, status: 'completed', title: 'Changed' }))
      .toEqual({ width: 312, height: 187 });
    expect(retainedControlledNodeMeasurement({ ...previous, measured: { width: 334, height: 201 } }, visit, node))
      .toEqual({ width: 334, height: 201 });
  });
  it('does not reuse measurement for another task, same-ID visit, graph, node or display role', () => {
    for (const current of [undefined, { ...visit, taskId: 'different' }, { ...visit, visit: 2 },
      { ...visit, graphId: 'different' }, { ...visit, graphCreatedAt: 1 }]) {
      expect(retainedControlledNodeMeasurement(previous, current, node)).toBeUndefined();
    }
    expect(retainedControlledNodeMeasurement(previous, visit, { ...node, id: 'another' })).toBeUndefined();
    expect(retainedControlledNodeMeasurement(previous, visit, { ...node, type: 'goal', nodeKind: undefined })).toBeUndefined();
    const workflow = NodeSchema.parse({ ...node, type: 'code', nodeKind: undefined, decisionState: undefined });
    const morphed = NodeSchema.parse({ ...workflow, artifactEntity: { kind: 'document', activeVersion: 1, revisions: [], content: 'Result' } });
    expect(retainedControlledNodeMeasurement({ ...previous, data: { node: workflow, measurementVisit: visit } }, visit, morphed))
      .toBeUndefined();
  });
  it('does not invent dimensions for an unmeasured or hidden zero-size card', () => {
    for (const measured of [undefined, { width: 312 }, { height: 187 }, { width: 0, height: 187 }, { width: Infinity, height: 1 }]) {
      expect(retainedControlledNodeMeasurement({ ...previous, measured }, visit, node)).toBeUndefined();
    }
  });
});
