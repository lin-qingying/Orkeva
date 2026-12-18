import { NodeSchema, type GraphNode } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { canShowNodeOverview, getNodeOverviewDensity, type NodeOverviewDensity } from './node-overview-state';

function trace(zooms: number[], initial: NodeOverviewDensity = 'detail') {
  let density = initial;
  return zooms.map((zoom) => (density = getNodeOverviewDensity(density, zoom)));
}

function fixture(overrides: Partial<GraphNode> = {}): GraphNode {
  return NodeSchema.parse({
    id: 'node', type: 'code', title: 'Fixture', prompt: '',
    position: { x: 0, y: 0 }, ...overrides,
  });
}

describe('node overview levels', () => {
  it('keeps normal zoom intact, and uses separate summary and return thresholds', () => {
    expect(trace([0.9, 0.6, 0.58, 0.59, 0.6, 0.63, 0.64, 0.9])).toEqual([
      'detail', 'detail', 'compact', 'compact', 'compact', 'compact', 'detail', 'detail',
    ]);
  });

  it('stays stable over the inner boundary and supports direct zoom jumps', () => {
    expect(trace([0.52, 0.41, 0.40, 0.42, 0.45, 0.46, 0.4, 0.25, 0.9])).toEqual([
      'compact', 'compact', 'far', 'far', 'far', 'compact', 'far', 'far', 'detail',
    ]);
    expect(trace([0.25, 0.9, 0.25, NaN])).toEqual(['far', 'detail', 'far', 'detail']);
  });
});

describe('node overview eligibility', () => {
  it.each(['goal', 'code', 'plan', 'verify'] as const)('keeps %s available in the overview', (type) => {
    expect(canShowNodeOverview(fixture({ type }))).toBe(true);
  });

  it.each(['decision', 'tool', 'artifact', 'group'] as const)('does not hide the %s card controls', (type) => {
    expect(canShowNodeOverview(fixture({ type }))).toBe(false);
    expect(canShowNodeOverview(fixture({ nodeKind: type }))).toBe(false);
  });

  it.each(['failed', 'stale', 'waiting_guard'] as const)('preserves full %s cards', (status) => {
    expect(canShowNodeOverview(fixture({ status }))).toBe(false);
  });

  it('keeps active plan review and remediation information in the original card', () => {
    expect(canShowNodeOverview(fixture({ meta: { planReviewRequired: true } }))).toBe(false);
    expect(canShowNodeOverview(fixture({ meta: { triggerErrorFrom: 'verification' } }))).toBe(false);
  });

  it('keeps actual test failures visible even when the node status is completed', () => {
    const node = fixture({ status: 'completed' });
    const artifact = NodeSchema.parse({
      ...node,
      artifact: {
        summary: 'Recorded result',
        testResult: { command: 'Synthetic check', exitCode: 0, passed: 1, failed: 1, output: 'Fixture' },
      },
    }).artifact;
    expect(canShowNodeOverview({ ...node, artifact })).toBe(false);
  });
});
