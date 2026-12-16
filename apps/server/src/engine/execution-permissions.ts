import type { ToolDefinition, ToolRegistry } from '@orkeva/core';
import type { Graph, GraphNode, NodeType } from '@orkeva/shared';

type Permission = GraphNode['config']['toolPermissions'];
type Descriptor = Pick<ToolDefinition, 'name' | 'source' | 'permission'>;

const READ_ONLY = new Set<NodeType>(['explore', 'plan', 'review', 'decision', 'goal', 'artifact', 'group']);
const CAN_PROPOSE = new Set<NodeType>(['explore', 'plan', 'code', 'review', 'verify', 'write']);

function localPermission(node: GraphNode): Permission {
  if (READ_ONLY.has(node.type)) return 'read-only';
  const level = node.config.toolPermissions;
  return level === 'full' || level === 'workspace-write' ? level : 'read-only';
}

/** A proposal cannot grant itself capabilities its parent did not have. */
export function effectivePermission(graph: Graph, node: GraphNode): Permission {
  let level = localPermission(node);
  const seen = new Set([node.id]);
  let parentId = node.spawnedBy;
  while (parentId) {
    const parent = graph.nodes.find((n) => n.id === parentId);
    if (!parent || seen.has(parent.id)) return 'read-only';
    seen.add(parent.id);
    const limit = localPermission(parent);
    if (limit === 'read-only') return limit;
    if (level === 'full') level = limit;
    parentId = parent.spawnedBy;
  }
  return level;
}

/** Standalone inspection requests have no node, plan or command approval. */
export function isInspection(tool: Descriptor): boolean {
  return tool.source !== 'mcp' && tool.permission === 'read';
}

export function mayOfferTool(node: GraphNode, level: Permission, tool: Descriptor): boolean {
  if (tool.permission === 'graph') {
    return tool.source !== 'mcp' && (
      tool.name === 'report_artifact' ||
      (tool.name === 'propose_subnodes' && CAN_PROPOSE.has(node.type) && (node.spawnDepth ?? 0) < 2)
    );
  }
  if (node.type === 'write') {
    return level !== 'read-only' && (tool.permission === 'network' || tool.source === 'mcp');
  }
  if (level === 'read-only') return isInspection(tool);
  if (node.type === 'external') {
    return isInspection(tool) || tool.permission === 'network' || tool.source === 'mcp';
  }
  return true;
}

export function needsActionApproval(level: Permission, tool: Descriptor, autopilot: boolean): boolean {
  if (tool.source === 'mcp' || tool.permission === 'execute' || tool.permission === 'network') {
    return level !== 'full' || !autopilot;
  }
  return tool.permission === 'write' && !autopilot;
}

/**
 * Pin the actual definitions, not just names, for one run. Recheck the live
 * policy immediately before dispatch, including after waiting for a guard.
 */
export function scopeNodeTools(
  registry: ToolRegistry, graph: Graph, node: GraphNode, runId: string,
  isCurrent: () => boolean,
) {
  const level = effectivePermission(graph, node);
  const tools = registry.listDescriptors()
    .map(({ name }) => registry.get(name))
    .filter((tool): tool is ToolDefinition => !!tool && mayOfferTool(node, level, tool));
  const offered = new Set(tools);
  const allows = (tool: ToolDefinition): boolean =>
    offered.has(tool) && registry.get(tool.name) === tool && isCurrent() &&
    node.latestRunId === runId && graph.nodes.includes(node) &&
    level === effectivePermission(graph, node) && mayOfferTool(node, level, tool);
  return { level, tools, allows };
}
