import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Graph, GraphEdge, GraphNode } from '@orkeva/shared';
import {
  compileNodeContext,
  extractEdgePayload,
  formatCompiledContextXml,
} from '../context/compiler.js';
import {
  getDownstreamChain,
  getUpstreamContextChain,
  wouldCreateCycle,
} from '../graph/topology.js';
import { parseOrchestratorIntent } from '../orchestrator/command-parser.js';
import { ToolRegistry } from '../tools/registry.js';

function makeNode(overrides: Partial<GraphNode> & { id: string }): GraphNode {
  return {
    type: 'code',
    title: overrides.id,
    prompt: `Do ${overrides.id}`,
    status: 'completed',
    position: { x: 0, y: 0 },
    config: {
      model: '',
      reasoningEffort: '',
      inheritGoal: true,
      toolPermissions: 'workspace-write',
      budgetTokens: 4000,
    },
    activeTools: [],
    completedTools: [],
    tokensUsed: 0,
    ...overrides,
  };
}

describe('graph topology', () => {
  const edges: GraphEdge[] = [
    { id: 'e1', source: 'n_goal', target: 'n_explore', edgeKind: 'context', payloadMode: 'summary', tokenEstimate: 10, enabled: true },
    { id: 'e2', source: 'n_explore', target: 'n_code', edgeKind: 'context', payloadMode: 'files', tokenEstimate: 40, enabled: true },
    { id: 'e3', source: 'n_code', target: 'n_verify', edgeKind: 'context', payloadMode: 'diff', tokenEstimate: 30, enabled: true },
  ];

  it('prevents self-loops and transitive cycles while permitting valid DAG edges', () => {
    expect(wouldCreateCycle(edges, 'n_code', 'n_code')).toBe(true);
    expect(wouldCreateCycle(edges, 'n_verify', 'n_goal')).toBe(true);
    expect(wouldCreateCycle(edges, 'n_verify', 'n_explore')).toBe(true);
    expect(wouldCreateCycle(edges, 'n_goal', 'n_verify')).toBe(false);
  });

  it('computes direct vs ancestor upstream chains', () => {
    const chain = getUpstreamContextChain(edges, 'n_verify');
    expect(Array.from(chain.directSourceIds)).toEqual(['n_code']);
    expect(chain.ancestorNodeIds.has('n_explore')).toBe(true);
    expect(chain.ancestorNodeIds.has('n_goal')).toBe(true);
    expect(chain.directEdgeIds.has('e3')).toBe(true);
    expect(chain.ancestorEdgeIds.has('e1')).toBe(true);
  });

  it('computes downstream invalidation subgraph', () => {
    const down = getDownstreamChain(edges, 'n_explore');
    expect(down.nodeIds.has('n_code')).toBe(true);
    expect(down.nodeIds.has('n_verify')).toBe(true);
    expect(down.nodeIds.has('n_goal')).toBe(false);
    expect(down.edgeIds.has('e2')).toBe(true);
    expect(down.edgeIds.has('e3')).toBe(true);
  });
});

