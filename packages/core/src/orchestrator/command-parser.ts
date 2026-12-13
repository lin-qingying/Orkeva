import type { EdgePayloadMode, Graph, NodeType } from '@orkeva/shared';

export type OrchestratorIntent =
  | { kind: 'plan_new_graph'; goal: string }
  | { kind: 'set_edge_mode'; targetNodeId: string; mode: EdgePayloadMode }
  | { kind: 'disconnect_edge'; targetNodeId: string }
  | { kind: 'fork_node'; nodeId: string; label?: string }
  | { kind: 'rerun_node'; nodeId: string }
  | { kind: 'add_node'; parentNodeId: string; title: string; prompt: string; nodeType: NodeType }
  | { kind: 'pause_graph' }
  | { kind: 'resume_graph' }
  | { kind: 'stop_graph' }
  | { kind: 'explain_graph'; focusNodeId?: string }
  | { kind: 'assist'; message: string };

/**
 * Unified Assistant Graph Manager routing:
 * - NEVER forces graph creation on empty tasks (saying "你好" or asking a concept question
 *   must reply naturally in chat without building a fake 3-node pipeline!).
 * - Only explicit playback slash/exact commands take the zero-latency deterministic fast path;
 *   every other user message routes to the Assistant Graph Manager (with its 9 Graph Tools).
 */
export function parseOrchestratorIntent(
  input: string,
  graph: Graph | null,
  _options: { selectedNodeId?: string | null } = {},
): OrchestratorIntent {
  const text = input.trim();
  const lower = text.toLowerCase();

  if (graph && graph.nodes.length > 0) {
    if (/^\/(pause|暂停)$/.test(lower) || /^(暂停|pause)$/.test(lower)) {
      return { kind: 'pause_graph' };
    }
    if (/^\/(resume|继续|恢复)$/.test(lower) || /^(继续|恢复|resume)$/.test(lower)) {
      return { kind: 'resume_graph' };
    }
    if (/^\/(stop|停止)$/.test(lower) || /^(停止|stop)$/.test(lower)) {
      return { kind: 'stop_graph' };
    }
  }

  return { kind: 'assist', message: text };
}
