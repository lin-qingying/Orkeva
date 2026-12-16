import { ToolRegistry } from '@orkeva/core';
import { GraphSchema, NodeSchema, type NodeType } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import {
  effectivePermission, isInspection, mayOfferTool, needsActionApproval, scopeNodeTools,
} from '../engine/execution-permissions.js';
import { editFileTool } from '../infrastructure/tools/edit-tools.js';
import { httpFetchTool, projectInfoTool, reportArtifactTool, runShellTool } from '../infrastructure/tools/runtime-tools.js';

function fixture(type: NodeType = 'code') {
  const graph = GraphSchema.parse({
    id: 'g', taskId: 't', title: 'Task', rootGoal: 'Review', repoPath: '/fixture',
    nodes: [{
      id: 'n', type, title: 'Review', prompt: 'Review', position: { x: 0, y: 0 }, latestRunId: 'run',
    }],
    edges: [], createdAt: 1, updatedAt: 1,
  });
  return { graph, node: graph.nodes[0]! };
}

describe('run-scoped node tool policy', () => {
  it('limits inspection roles to local reads and structured reporting', () => {
    const { graph, node } = fixture('review');
    const level = effectivePermission(graph, node);
    expect(level).toBe('read-only');
    expect(mayOfferTool(node, level, projectInfoTool)).toBe(true);
    expect(mayOfferTool(node, level, reportArtifactTool)).toBe(true);
    for (const tool of [httpFetchTool, runShellTool, editFileTool]) {
      expect(mayOfferTool(node, level, tool)).toBe(false);
      expect(isInspection(tool)).toBe(false);
    }
    expect(isInspection({ ...projectInfoTool, source: 'mcp' })).toBe(false);
  });

  it('intersects the permissions of the complete proposal lineage', () => {
    const { graph, node } = fixture();
    node.config.toolPermissions = 'read-only';
    const child = NodeSchema.parse({ ...node, id: 'child', config: {}, spawnedBy: node.id });
    const grandchild = NodeSchema.parse({ ...child, id: 'grandchild', spawnedBy: child.id });
    graph.nodes.push(child, grandchild);
    expect(effectivePermission(graph, grandchild)).toBe('read-only');
    graph.nodes.splice(1, 1);
    expect(effectivePermission(graph, grandchild)).toBe('read-only');
  });

  it('requires separate confirmation for command execution and network access', () => {
    expect(needsActionApproval('workspace-write', editFileTool, true)).toBe(false);
    expect(needsActionApproval('workspace-write', runShellTool, true)).toBe(true);
    expect(needsActionApproval('workspace-write', httpFetchTool, true)).toBe(true);
    expect(needsActionApproval('full', httpFetchTool, false)).toBe(true);
  });

  it('executes an authorized report through the registry and retires the grant with its run', async () => {
    const { graph, node } = fixture();
    const registry = new ToolRegistry().register(reportArtifactTool).register(editFileTool);
    const scope = scopeNodeTools(registry, graph, node, 'run', () => true);
    const report = registry.get('report_artifact')!;
    expect(scope.allows(report)).toBe(true);
    const result = await registry.execute('report_artifact', { summary: 'OK' }, {
      repoPath: graph.repoPath, authorizeTool: scope.allows,
    });
    expect(result.ok).toBe(true);
    node.latestRunId = 'next';
    expect(scope.allows(report)).toBe(false);
  });

  it('drops a stale definition or changed user permission before dispatch', () => {
    const { graph, node } = fixture();
    const registry = new ToolRegistry().register(reportArtifactTool);
    const scope = scopeNodeTools(registry, graph, node, 'run', () => true);
    registry.register({ ...reportArtifactTool });
    expect(scope.allows(registry.get('report_artifact')!)).toBe(false);
    const next = scopeNodeTools(registry, graph, node, 'run', () => true);
    node.config.toolPermissions = 'read-only';
    expect(next.allows(registry.get('report_artifact')!)).toBe(false);
  });
});
