import type { GraphNode } from '@orkeva/shared';

export type NodeOverviewDensity = 'detail' | 'compact' | 'far';

// Separate entry and exit thresholds keep small zoom oscillations from swapping the card contents.
export function getNodeOverviewDensity(previous: NodeOverviewDensity, zoom: number): NodeOverviewDensity {
  if (!Number.isFinite(zoom) || zoom <= 0) return 'detail';
  if (zoom >= 0.64) return 'detail';
  if (zoom <= 0.40) return 'far';
  if (previous === 'detail' && zoom > 0.58) return 'detail';
  if (previous === 'far' && zoom < 0.46) return 'far';
  return 'compact';
}

export function canShowNodeOverview(node: GraphNode): boolean {
  if (node.nodeKind === 'artifact' || node.nodeKind === 'tool' ||
      node.nodeKind === 'decision' || node.nodeKind === 'group' ||
      node.type === 'artifact' || node.type === 'tool' || node.type === 'decision' || node.type === 'group' ||
      node.artifactEntity || node.toolConfig || node.decisionState) {
    return false;
  }
  if (node.status !== 'pending' && node.status !== 'running' && node.status !== 'completed') return false;
  if (node.guardRequest || node.meta?.planReviewRequired || node.meta?.triggerErrorFrom) return false;
  const tests = node.artifact?.testResult;
  return !tests || (tests.exitCode === 0 && tests.failed === 0);
}
