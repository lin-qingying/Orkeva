import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { GraphNode } from '@orkeva/shared';
import type { CanvasTaskVisit } from '../canvas-task-visit';
import { getNodeDisplayRole } from '../node-display-role';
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
  measurementVisit?: CanvasTaskVisit;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

export type SemanticFlowNode = Node<SemanticFlowNodeData, 'orkeva'>;

export const OrkevaNodeRouter = memo(function OrkevaNodeRouter({
  data,
}: NodeProps<SemanticFlowNode>) {
  const { node, highlightState, isShaking } = data;

  const role = getNodeDisplayRole(node);
  if (role === 'group') {
    return <GroupNode node={node} highlightState={highlightState} />;
  }
  if (role === 'tool') {
    return <ToolShellNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }
  if (role === 'decision') {
    return <DecisionNode node={node} highlightState={highlightState} isShaking={isShaking} />;
  }
  if (role === 'artifact') {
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
