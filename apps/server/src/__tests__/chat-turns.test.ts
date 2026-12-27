import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry, type GraphRepository, type ProjectRepository, type TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, ProjectSchema, TaskSummarySchema, SendChatMessageRequestSchema, ChatMessageSchema, type ChatMessage } from '@orkeva/shared';
import type { NodeRunner } from '../engine/node-runner.js';
import { ReviewedWave, reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler, type WaveFrontierEvent } from '../engine/wave-scheduler.js';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => { open = resolve; });
  return { ready, open };
}

function fixture(changeOnReply: boolean | 'fork' = false, worktrees?: WorktreeManager) {
  const taskId = 'task';
  const settings = AppSettingsSchema.parse({});
  const task = TaskSummarySchema.parse({
    id: taskId, projectId: 'p', title: 'Task', status: 'idle', createdAt: 1, updatedAt: 1,
  });
  const history: ChatMessage[] = [];
  const graph = GraphSchema.parse({
    id: 'g', taskId, title: 'Test', rootGoal: 'Review', repoPath: process.cwd(),
    nodes: ['a', 'b', 'c'].map((id) => ({
      id, type: 'explore', title: id, prompt: id, nodeKind: 'process',
      status: 'completed', latestRunId: 'run_' + id, position: { x: 0, y: 0 },
    })),
    edges: [], createdAt: 1, updatedAt: 1, status: 'completed',
  });
  const tasks: TaskRepository = {
    list: () => [task], getById: (id) => ({ ...task, id }), save: () => {}, delete: () => false,
    getChatHistory: () => ({ revision: 0, messages: [...history] }), listMessages: () => [...history], appendMessage: (message) => { history.push(message); },
  };
  const store: GraphRepository = {
    getByTaskId: (id) => id === taskId ? graph : { ...graph, taskId: id, id: 'other-graph' },
    saveGraph: vi.fn(), listRuns: () => ({}), saveRun: vi.fn(), deleteByTaskId: vi.fn(),
  };
  const project = ProjectSchema.parse({ id: 'p', name: 'demo', repoPath: process.cwd(), createdAt: 1, updatedAt: 1 });
  const projects: ProjectRepository = {
    list: () => [project], save: vi.fn(), delete: () => true,
    getById: () => project, getByRepoPath: () => project,
  };
  const executeNode: NodeRunner['executeNode'] = async ({ node }) => {
    node.status = 'completed';
    return 'completed';
  };
  const bus = { emit: vi.fn() };
  const scheduler = new WaveScheduler({ executeNode } as NodeRunner, store, tasks, bus, () => settings, projects);
  const graphs = new GraphService(store, tasks, bus, scheduler, () => settings, worktrees, undefined, projects);
  const entered = gate();
  const finish = gate();
  const prompts: string[] = [];
  const aborts: { aborted: boolean }[] = [];
  const client = {
    resolveTarget: () => ({
      provider: { id: 'test' }, model: { id: 'mock', modalities: { input: ['text'] }, capabilities: {} },
    }),
    streamTurn: async (params: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
      prompts.push(String(params.messages.at(-1)?.content));
      aborts.push(params.abortSignal!);
      const index = prompts.length;
      if (index === 1) { entered.open(); await finish.ready; }
      return {
        text: 'reply' + index, toolCalls: index === 1 && changeOnReply ? [{
          id: 'edit', name: changeOnReply === 'fork' ? 'fork_node' : 'update_node', argumentsJson: JSON.stringify({ nodeId: 'b', title: 'revised' }),
        }] : [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    },
  } as unknown as MultiProtocolLlmClient;
  const service = new ChatOrchestratorService(
    tasks, graphs, client, bus, undefined, new ToolRegistry(),
    { listPublic: () => [] } as unknown as LocalProviderStore, () => settings,
  );
  const wave = (id: string, extra: Partial<WaveFrontierEvent> = {}) => service.handleWaveFrontier({
    taskId, graph, runs: {}, completedIds: [id], failedIds: [], openQuestions: [], pendingProposals: [], ...extra,
  });
  const send = () => service.sendMessage(taskId, { content: 'Please explain.', attachments: [] });
  let delivery = Promise.resolve();
  graphs.setDecisionResolvedHandler((event) => { delivery = service.handleDecisionResolved(event); });
  scheduler.setWaveFrontierHandler((event) => { delivery = service.handleWaveFrontier(event); });
  const decide = (answer: string) => {
    if (!graph.nodes.some(n => n.id === 'd')) graph.nodes.push({
      ...graph.nodes[0]!, id: 'd', type: 'decision', nodeKind: 'decision', status: 'pending',
      decisionState: { question: 'Colour?', options: [], allowCustom: true },
    });
    expect(graphs.resolveDecision(taskId, 'd', { customAnswer: answer })).not.toBeNull();
    return delivery;
  };
  const start = async (review = false) => {
    settings.canvas.executionMode = review ? 'plan_first' : 'autopilot';
    graph.nodes[0]!.status = 'pending';
    const grant = ReviewedWave.request(graph, settings, reviewedRevision(graph));
    await scheduler.runWaveLoop(taskId, graph, {}, undefined, undefined, grant ?? undefined);
    return delivery;
  };
  return {
    service, taskId, history, graph, graphs, scheduler, prompts, aborts, wave, send, decide, start,
    entered: entered.ready, finish: finish.open,
  };
}

describe('chat coordination for a task', () => {
  it('coalesces queued waves with evidence and questions instead of dropping them', async () => {
    const f = fixture();
    const first = f.wave('a');
    await f.entered;
    const second = f.wave('b', { openQuestions: [{ nodeId: 'b', title: 'b', questions: ['why?'] }] });
    f.graph.nodes.push({ ...f.graph.nodes[0]!, id: 'candidate', status: 'pending' });
    const third = f.wave('c', { pendingProposals: ['candidate', 'deleted', 'a'] });
    f.finish();
    await Promise.all([first, second, third]);
    expect(f.prompts).toHaveLength(2);
    expect(f.prompts[1]).toContain('COMPLETED [b]');
    expect(f.prompts[1]).toContain('COMPLETED [c]');
    expect(f.prompts[1]).toContain('why?');
    expect(f.prompts[1]).toMatch(/run_graph: candidate\n/);
    expect(f.prompts[1]).not.toContain('deleted');
    expect(f.history.map((m) => m.content)).toEqual(['reply1', 'reply2']);
  });

  it('does not let an event interrupt a user request, even while preparing attachments', async () => {
    const f = fixture();
    const user = f.send();
    const before = f.wave('a');
    await f.entered;
    const after = f.wave('b');
    const decision = f.decide('blue');
    const during = [...f.prompts];
    f.finish();
    await Promise.all([user, before, after, decision]);
    expect(during).toEqual(['Please explain.']);
    expect(f.aborts.some((signal) => signal.aborted)).toBe(false);
    expect(f.prompts).toHaveLength(3);
    expect(f.prompts[1]).toContain('COMPLETED [a]');
    expect(f.prompts[1]).toContain('COMPLETED [b]');
    expect(f.prompts[2]).toContain('blue');
  });

  it('does not interrupt an active automatic reply when a user request fails validation', async () => {
    const f = fixture();
    const first = f.wave('a');
    await f.entered;
    await expect(f.service.regenerateMessage(f.taskId, 'missing')).rejects.toThrow();
    f.finish();
    await first;
    expect(f.aborts[0]?.aborted).toBe(false);
    expect(f.history.map(m => m.content)).toEqual(['reply1']);
  });

  it('a fresh user request preempts automation; no aborted reply is stored', async () => {
    const f = fixture();
    const first = f.wave('a');
    await f.entered;
    const user = f.send();
    const queued = f.wave('b');
    f.finish();
    await Promise.all([user, first, queued]);
    expect(f.aborts[0]?.aborted).toBe(true);
    expect(f.prompts[1]).toBe('Please explain.');
    expect(f.prompts[2]).toContain('COMPLETED [b]');
    expect(f.history.map((m) => m.content)).toEqual(['Please explain.', 'reply2', 'reply3']);
  });

  it('drops a superseded queued node without losing the next node', async () => {
    const f = fixture();
    const user = f.send();
    await f.entered;
    const before = f.wave('a');
    f.graph.nodes[0]!.latestRunId = 'new_run';
    const after = f.wave('b');
    f.finish();
    await Promise.all([user, before, after]);
    expect(f.prompts).toHaveLength(2);
    expect(f.prompts[1]).not.toContain('COMPLETED [a]');
    expect(f.prompts[1]).toContain('COMPLETED [b]');
  });

  it('filters an obsolete execution generation at delivery without asking the model', async () => {
    const f = fixture();
    let current = true;
    const user = f.send();
    await f.entered;
    const queued = f.wave('a', { isCurrent: () => current });
    current = false;
    f.finish();
    await Promise.all([user, queued]);
    expect(f.prompts).toEqual(['Please explain.']);
    expect(f.aborts[0]?.aborted).toBe(false);
  });

  it('does not block a different task behind a long-running turn', async () => {
    const f = fixture();
    const first = f.send();
    await f.entered;
    const other = f.wave('a', { taskId: 'other', graph: { ...f.graph, id: 'other-graph', taskId: 'other' } });
    const during = [...f.prompts];
    f.finish();
    await Promise.all([first, other]);
    expect(during[1]).toContain('COMPLETED [a]');
    expect(f.aborts[0]?.aborted).toBe(false);
  });

  it('keeps only the most recent user decision when the same card is answered again', async () => {
    const f = fixture();
    const user = f.send();
    await f.entered;
    const first = f.decide('blue');
    const next = f.decide('green');
    f.finish();
    await Promise.all([user, first, next]);
    expect(f.prompts).toHaveLength(2);
    expect(f.prompts[1]).toContain('green');
    expect(f.prompts[1]).not.toContain('blue');
  });

  it('drops a queued choice after its card is reset', async () => {
    const f = fixture();
    const user = f.send();
    await f.entered;
    const first = f.decide('blue');
    f.graphs.updateNode(f.taskId, 'd', {
      decisionState: { question: 'Colour?', options: [], allowCustom: true },
    });
    f.finish();
    await Promise.all([user, first]);
    expect(f.prompts).toEqual(['Please explain.']);
  });

  it('rejects late output and edits from a superseded decision', async () => {
    const f = fixture(true);
    const first = f.decide('blue');
    await f.entered;
    const next = f.decide('green');
    f.finish();
    await Promise.all([first, next]);
    expect(f.graph.nodes[1]!.title).toBe('b');
    expect(f.history.map(m => m.content)).toEqual(['reply2']);
    expect(f.prompts[1]).toContain('green');
  });

  it.each(['pause', 'stop', 'replace', 'pause then resume'])('ignores a delayed wave after %s', async (reason) => {
    const f = fixture(true);
    const active = f.start();
    await f.entered;
    if (reason === 'stop') f.graphs.stop(f.taskId);
    else if (reason === 'replace') f.scheduler.startNewGeneration(f.taskId);
    else {
      f.graphs.pause(f.taskId);
      if (reason === 'pause then resume') f.graphs.resume(f.taskId);
    }
    f.finish();
    await active;
    expect(f.graph.nodes[1]!.title).toBe('b');
    expect(f.history).toEqual([]);
    expect(f.prompts).toHaveLength(1);
  });

  it('does not dispatch another step or save automation after a stop during a tool', async () => {
    const f = fixture(true);
    const update = f.graphs.updateNode.bind(f.graphs);
    vi.spyOn(f.graphs, 'updateNode').mockImplementationOnce((...args) => {
      const result = update(...args);
      f.graphs.stop(f.taskId);
      return result;
    });
    const active = f.start();
    await f.entered;
    f.finish();
    await active;
    expect(f.graph.nodes[1]!.title).toBe('revised');
    expect(f.prompts).toHaveLength(1);
    expect(f.history).toEqual([]);
  });

  it.each(['pause', 'stop'] as const)('retires an unpublished automated fork after %s', async (action) => {
    const creating = gate();
    const finish = gate();
    const worktrees = {
      createWorktree: vi.fn(async () => {
        creating.open();
        await finish.ready;
        return { worktreePath: 'new-test-worktree' };
      }),
      removeWorktree: vi.fn(async () => {}),
    };
    const f = fixture('fork', worktrees as unknown as WorktreeManager);
    const run = vi.spyOn(f.scheduler, 'runWaveLoop');
    const active = f.start();
    await f.entered;
    f.finish();
    await creating.ready;
    f.graphs[action](f.taskId);
    finish.open();
    await active;
    expect(run).toHaveBeenCalledTimes(1);
    expect(f.graph.status).toBe(action === 'stop' ? 'idle' : 'paused');
    expect(f.graph.nodes.map(n => n.id)).toEqual(['a', 'b', 'c']);
    expect(f.graph.edges).toEqual([]);
    expect(f.history).toEqual([]);
    expect(worktrees.removeWorktree).toHaveBeenCalledExactlyOnceWith(f.graph.repoPath, 'new-test-worktree');
  });

  it('allows a current assistant to propose edits without losing its own reply', async () => {
    const f = fixture(true);
    const active = f.start(true);
    await f.entered;
    f.finish();
    await active;
    expect(f.graph.nodes[1]!.title).toBe('revised');
    expect(f.prompts).toHaveLength(2);
    expect(f.history.at(-1)?.content).toContain('reply2');
  });

  it('forgets queued frontier and decision wakeups when a task is removed', async () => {
    const f = fixture();
    const first = f.wave('a');
    await f.entered;
    const queued = f.wave('b');
    const decision = f.decide('red');
    f.service.cleanupTask(f.taskId);
    f.finish();
    await Promise.all([first, queued, decision]);
    expect(f.prompts).toHaveLength(1);
    expect(f.history).toEqual([]);
  });
});

describe('attachment admission limits', () => {
  const attachments = (kind: ChatMessage['attachments'][number]['kind'], count: number) =>
    Array.from({ length: count }, (_, i) => ({ kind, label: kind + i, value: kind + i, content: 'synthetic ' + i }));
  it.each([['file', 7], ['image', 5], ['node', 5]] as const)('rejects over-limit %s before storing history or model dispatch', async (kind, count) => {
    const f = fixture();
    await expect(f.service.sendMessage(f.taskId, { content: 'fixture', attachments: attachments(kind,count) })).rejects.toMatchObject({status:400});
    expect(f.history).toEqual([]);
    expect(f.prompts).toEqual([]);
  });
  it('accepts the exact mixed boundary and projects every entry to an inert model', async () => {
    const f = fixture();
    const files = attachments('file',6), images = attachments('image',4).map(att=>({...att,value:'data:image/png;base64,YQ=='}));
    const nodes = attachments('node',4).map((att,i)=>({...att,value:['a','b','c','a'][i]!}));
    const input = SendChatMessageRequestSchema.parse({content:'fixture',attachments:[...files,...images,...nodes]});
    const pending = f.service.sendMessage(f.taskId,input);
    await f.entered; f.finish(); await pending;
    expect(f.history.find(m=>m.role==='user')?.attachments).toHaveLength(14);
    for (const file of files) expect(f.prompts[0]).toContain(file.label);
    for (const image of images) expect(f.prompts[0]).toContain(image.label);
    expect(f.prompts[0]).toContain('Attached 4 image(s)');
    expect(SendChatMessageRequestSchema.safeParse({...input,attachments:[...input.attachments,...attachments('file',1)]}).success).toBe(false);
  });
  it('legacy excessive history remains loadable but cannot silently regenerate only a subset', async () => {
    const f = fixture();
    f.history.push({ id: 'old', taskId: f.taskId, role: 'user', content: 'old', createdAt: 1, toolSteps: [],
      actionCards: [], attachments: attachments('file',7) });
    expect(ChatMessageSchema.parse(f.history[0]).attachments).toHaveLength(7);
    await expect(f.service.regenerateMessage(f.taskId, 'old', { expectedChatRevision: 0 })).rejects.toMatchObject({status:400});
    expect(f.history[0]?.attachments).toHaveLength(7);
    expect(f.prompts).toEqual([]);
  });
});
