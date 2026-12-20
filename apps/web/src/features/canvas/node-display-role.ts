import type { GraphNode } from '@orkeva/shared';

export type NodeDisplayShape<T extends string> = Pick<GraphNode,
  'nodeKind' | 'toolConfig' | 'decisionState' | 'artifactEntity'
> & { type: T };

type SpecialDisplayRole = 'group' | 'tool' | 'decision' | 'artifact';

// A completed production step can keep its original workflow type while rendering a first-class card.
export function getNodeDisplayRole<T extends string>(node: NodeDisplayShape<T>): T | SpecialDisplayRole {
  if (node.nodeKind === 'group' || node.type === 'group') return 'group';
  if (node.nodeKind === 'tool' || node.type === 'tool' || node.toolConfig) return 'tool';
  if (node.nodeKind === 'decision' || node.type === 'decision' || node.decisionState) return 'decision';
  if (node.nodeKind === 'artifact' || node.type === 'artifact' || node.artifactEntity) return 'artifact';
  return node.type;
}

/** Spatial frames do not run. Keep the regular action for the other existing roles. */
export function showsGenericNodeRerun(node: NodeDisplayShape<string>): boolean {
  return node.type !== 'goal' && getNodeDisplayRole(node) !== 'group';
}
