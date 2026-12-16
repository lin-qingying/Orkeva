import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry, type GraphRepository, type ProjectRepository, type TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, GraphPatchedEventSchema, GraphSchema, graphPlanInput, ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeRunner } from '../engine/node-runner.js';
import { needsPlanReview, reviewedRevision, ReviewedWave } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { proposeSubnodesTool, runShellTool } from '../infrastructure/tools/runtime-tools.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

let repo: string;
beforeEach(async () => {
  repo = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-plan-'));
});
afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true });
});

/** Exercise HTTP, scheduling, runner, approval and registry; never start a shell or contact a provider. */
function fixture(mode: 'verify' | 'proposal' | 'shell' | 'unavailable' | 'multiple' = 'verify') {
  const settings = AppSettingsSchema.parse({
    canvas: { executionMode: 'plan_first' },
    guardrails: { autopilotDefault: true, autoGitCheckpoint: false },
  });
  const project = ProjectSchema.parse({ id: 'p', name: 'fixture', repoPath: repo, createdAt: 1, updatedAt: 1 });
  const task = TaskSummarySchema.parse({
    id: 't', projectId: project.id, title: 'Task', status: 'idle', createdAt: 1, updatedAt: 1,
  });
  const graph = GraphSchema.parse({
    id: 'g', taskId: task.id, title: 'Task', rootGoal: 'Check', repoPath: repo,
    nodes: [{
      id: 'n', type: mode === 'proposal' ? 'plan' : mode === 'shell' ? 'shell' : 'verify', title: 'Check', prompt: 'Check',
      nodeKind: 'process', position: { x: 0, y: 0 },
    }],
    edges: [], createdAt: 1, updatedAt: 1,
  });
  const node = graph.nodes[0]!;
  const graphs: GraphRepository = {
    getByTaskId: () => graph, saveGraph: () => {}, listRuns: () => ({}),
    saveRun: () => {}, deleteByTaskId: () => {},
  };
  const tasks: TaskRepository = {
    list: () => [task], getById: (id) => id === task.id ? task : null, save: () => {}, delete: () => false,
    listMessages: () => [], appendMessage: () => {},
  };
  const projects: ProjectRepository = {
    list: () => [project], getById: (id) => id === project.id ? project : null,
    getByRepoPath: (value) => value === repo ? project : null, save: () => {}, delete: () => false,
  };
  const events = { emit: vi.fn() };
  const execute = vi.fn(async () => mode === 'unavailable'
    ? { ok: false, error: 'Unable to start fixture', preview: 'Unavailable' }
    : { data: { exitCode: 0, stdout: 'ok' }, preview: 'ok' });
  const registry = new ToolRegistry().register({ ...runShellTool, execute }).register(proposeSubnodesTool);
  const call = mode === 'proposal'
    ? { name: 'propose_subnodes', argumentsJson: JSON.stringify({ nodes: [{ title: 'Review', type: 'review', prompt: 'Review' }] }) }
    : { name: 'run_shell', argumentsJson: JSON.stringify({ command: 'check' }) };
  const streamTurn = vi.fn(async ({ messages }: { messages: unknown[] }) => ({
    toolCalls: messages.length > 2 ? [] : [
      { id: 'step', ...call },
      ...(mode === 'multiple' ? [{
        id: 'next', name: 'run_shell', argumentsJson: JSON.stringify({ command: 'follow-up' }),
      }] : []),
    ],
    text: 'done', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  }));
  const client = {
    resolveTarget: () => ({ provider: { id: 'fixture' }, model: { id: 'test', limit: {} } }),
    streamTurn,
  } as unknown as MultiProtocolLlmClient;
  const runner = new NodeRunner(client, registry, events);
  const getSettings = () => settings;
  const scheduler = Reflect.construct(WaveScheduler, [runner, graphs, tasks, events, getSettings, projects]) as WaveScheduler;
  const service = new GraphService(graphs, tasks, events, scheduler, getSettings, undefined, undefined, projects);
  const routes = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
  const post = (url: string, body: object) =>
    routes.request('/t/' + url, { method: 'POST', body: JSON.stringify(body) });
  const start = (action = 'run') => post('graph/' + action, { reviewedRevision: reviewedRevision(graph) });
  const waitForGuard = (previousId?: string) => vi.waitFor(() => {
    expect(node.status).toBe('waiting_guard');
    expect(node.guardRequest?.requestId).not.toBe(previousId);
    return node.guardRequest!.requestId;
  });
  const answer = (approved: boolean, requestId: string) => post('nodes/n/guard', { approved, requestId });
  return { graph, node, settings, service, streamTurn, execute, events, start, waitForGuard, answer, post };
}

