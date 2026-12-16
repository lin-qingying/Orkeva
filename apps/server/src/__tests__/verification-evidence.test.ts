import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, type Run } from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { runShellTool } from '../infrastructure/tools/runtime-tools.js';

type Outcome = number | 'rejected' | 'not-started' | 'missing-code' | 'invalid-success';

/** The model always reports success. The real registry and runner must use actual command outcomes. */
async function run(type: 'verify' | 'shell' | 'review', outcomes: Outcome[]) {
  const graph = GraphSchema.parse({
    id: 'g', taskId: 't', title: 'Task', rootGoal: 'Check', repoPath: process.cwd(),
    nodes: [{
      id: 'n', type, title: 'Check', prompt: 'Check', nodeKind: 'process',
      config: { toolPermissions: 'workspace-write' }, position: { x: 0, y: 0 },
    }],
    edges: [], createdAt: 1, updatedAt: 1,
  });
  const node = graph.nodes[0]!;
  const runs: Record<string, Run> = {};
  const commands = outcomes.map((_, i) => ({
    id: 'call-' + i, name: 'run_shell', argumentsJson: JSON.stringify({ command: 'check-' + i }),
  }));
  const streamTurn = vi.fn(async () => ({
    text: 'All checks passed', toolCalls: commands.splice(0),
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  }));
  const model = {
    resolveTarget: () => ({ provider: { id: 'local' }, model: { id: 'mock', limit: {} } }),
    streamTurn,
  } as unknown as MultiProtocolLlmClient;
  let current = 0;
  const execute = vi.fn<typeof runShellTool.execute>(async () => {
    const outcome = outcomes[current - 1];
    if (outcome === 'not-started') throw new Error('Unable to start command');
    if (outcome === 'missing-code') return { data: { stdout: 'still pending' }, preview: 'pending' };
    if (outcome === 'invalid-success') return { ok: false, data: { exitCode: 0 }, preview: 'interrupted' };
    if (typeof outcome !== 'number') throw new Error('unexpected invocation');
    return { ok: outcome === 0, data: { exitCode: outcome, stdout: 'result ' + outcome }, preview: 'exit ' + outcome };
  });
  const tools = new ToolRegistry().register({ ...runShellTool, execute });
  const runner = new NodeRunner(model, tools, { emit: vi.fn() });
  const status = await runner.executeNode({
    taskId: graph.taskId, graph, runs, node,
    settings: AppSettingsSchema.parse({ guardrails: { autopilotDefault: false, autoGitCheckpoint: false } }),
    hooks: {
      waitIfPaused: async () => true, waitForGuard: async () => outcomes[current++] !== 'rejected',
      onProposeSubnodes: vi.fn(), onPersist: vi.fn(), abortSignal: { aborted: false },
    },
  });
  expect(node.status).toBe(status);
  expect(runs[node.latestRunId!]!.status).toBe(status);
  expect(execute).toHaveBeenCalledTimes(outcomes.filter((result) => result !== 'rejected').length);
  return { status, summary: node.artifact?.summary, evidence: node.artifact?.testResult };
}

describe('command evidence for verification nodes', () => {
  it.each(['verify', 'shell'] as const)('%s cannot complete on model text alone', async (type) => {
    const result = await run(type, []);
    expect(result.status).toBe('failed');
    expect(result.summary).not.toContain('All checks passed');
    expect(result.evidence).toBeUndefined();
  });

  it.each(['rejected', 'not-started', 'missing-code', 'invalid-success'] as const)(
    'does not invent a successful exit when the command is %s', async (outcome) => {
      const result = await run('verify', [outcome]);
      expect(result.status).toBe('failed');
      expect(result.evidence).toMatchObject({ command: 'check-0', exitCode: -1, passed: 0, failed: 1 });
      expect(result.summary).not.toContain('All checks passed');
    },
  );

  it.each([
    { outcomes: [2, 0], command: 'check-0', exitCode: 2 },
    { outcomes: [0, 3], command: 'check-1', exitCode: 3 },
    { outcomes: ['rejected', 0], command: 'check-0', exitCode: -1 },
    { outcomes: [2, 4, 0], command: 'check-0', exitCode: 2 },
  ] satisfies { outcomes: Outcome[]; command: string; exitCode: number }[])(
    'retains the first failure for $outcomes', async ({ outcomes, command, exitCode }) => {
      const result = await run('shell', outcomes);
      expect(result.status).toBe('failed');
      expect(result.evidence).toMatchObject({ command, exitCode, passed: 1, failed: outcomes.length - 1 });
      expect(result.summary).toContain('1 条命令通过，' + (outcomes.length - 1) + ' 条命令失败');
      expect(result.summary).not.toContain('All checks passed');
    },
  );

  it('counts successful commands and does not require commands for a read-only review', async () => {
    const result = await run('verify', [0, 0]);
    expect(result.status).toBe('completed');
    expect(result.evidence).toMatchObject({ exitCode: 0, passed: 2, failed: 0 });
    expect((await run('review', [])).status).toBe('completed');
  });
});
