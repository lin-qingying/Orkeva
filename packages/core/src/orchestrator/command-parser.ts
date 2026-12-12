import type { EdgePayloadMode, Graph, GraphNode, NodeType } from '@orkeva/shared';

export type OrchestratorIntent =
  | { kind: 'plan_new_graph'; goal: string }
  | { kind: 'set_edge_mode'; targetNodeId: string; mode: EdgePayloadMode }
  | { kind: 'disconnect_edge'; targetNodeId: string }
  | { kind: 'fork_node'; nodeId: string; label?: string }
  | { kind: 'rerun_node'; nodeId: string }
  | { kind: 'add_node'; parentNodeId: string; title: string; prompt: string; nodeType: NodeType }
  | { kind: 'pause_graph' }
  | { kind: 'resume_graph' }
  | { kind: 'explain_graph'; focusNodeId?: string }
  | { kind: 'assist'; message: string };

const PAYLOAD_MODES: EdgePayloadMode[] = ['summary', 'diff', 'files', 'error', 'full'];

function matchNodeInText(graph: Graph, text: string, selectedNodeId?: string | null): GraphNode | null {
  const lower = text.toLowerCase();
  for (const node of graph.nodes) {
    if (lower.includes(node.title.toLowerCase())) return node;
  }

  const keywordMap: Array<{ words: string[]; types: NodeType[] }> = [
    { words: ['修复', 'fix'], types: ['fix'] },
    { words: ['验证', '测试', '单测', 'verify', 'test'], types: ['verify'] },
    { words: ['探索', '调研', '检索', 'explore', 'plan'], types: ['explore', 'plan'] },
    { words: ['编码', '实现', '代码', 'code'], types: ['code'] },
  ];

  for (const entry of keywordMap) {
    if (entry.words.some((w) => lower.includes(w))) {
      const candidates = graph.nodes.filter((n) => entry.types.includes(n.type));
      if (candidates.length > 0) return candidates[candidates.length - 1]!;
    }
  }

  if (selectedNodeId) {
    const selected = graph.nodes.find((n) => n.id === selectedNodeId);
    if (selected) return selected;
  }

  return graph.nodes[graph.nodes.length - 1] ?? null;
}

/**
 * Graph is ALWAYS the core source of truth:
 * - When a task has no graph yet, any goal immediately plans & grows a live graph.
 * - Once a graph exists, the Assistant interprets graph-control intents or advises
 *   within its own independent assistant conversation.
 */
export function parseOrchestratorIntent(
  input: string,
  graph: Graph | null,
  options: { selectedNodeId?: string | null } = {},
): OrchestratorIntent {
  const text = input.trim();
  const lower = text.toLowerCase();

  if (!graph || graph.nodes.length === 0) {
    return { kind: 'plan_new_graph', goal: text };
  }

  if (/^(暂停|pause|停一下|先停)/.test(lower)) {
    return { kind: 'pause_graph' };
  }
  if (/^(继续|恢复|resume|开始执行|继续跑)/.test(lower)) {
    return { kind: 'resume_graph' };
  }

  const matchedMode = PAYLOAD_MODES.find((m) => new RegExp(`\\b${m}\\b`, 'i').test(lower));
  if (matchedMode && /(连线|入边|边|上下文|改成|切换|只传|模式|edge|payload|mode)/.test(lower)) {
    const target = matchNodeInText(graph, text, options.selectedNodeId);
    if (target) return { kind: 'set_edge_mode', targetNodeId: target.id, mode: matchedMode };
  }

  if (/(删掉|删除|切断|断开|移除|disconnect|remove).*(连线|入边|边|上下文|edge)/.test(lower)) {
    const target = matchNodeInText(graph, text, options.selectedNodeId);
    if (target) return { kind: 'disconnect_edge', targetNodeId: target.id };
  }

  if (/(分叉|fork|并行方案|替代方案|对比方案)/i.test(lower)) {
    const target = matchNodeInText(graph, text, options.selectedNodeId);
    if (target) return { kind: 'fork_node', nodeId: target.id, label: text };
  }

  if (/(重跑|重新运行|再跑一次|重新执行|rerun)/i.test(lower)) {
    const target = matchNodeInText(graph, text, options.selectedNodeId);
    if (target && target.type !== 'goal') return { kind: 'rerun_node', nodeId: target.id };
  }

  if (/(新增|增加|追加|加一个|添加|add|append).*(节点|步骤|检查|测试|审查|压测|node|step)/.test(lower)) {
    const parent = matchNodeInText(graph, text, options.selectedNodeId);
    if (parent) {
      const nodeType: NodeType = /(测试|验证|检查|test|verify)/.test(lower)
        ? 'verify'
        : /(调研|分析|排查|explore)/.test(lower)
          ? 'explore'
          : /(修复|fix)/.test(lower)
            ? 'fix'
            : 'code';
      const cleanedTitle = text
        .replace(/^(请|帮我)?(新增|增加|追加|加一个|添加)/, '')
        .trim()
        .slice(0, 24);
      return {
        kind: 'add_node',
        parentNodeId: parent.id,
        title: cleanedTitle || '新执行节点',
        prompt: text,
        nodeType,
      };
    }
  }

  if (/(为什么|解释|总结|状态|进度|报错|失败|上下文|why|explain|status|error)/.test(lower)) {
    const focus = matchNodeInText(graph, text, options.selectedNodeId);
    return { kind: 'explain_graph', focusNodeId: focus?.id };
  }

  if (/(重新规划|重做整个图|replan)/.test(lower)) {
    return { kind: 'plan_new_graph', goal: text };
  }

  return { kind: 'assist', message: text };
}