describe('reviewed execution waves', () => {
  it('matches the canvas digest, ignores layout, and consumes an approval only once', async () => {
    const { graph, node, settings } = fixture();
    const bytes = new TextEncoder().encode(graphPlanInput(graph));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const revision = Buffer.from(hash).toString('hex');
    expect(revision).toBe(reviewedRevision(graph));
    node.position.x = 120;
    const grant = ReviewedWave.request(graph, settings, revision)!;
    expect(grant.consume(graph)).toBe(true);
    expect(grant.consume(graph)).toBe(false);
    expect(grant.take(node.id)).toBe(true);
    expect(grant.take(node.id)).toBe(false);
    node.prompt = 'Updated review';
    expect(grant.current(graph)).toBe(false);
    expect(ReviewedWave.request(graph, settings, revision)).toBeNull();
  });

  it('pins existing document revisions and content, but not a new deliverable', () => {
    const { graph, node, settings } = fixture();
    const document = {
      kind: 'document' as const, activeVersion: 1, content: 'initial',
      revisions: [{ version: 1, id: 'initial', createdAt: 1, editedBy: 'user' as const }],
    };
    graph.nodes.push({ ...node, id: 'source', type: 'artifact', nodeKind: 'artifact', artifactEntity: document });
    const grant = ReviewedWave.request(graph, settings, reviewedRevision(graph))!;
    node.nodeKind = 'artifact';
    node.artifactEntity = { ...document, content: 'new output' };
    expect(grant.current(graph)).toBe(true);
    document.content = 'changed in place';
    expect(grant.current(graph)).toBe(false);
    document.content = 'initial';
    document.activeVersion++;
    expect(grant.current(graph)).toBe(false);
  });

  it('accepts the canvas after a pending target receives its first context-preview run over WS', async () => {
    const { graph, node, service, events, post, waitForGuard, answer } = fixture();
    graph.nodes.unshift({ ...node, id: 'source', status: 'completed' });
    const canvas = GraphSchema.parse(JSON.parse(JSON.stringify(graph)));
    expect(service.createEdge('t', 'source', node.id)).toHaveProperty('edge');
    const event = events.emit.mock.calls.find(([e]) => e.type === 'graph.patched')![0];
    const patch = GraphPatchedEventSchema.parse(JSON.parse(JSON.stringify(event)));
    for (const incoming of patch.upsertNodes ?? []) {
      canvas.nodes = canvas.nodes.map((n) => n.id === incoming.id ? incoming : n);
    }
    canvas.edges.push(...(patch.upsertEdges ?? []));
    expect(patch.upsertRuns?.[0]?.id).toMatch(/^run_preview_/);
    expect(node.latestRunId).toMatch(/^run_preview_/);
    expect((await post('graph/run', { reviewedRevision: reviewedRevision(canvas) })).status).toBe(200);
    expect((await answer(true, await waitForGuard())).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
    expect(reviewedRevision(graph)).not.toBe(reviewedRevision(canvas));
  });

  it('retains required review through preferences changes and graph serialization', () => {
    const { graph, service, settings } = fixture();
    settings.canvas.executionMode = 'autopilot';
    expect(needsPlanReview(graph, settings)).toBe(false);
    service.batchCreateNodes('t', {
      nodes: [{ type: 'review', title: 'Read' }], requirePlanReview: true,
    });
    service.setPlanReview('t', false);
    expect(needsPlanReview(GraphSchema.parse(JSON.parse(JSON.stringify(graph))), settings)).toBe(true);
    expect(service.requiresFreshReview('t')).toBe(true);
  });

  it('runs an approved operation once and requires fresh confirmation for a rerun', async () => {
    const { graph, node, execute, start, waitForGuard, answer, post, streamTurn } = fixture();
    expect((await start()).status).toBe(200);
    const first = await waitForGuard();
    expect(execute).not.toHaveBeenCalled();
    expect((await answer(true, first)).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
    expect(node.artifact?.testResult?.exitCode).toBe(0);
    expect(execute).toHaveBeenCalledOnce();
    expect((await post('nodes/n/rerun', {})).status).toBe(200);
    expect(graph.status).toBe('paused');
    expect(streamTurn).toHaveBeenCalledTimes(2);
    expect((await start('resume')).status).toBe(200);
    const second = await waitForGuard();
    expect(second).not.toBe(first);
    expect((await answer(true, second)).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each(['verify', 'shell'] as const)('records rejection as a failed %s node', async (type) => {
    const { graph, node, execute, start, waitForGuard, answer, service } = fixture(type);
    expect((await start()).status).toBe(200);
    expect((await answer(false, await waitForGuard())).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('failed'));
    expect(node.artifact?.testResult?.exitCode).not.toBe(0);
    expect(node.completedTools[0]?.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(service.resolveGuard('t', 'n', false)).toBe(false);
    expect(graph.status).toBe('failed');
  });

  it('fails verification if the approved command could not start', async () => {
    const { graph, node, execute, start, waitForGuard, answer } = fixture('unavailable');
    expect((await start()).status).toBe(200);
    expect((await answer(true, await waitForGuard())).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('failed'));
    expect(node.artifact?.testResult?.failed).toBe(1);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('keeps the first refusal visible when another command later succeeds', async () => {
    const { graph, node, execute, start, waitForGuard, answer, service } = fixture('multiple');
    expect((await start()).status).toBe(200);
    const first = await waitForGuard();
    expect((await answer(false, first)).status).toBe(200);
    const next = await waitForGuard(first);
    expect((await answer(true, next)).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('failed'));
    expect(execute).toHaveBeenCalledOnce();
    expect(node.artifact?.testResult).toMatchObject({ command: 'check', passed: 1, failed: 1 });
    expect(node.artifact?.summary).toContain('验证失败');
    expect(service.getRuns('t')[node.latestRunId!]?.output).toBe(node.artifact!.summary);
  });

  it('keeps a pending approval answerable during deletion and upstream rerun requests', async () => {
    const { graph, node, start, waitForGuard, answer, service } = fixture();
    graph.nodes.unshift({ ...node, id: 'earlier', status: 'completed' });
    graph.edges.push({
      id: 'edge', source: 'earlier', target: node.id, edgeKind: 'context', payloadMode: 'summary',
      enabled: true, tokenEstimate: 0,
    });
    expect((await start()).status).toBe(200);
    const requestId = await waitForGuard();
    expect((await service.deleteNode('t', node.id)).ok).toBe(false);
    expect(await service.rerunNode('t', 'earlier')).toBe(false);
    expect(graph.nodes[0]?.status).toBe('completed');
    expect(node.status).toBe('waiting_guard');
    expect((await answer(true, requestId)).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
  });

  it('does not dispatch a confirmed command while paused', async () => {
    const { graph, execute, start, service, waitForGuard, answer } = fixture();
    expect((await start()).status).toBe(200);
    const first = await waitForGuard();
    service.pause('t');
    expect((await answer(true, first)).status).toBe(200);
    expect(execute).not.toHaveBeenCalled();
    expect((await start('resume')).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each([true, false])('retires a changed wave before resuming the revision (paused: %s)', async (paused) => {
    const { graph, node, execute, start, service, waitForGuard, answer } = fixture();
    expect((await start()).status).toBe(200);
    const first = await waitForGuard();
    if (paused) service.pause('t');
    service.updateNode('t', 'n', { prompt: 'Review the new revision' });
    await answer(true, first);
    await vi.waitFor(() => expect(node.status).toBe('stale'));
    expect(graph.status).toBe('paused');
    expect(execute).not.toHaveBeenCalled();
    expect((await start('resume')).status).toBe(200);
    expect((await answer(true, await waitForGuard())).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('completed'));
    expect(execute).toHaveBeenCalledOnce();
  });

  it('holds downstream proposals until the next user review, with their parent scope', async () => {
    const { graph, streamTurn, start } = fixture('proposal');
    expect((await start()).status).toBe(200);
    await vi.waitFor(() => expect(graph.status).toBe('paused'));
    expect(streamTurn).toHaveBeenCalledTimes(2);
    expect(graph.nodes[1]).toMatchObject({
      status: 'pending', spawnedBy: 'n', config: { toolPermissions: 'read-only' },
    });
  });
});
