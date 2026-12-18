import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { GraphNode } from '@orkeva/shared';
import { ArtifactEntityNode } from './ArtifactEntityNode';
import { CodeChangeNode } from './CodeChangeNode';
import { DecisionNode } from './DecisionNode';
import { DiscoveryNode } from './DiscoveryNode';
import { GoalNode } from './GoalNode';
import { GroupNode } from './GroupNode';
import { NodeOverview } from './NodeOverview';
import type { NodeHighlightState } from './NodePrimitives';
import { SpecializedNode } from './SpecializedNode';
import { TerminalNode } from './TerminalNode';
import { ToolShellNode } from './ToolShellNode';
import { canShowNodeOverview } from './node-overview-state';

export interface SemanticFlowNodeData extends Record<string, unknown> {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

export type SemanticFlowNode = Node<SemanticFlowNodeData, 'orkeva'>;

export const OrkevaNodeRouter = memo(function OrkevaNodeRouter({
  data,
}: NodeProps<SemanticFlowNode>) {
  const { node, highlightState, isShaking } = data;

  // First-class Ontology Routing (Artifact Entity / Live Tool / Interactive Decision / Spatial Group)
  if (node.nodeKind === 'group' || node.type === 'group') {
    return <GroupNode node={node} highlightState={highlightState} />;
  }
  if (node.nodeKind === 'tool' || node.type === 'tool' || node.toolConfig) {
    return <ToolShellNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }
  if (node.nodeKind === 'decision' || node.type === 'decision' || node.decisionState) {
    return <DecisionNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }
  if (node.nodeKind === 'artifact' || node.type === 'artifact' || node.artifactEntity) {
    return <ArtifactEntityNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }

  return (
    <>
      {renderWorkflowCard(node, highlightState, isShaking)}
      {canShowNodeOverview(node) && <NodeOverview node={node} highlightState={highlightState} />}
    </>
  );
});

function renderWorkflowCard(node: GraphNode, highlightState: NodeHighlightState, isShaking: boolean) {
  switch (node.type) {
    case 'goal':
      return <GoalNode node={node} highlightState={highlightState} isShaking={isShaking} />;
    case 'explore':
    case 'plan':
      return <DiscoveryNode node={node} highlightState={highlightState} isShaking={isShaking} />;
    case 'code':
    case 'test':
    case 'docs':
      return <CodeChangeNode node={node} highlightState={highlightState} isShaking={isShaking} />;
    case 'verify':
    case 'shell':
      return <TerminalNode node={node} highlightState={highlightState} isShaking={isShaking} />;
    default:
      return <SpecializedNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }
}