describe('context compiler', () => {
  it('compiles explicit edge payload modes into deterministic XML', () => {
    const nGoal = makeNode({
      id: 'n_goal',
      type: 'goal',
      title: 'Goal',
      artifact: {
        summary: 'Add dark mode toggle',
        decisions: [],
        openQuestions: [],
        files: [{ path: 'src/theme.ts', snippet: 'export const theme = "dark";', role: 'read' }],
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      },
    });
    const nCode = makeNode({
      id: 'n_code',
      type: 'code',
      title: 'Implement toggle',
      artifact: {
        summary: 'Updated ThemeProvider',
        decisions: ['Use CSS custom properties'],
        openQuestions: [],
        diff: 'diff --git a/src/theme.ts b/src/theme.ts\n+export const dark = true;',
        files: [{ path: 'src/theme.ts', additions: 1, deletions: 0, role: 'modified' }],
        filesChanged: 1,
        insertions: 1,
        deletions: 0,
      },
    });
    const nVerify = makeNode({ id: 'n_verify', type: 'verify', title: 'Run tests' });

    const graph: Graph = {
      id: 'g1',
      taskId: 't1',
      title: 'Theme task',
      repoPath: '/repo',
      rootGoal: 'Add dark mode toggle',
      status: 'running',
      nodes: [nGoal, nCode, nVerify],
      edges: [
        { id: 'e1', source: 'n_goal', target: 'n_code', edgeKind: 'context', payloadMode: 'files', tokenEstimate: 0, enabled: true },
        { id: 'e2', source: 'n_code', target: 'n_verify', edgeKind: 'context', payloadMode: 'diff', tokenEstimate: 0, enabled: true },
        { id: 'e_disabled', source: 'n_goal', target: 'n_verify', edgeKind: 'context', payloadMode: 'summary', tokenEstimate: 0, enabled: false },
      ],
      createdAt: 1,
      updatedAt: 1,
    };

    const payload = extractEdgePayload(nCode, 'diff');
    expect(payload.content).toContain('+export const dark = true;');

    const compiled = compileNodeContext(graph, 'n_verify', {});
    expect(compiled.slices).toHaveLength(1);
    expect(compiled.slices[0]?.mode).toBe('diff');
    expect(compiled.totalTokens).toBeGreaterThan(0);

    const xml = formatCompiledContextXml(compiled);
    expect(xml).toContain('<upstream_context');
    expect(xml).toContain('mode="diff"');
    expect(xml).toContain('Add dark mode toggle');

    // When inheritGoal is false, rootGoal must NOT leak into compiled context XML
    const noGoalNode = makeNode({
      id: 'n_isolated',
      type: 'verify',
      title: 'Isolated verify',
      config: { ...nVerify.config, inheritGoal: false },
    });
    const isolatedGraph: Graph = {
      ...graph,
      nodes: [...graph.nodes, noGoalNode],
      edges: [
        ...graph.edges,
        { id: 'e_iso', source: 'n_code', target: 'n_isolated', edgeKind: 'context', payloadMode: 'diff', tokenEstimate: 0, enabled: true },
      ],
    };
    const isoCompiled = compileNodeContext(isolatedGraph, 'n_isolated', {});
    expect(isoCompiled.rootGoal).toBe('');
    expect(formatCompiledContextXml(isoCompiled)).not.toContain('root_goal=');
  });
});

describe('ToolRegistry', () => {
  it('validates input schemas, supports prefix unregistration, and converts OutsideWorkspaceError into guardRequired', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'mcp_demo_ping',
      category: 'mcp',
      permission: 'read',
      source: 'mcp',
      serverName: 'demo',
      description: 'Ping',
      descriptionZh: 'Ping',
      inputSchema: z.object({ count: z.number().int().min(1) }),
      summarizeArgs: (a) => `ping ${a.count}`,
      execute: async (a) => ({ data: { pong: a.count }, preview: `pong ${a.count}` }),
    });

    const bad = await registry.execute('mcp_demo_ping', { count: 0 }, { repoPath: '/repo' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('Invalid arguments');

    const ok = await registry.execute('mcp_demo_ping', { count: 2 }, { repoPath: '/repo' });
    expect(ok.ok).toBe(true);
    expect(ok.data).toEqual({ pong: 2 });

    // OutsideWorkspaceError guardrail suspension test
    registry.register({
      name: 'read_outside_test',
      category: 'search',
      permission: 'read',
      description: 'test',
      descriptionZh: 'test',
      inputSchema: z.object({}),
      summarizeArgs: () => '',
      execute: async () => {
        const err = new Error('Path "../secret.txt" is outside workspace root "/repo"');
        err.name = 'OutsideWorkspaceError';
        (err as unknown as { absPath: string }).absPath = '/secret.txt';
        throw err;
      },
    });

    const guarded = await registry.execute(
      'read_outside_test',
      {},
      {
        repoPath: '/repo',
        guardrails: {
          autopilotDefault: true,
          confirmDestructiveShell: true,
          confirmOutsideWorkspace: true,
          autoGitCheckpoint: true,
          maxAutoFixRounds: 3,
          blockedCommandPatterns: [],
        },
      },
    );
    expect(guarded.ok).toBe(false);
    expect(guarded.guardRequired).toBeDefined();
    expect(guarded.guardRequired?.action).toContain('/secret.txt');

    expect(registry.unregisterByPrefix('mcp_demo_')).toBe(1);
    expect(registry.get('mcp_demo_ping')).toBeUndefined();
  });
});

