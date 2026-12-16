import { isWorkflowProcess, type GraphNode, type GraphStatus } from '@orkeva/shared';

/** Call only after work is quiescent and any review/decision wait was handled. */
export function settledWorkflowStatus(
  nodes: readonly GraphNode[], failedDuringWave = false,
): Extract<GraphStatus, 'failed' | 'blocked' | 'completed'> {
  if (failedDuringWave || nodes.some((node) => node.status === 'failed')) return 'failed';
  return nodes.some((node) => isWorkflowProcess(node) && node.status !== 'completed')
    ? 'blocked'
    : 'completed';
}