describe('command-parser', () => {
  const sampleGraph: Graph = {
    id: 'g1',
    taskId: 't1',
    title: 'Sample',
    repoPath: '/repo',
    rootGoal: 'Goal',
    status: 'running',
    nodes: [makeNode({ id: 'n_goal', type: 'goal', title: 'Goal' })],
    edges: [],
    createdAt: 1,
    updatedAt: 1,
  };

  it('routes greetings and normal prompts to the Assistant Graph Manager instead of forcing graph creation', () => {
    expect(parseOrchestratorIntent('你好', null).kind).toBe('assist');
    expect(parseOrchestratorIntent('帮我实现登录功能', null).kind).toBe('assist');

    // Prose questions mentioning keywords must route to LLM assistant
    expect(parseOrchestratorIntent('为什么这里要分叉？', sampleGraph).kind).toBe('assist');
    expect(parseOrchestratorIntent('能不能解释下怎么增加一个测试步骤？', sampleGraph).kind).toBe('assist');

    // Explicit slash / exact playback shortcuts work deterministically
    expect(parseOrchestratorIntent('/pause', sampleGraph).kind).toBe('pause_graph');
    expect(parseOrchestratorIntent('/resume', sampleGraph).kind).toBe('resume_graph');
    expect(parseOrchestratorIntent('/stop', sampleGraph).kind).toBe('stop_graph');
  });

  it('extracts rich context from Artifact Entity, Decision, and Live Tool nodes', () => {
    const docNode = makeNode({
      id: 'n_doc',
      type: 'artifact',
      nodeKind: 'artifact',
      title: 'Chapter 1',
      artifactEntity: {
        kind: 'document',
        content: 'Updated v2 draft text',
        revisions: [
          { id: 'r1', version: 1, createdAt: 1, editedBy: 'ai', content: 'v1 text' },
          { id: 'r2', version: 2, createdAt: 2, editedBy: 'user', content: 'Updated v2 draft text' },
        ],
        activeVersion: 2,
      },
    });
    expect(extractEdgePayload(docNode, 'summary').content).toContain('Updated v2 draft text');

    const decNode = makeNode({
      id: 'n_dec',
      type: 'decision',
      nodeKind: 'decision',
      title: 'Auth strategy',
      decisionState: {
        question: 'Choose token strategy',
        options: [
          { id: 'jwt', label: 'JWT', description: 'Stateless' },
          { id: 'session', label: 'Session Cookie' },
        ],
        allowCustom: true,
        selectedOptionId: 'jwt',
      },
    });
    expect(extractEdgePayload(decNode, 'summary').content).toContain('Selected: JWT');

    const termNode = makeNode({
      id: 'n_term',
      type: 'tool',
      nodeKind: 'tool',
      title: 'Dev Server',
      toolConfig: { toolKind: 'terminal', command: 'pnpm dev' },
      toolSnapshot: {
        status: 'running',
        ports: [5173],
        logTail: ['VITE ready on http://localhost:5173'],
        consoleErrors: [],
        networkErrors: [],
      },
    });
    const termOut = extractEdgePayload(termNode, 'summary').content;
    expect(termOut).toContain(':5173');
    expect(termOut).not.toContain('VITE ready');
    expect(extractEdgePayload(termNode, 'full').content).toContain('VITE ready');
  });
});
