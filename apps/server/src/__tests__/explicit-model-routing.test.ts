import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry, type GraphRepository, type ProjectRepository, type TaskRepository } from '@orkeva/core';
import {
  AppSettingsSchema, GraphSchema, ProjectSchema, ProviderConfigSchema, SendChatMessageRequestSchema, TaskSummarySchema,
  type AppSettings, type ChatMessage, type ProviderConfig, type Run,
} from '@orkeva/shared';
import { Response } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeRunner } from '../engine/node-runner.js';
import { reviewedRevision, ReviewedWave } from '../engine/plan-approval.js';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import { MultiProtocolLlmClient, NoConfiguredModelError } from '../infrastructure/llm/llm-client.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

// All providers and responses are in-memory fixtures. No real provider is contacted.
vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));
vi.mock('../infrastructure/logging/logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

function provider(id: string, models: Array<{ id: string; picked?: boolean }>, overrides: Partial<ProviderConfig> = {}) {
  return ProviderConfigSchema.parse({
    id, name: id, models, endpoints: { chat: `https://${id}.invalid/v1` }, maxRetries: 0,
    ...overrides,
  });
}

const fallback = provider('backup', [{ id: 'available' }, { id: 'missing/wanted' }]);
const selected = provider('selected', [{ id: 'wanted' }, { id: 'catalog/image-model' }]);

function config(
  providers: ProviderConfig[], automatic: boolean, roles: Partial<AppSettings['roleModels']> = {},
  routing: Partial<AppSettings['assistantRouting']> = {},
) {
  const settings = AppSettingsSchema.parse({
    assistantRouting: { ...routing, allowAutoModelSelection: automatic },
    roleModels: roles,
    guardrails: { autoGitCheckpoint: false },
  });
  const store = {
    listPublic: () => providers,
    getRaw: (id: string) => providers.find((p) => p.id === id) || null,
  } as unknown as LocalProviderStore;
  return { settings, store, client: new MultiProtocolLlmClient(store, () => settings) };
}

function successfulTurn() {
  const body = 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta: { content: 'ordinary fixture output' }, finish_reason: 'stop' }],
  }) + '\n\ndata: [DONE]\n\n';
  vi.mocked(outboundFetch).mockResolvedValueOnce({
    response: new Response(body), effectiveProxy: null, clearGuard: vi.fn(),
  });
}

async function ask(
  options: {
    automatic: boolean; roles?: Partial<AppSettings['roleModels']>; explicit?: string; saved?: string;
    projectDefault?: string; trigger?: 'message' | 'regenerate' | 'edit' | 'decision' | 'wave';
  },
) {
  const { settings, store, client } = config([selected, fallback], options.automatic, options.roles);
  let task = TaskSummarySchema.parse({
    id: 'fixture-task', projectId: 'fixture-project', title: 'Fixture', model: options.saved ?? '',
    status: 'idle', createdAt: 0, updatedAt: 0,
  });
  const messages: ChatMessage[] = [];
  let revision = 0;
  const readHistory = () => ({ revision, messages: [...messages] });
  const tasks: TaskRepository = {
    list: () => [task], getById: () => task, save: (next) => { task = next; }, delete: () => false,
    listMessages: () => messages, appendMessage: (message) => { messages.push(message); return ++revision; },
    getChatHistory: readHistory,
    replaceChatHistoryTail: (_taskId, expected, fromId, replacement) => {
      if (expected !== revision) return null;
      const start = fromId === null ? messages.length : messages.findIndex((message) => message.id === fromId);
      if (start < 0) return null;
      messages.splice(start, messages.length - start, ...replacement);
      revision++;
      return readHistory();
    },
  };
  const graph = {
    requireWorkspace: () => ({
      repoPath: '/fixture', project: { name: 'fixture', instructions: '', defaultModel: options.projectDefault ?? '' },
    }),
    getGraph: () => null, getRuns: () => ({}),
  } as unknown as GraphService;
  const service = new ChatOrchestratorService(tasks, graph, client, { emit: vi.fn() }, undefined,
    new ToolRegistry(), store, () => settings);
  successfulTurn();
  if (options.trigger === 'decision') {
    await service.handleDecisionResolved({ taskId: task.id, nodeId: 'fixture-node', summary: 'Fixture choice', isCurrent: () => true });
    return { assistantMessage: messages.at(-1)! };
  }
  if (options.trigger === 'wave') {
    const waveGraph = GraphSchema.parse({
      id: 'fixture-graph', taskId: task.id, repoPath: '/fixture', title: 'Fixture', rootGoal: '',
      nodes: [{
        id: 'fixture-node', type: 'review', status: 'completed', title: 'Fixture node', prompt: 'Fixture prompt',
        latestRunId: 'fixture-run', position: { x: 0, y: 0 },
      }],
      edges: [], createdAt: 0, updatedAt: 0,
    });
    await service.handleWaveFrontier({
      taskId: task.id, graph: waveGraph, runs: {}, completedIds: ['fixture-node'], failedIds: [],
      openQuestions: [], pendingProposals: [], isCurrent: () => true,
    });
    return { assistantMessage: messages.at(-1)! };
  }
  if (options.trigger === 'regenerate' || options.trigger === 'edit') {
    const userMessage: ChatMessage = {
      id: 'fixture-user-message', taskId: task.id, role: 'user', content: 'Ordinary fixture question.',
      toolSteps: [], attachments: [], actionCards: [], eventKind: 'message', createdAt: 0,
    };
    const oldAnswer: ChatMessage = { ...userMessage, id: 'fixture-old-answer', role: 'assistant', content: 'Previous answer' };
    tasks.appendMessage(userMessage);
    tasks.appendMessage(oldAnswer);
    const before = readHistory();
    try {
      return options.trigger === 'regenerate'
        ? await service.regenerateMessage(task.id, oldAnswer.id, { model: options.explicit, expectedChatRevision: before.revision })
        : await service.sendMessage(task.id, SendChatMessageRequestSchema.parse({
          content: 'Revised fixture question.', model: options.explicit,
          replaceFromMessageId: userMessage.id, expectedChatRevision: before.revision,
        }));
    } catch (error) {
      expect(readHistory()).toEqual(before);
      throw error;
    }
  }
  return service.sendMessage(task.id, SendChatMessageRequestSchema.parse({
    content: 'Ordinary fixture question.', model: options.explicit,
  }));
}

function fixtureImageProvider(id = 'images', input: Array<'text' | 'image'> = ['text']) {
  return provider(id, [{ id: 'catalog/paint' }], {
    models: selected.models.filter((m) => m.id === 'catalog/image-model').map((model) => ({
      ...model, id: 'catalog/paint', modalities: { input, output: ['image'] },
    })),
  });
}

async function runNode(options: {
  model?: string; locked?: boolean; automaticRef?: string; automatic: boolean;
  inherited?: string; image?: boolean; imageProviders?: readonly ProviderConfig[]; roles?: Partial<AppSettings['roleModels']>;
  routing?: Partial<AppSettings['assistantRouting']>;
}) {
  const providers = [
    ...(options.image ? options.imageProviders ?? [fixtureImageProvider()] : []),
    selected, fallback,
  ];
  const { settings, client } = config(providers, options.automatic, options.roles ?? { defaultModel: 'backup/available' }, options.routing);
  const repoPath = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-o17-fixture-'));
  try {
    const graph = GraphSchema.parse({
      id: 'fixture', taskId: 'fixture-task', title: 'Fixture', rootGoal: 'Check', repoPath,
      nodes: [{
        id: 'fixture-node', type: options.image ? 'image_gen' : 'review', title: 'Review', prompt: 'Check',
        config: { model: options.model ?? '', modelLockedByUser: options.locked, automaticModelRef: options.automaticRef },
        position: { x: 0, y: 0 },
      }],
      edges: [], createdAt: 0, updatedAt: 0,
    });
    const node = graph.nodes[0]!;
    const runs: Record<string, Run> = {};
    if (options.image) {
      vi.mocked(outboundFetch).mockResolvedValueOnce({
        response: new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('fixture').toString('base64') }] })),
        effectiveProxy: null, clearGuard: vi.fn(),
      });
    } else {
      successfulTurn();
    }
    const runner = new NodeRunner(client, new ToolRegistry(), { emit: vi.fn() });
    const status = await runner.executeNode({
      taskId: graph.taskId, graph, runs, node, settings, defaultModel: options.inherited,
      hooks: {
        waitIfPaused: async () => true, waitForGuard: async () => false,
        onProposeSubnodes: vi.fn(), onPersist: vi.fn(), abortSignal: { aborted: false },
      },
    });
    return { status, node, run: runs[node.latestRunId!] };
  } finally {
    await fs.rm(repoPath, { recursive: true, force: true });
  }
}

describe('model routing fails closed for fixed selections', () => {
  it.each([
    ['missing provider', 'missing/wanted', [fallback]],
    ['missing model', 'selected/gone', [selected, fallback]],
    ['disabled provider', 'selected/wanted', [{ ...selected, enabled: false }, fallback]],
    ['unpicked model', 'selected/wanted', [provider('selected', [{ id: 'wanted', picked: false }]), fallback]],
    ['unconfigured endpoint', 'selected/wanted', [{ ...selected, endpoints: { chat: '', anthropic: '', responses: '', gemini: '' } }, fallback]],
  ] as const)('does not route a fixed ref elsewhere when its %s is unavailable', (_, ref, providers) => {
    const { client } = config([...providers], true, { assistant: 'backup/available' });
    expect(() => client.resolveTarget(ref, 'assistant')).toThrow(NoConfiguredModelError);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('rejects an ambiguous bare model even if one matching provider is disabled', () => {
    const duplicate = provider('duplicate', [{ id: 'wanted' }], { enabled: false });
    const { client } = config([selected, duplicate], true);
    expect(() => client.resolveTarget('wanted', 'assistant')).toThrow(/模型引用不唯一/);
    expect(client.resolveTarget('selected/wanted')).toMatchObject({ provider: { id: 'selected' } });
  });

  it('retains the unique bare ID, provider-qualified nested model ID and no-key local model', () => {
    const { client } = config([selected, fallback], false);
    expect(client.resolveTarget('wanted')).toMatchObject({ provider: { id: 'selected' }, keys: [] });
    expect(client.resolveTarget('selected/catalog/image-model'))
      .toMatchObject({ provider: { id: 'selected' }, model: { id: 'catalog/image-model' } });
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('asks users to reselect slash-bearing legacy refs rather than guess whether they named a provider', () => {
    const { client } = config([selected, fallback], true);
    expect(() => client.resolveTarget('catalog/image-model')).toThrow(/从供应商列表重新选择/);
    expect(() => client.resolveTarget('missing/wanted')).toThrow(/从供应商列表重新选择/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('does not skip a nonempty but invalid role assignment in fixed mode', () => {
    const { client } = config([fallback], false, { assistant: 'missing/wanted', defaultModel: 'backup/available' });
    expect(() => client.resolveTarget(undefined, 'assistant')).toThrow(/指定的模型不可用/);
  });

  it('uses a configured default if the role is empty, and otherwise never picks an arbitrary provider', () => {
    expect(config([fallback], false, { defaultModel: 'backup/available' }).client.resolveTarget(undefined, 'assistant'))
      .toMatchObject({ provider: { id: 'backup' } });
    expect(() => config([fallback], false).client.resolveTarget(undefined, 'assistant')).toThrow(/未允许自动选模/);
  });

  it('continues to allow the old fallback when automatic policy is explicit', () => {
    const { client } = config([fallback], true, { assistant: 'selected/gone', defaultModel: 'backup/available' });
    expect(client.resolveTarget('old-auto/model', 'assistant', 'automatic')).toMatchObject({ provider: { id: 'backup' } });
  });
});

describe('real chat and node entry points with mocked HTTP', () => {
  it.each([
    { name: 'message-selected', explicit: 'missing/wanted' },
    { name: 'saved task model', saved: 'missing/wanted' },
  ])('does not forward the request for an unavailable $name even with automation enabled', async (selection) => {
    const { assistantMessage } = await ask({ automatic: true, roles: { assistant: 'backup/available' }, ...selection });
    expect(assistantMessage.content).toMatch(/指定的模型不可用/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('does not forward a disabled auto turn with no configured model', async () => {
    const { assistantMessage } = await ask({ automatic: false });
    expect(assistantMessage.content).toMatch(/未允许自动选模/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('keeps a working user-selected assistant model when auto selection is enabled', async () => {
    const { assistantMessage } = await ask({
      automatic: true, explicit: 'selected/wanted', projectDefault: 'missing/wanted',
      roles: { assistant: 'backup/available' },
    });
    expect(assistantMessage).toMatchObject({ content: 'ordinary fixture output', model: 'selected/wanted' });
    expect(outboundFetch).toHaveBeenCalledWith('https://selected.invalid/v1/chat/completions', expect.anything(), expect.anything());
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { assistant: 'selected/gone', defaultModel: 'backup/available' },
    { defaultModel: 'missing/wanted' },
  ])('never treats a saved role/default ref as automatic permission: %o', async (roles) => {
    const { assistantMessage } = await ask({ automatic: true, roles });
    expect(assistantMessage.content).toMatch(/指定的模型不可用/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it.each(['message', 'decision', 'wave'] as const)(
    'honors a stale project default for %s when the task model is blank rather than routing to an alternate provider',
    async (trigger) => {
      const { assistantMessage } = await ask({
        automatic: true, saved: '   ', projectDefault: 'selected/gone', roles: { assistant: 'backup/available' }, trigger,
      });
      expect(assistantMessage.content).toMatch(/指定的模型不可用/);
      expect(outboundFetch).not.toHaveBeenCalled();
    },
  );

  it.each(['regenerate', 'edit'] as const)('preserves history and explains project-model unavailability for %s', async (trigger) => {
    await expect(ask({
      automatic: true, projectDefault: 'selected/gone', roles: { assistant: 'backup/available' }, trigger,
    })).rejects.toThrow(/指定的模型不可用.*原聊天记录未更改/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('still executes a valid, explicit reviewed revision without changing providers', async () => {
    const { assistantMessage } = await ask({
      automatic: true, projectDefault: 'selected/gone', explicit: 'selected/wanted', trigger: 'regenerate',
    });
    expect(assistantMessage.model).toBe('selected/wanted');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it('selects a valid project default ahead of the assistant role when no task model is present', async () => {
    const { assistantMessage } = await ask({
      automatic: true, projectDefault: 'selected/wanted', roles: { assistant: 'backup/available' },
    });
    expect(assistantMessage.model).toBe('selected/wanted');
    expect(outboundFetch).toHaveBeenCalledWith('https://selected.invalid/v1/chat/completions', expect.anything(), expect.anything());
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it('allows an automatic assistant turn when no user, role or default model is set', async () => {
    const { assistantMessage } = await ask({ automatic: true });
    expect(assistantMessage.model).toBe('selected/wanted');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['locked', { model: 'missing/wanted', locked: true, automatic: true }],
    ['legacy fixed', { model: 'missing/wanted', automatic: true }],
    ['legacy unlocked without provenance', { model: 'missing/wanted', locked: false, automatic: true }],
    ['mismatched automatic provenance', { model: 'missing/wanted', automaticRef: 'selected/gone', automatic: true }],
    ['old auto assignment with auto now off', { model: 'missing/wanted', automaticRef: 'missing/wanted', automatic: false }],
    ['saved role despite automation on', { automatic: true, roles: { explore: 'missing/wanted', defaultModel: 'backup/available' } }],
    ['inherited explicit model', { inherited: 'missing/wanted', automatic: true }],
    ['inherited explicit image model', { inherited: 'missing/wanted', automatic: true, image: true }],
  ] as const)('does not redirect an unavailable %s node to another provider', async (_, options) => {
    const { status, run } = await runNode(options);
    expect(status).toBe('failed');
    expect(run?.artifact?.testResult?.output).toMatch(/指定的模型不可用/);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('preserves a trusted automatic node assignment fallback only while enabled', async () => {
    const { status, run } = await runNode({ model: 'selected/gone', automaticRef: 'selected/gone', automatic: true });
    expect(status).toBe('completed');
    expect(run?.modelUsed).toBe('backup/available');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it('retains automatic image selection when there is no fixed assignment', async () => {
    const { status, run } = await runNode({ image: true, automatic: true, roles: {} });
    expect(status).toBe('completed');
    expect(run?.modelUsed).toBe('images/catalog/paint');
    expect(outboundFetch).toHaveBeenCalledWith('https://images.invalid/v1/images/generations', expect.anything(), expect.anything());
  });

  it.each([
    ['task or project', { inherited: 'selected/wanted', roles: {} }],
    ['role', { roles: { code: 'selected/wanted' } }],
    ['global', { roles: { defaultModel: 'selected/wanted' } }],
  ] as const)('selects a configured image model over the text-only %s default when allowed', async (_, defaults) => {
    const { status, run } = await runNode({ image: true, automatic: true, ...defaults });
    expect(status).toBe('completed');
    // Verify the precise wire recipient, not merely the mocked success response.
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    expect(outboundFetch).toHaveBeenCalledWith('https://images.invalid/v1/images/generations', expect.anything(), expect.anything());
    expect(run?.modelUsed).toBe('images/catalog/paint');
  });

  it.each([
    ['fixed text-only node', { model: 'selected/wanted', locked: true, automatic: true }],
    ['text-only default with auto disabled', { inherited: 'selected/wanted', automatic: false }],
    ['no default and no auto authorization', { roles: {}, automatic: false }],
    ['no eligible model with auto enabled', { roles: {}, automatic: true, imageProviders: [] as ProviderConfig[] }],
    ['fixed image model that requires image input', {
      model: 'edit-only/catalog/paint', automatic: true, imageProviders: [fixtureImageProvider('edit-only', ['image']), fixtureImageProvider()],
    }],
  ] as const)('blocks outbound image generation for %s', async (_, options) => {
    const { status, run } = await runNode({ image: true, ...options });
    expect(outboundFetch).not.toHaveBeenCalled();
    expect(status).toBe('failed');
    expect(run?.artifact?.testResult?.output).toMatch(/请为图像节点选择/);
  });

  it('skips automatic image entries without an endpoint or compatible input', async () => {
    const noEndpoint = fixtureImageProvider('no-route');
    const { status, run } = await runNode({
      image: true, automatic: true, roles: {},
      imageProviders: [
        { ...noEndpoint, endpoints: { chat: '', anthropic: '', responses: '', gemini: '' } },
        fixtureImageProvider('edit-only', ['image']),
        fixtureImageProvider(),
      ],
    });
    expect(status).toBe('completed');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    expect(outboundFetch).toHaveBeenCalledWith('https://images.invalid/v1/images/generations', expect.anything(), expect.anything());
    expect(run?.modelUsed).toBe('images/catalog/paint');
  });

  it.each([
    { model: 'fixed-image/catalog/paint', locked: true, automatic: false },
    { model: 'fixed-image/catalog/paint', locked: true, automatic: true },
    { inherited: 'fixed-image/catalog/paint', automatic: false },
  ])('keeps the explicitly configured image-capable target: %o', async (choice) => {
    const { status, run } = await runNode({
      image: true, imageProviders: [fixtureImageProvider(), fixtureImageProvider('fixed-image')], ...choice,
    });
    expect(status).toBe('completed');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    expect(outboundFetch).toHaveBeenCalledWith('https://fixed-image.invalid/v1/images/generations', expect.anything(), expect.anything());
    expect(run?.modelUsed).toBe('fixed-image/catalog/paint');
  });

  it.each([
    { roles: {}, routing: { modelPoolScope: 'custom', customModelPool: ['pool-b/catalog/paint'] } },
    { roles: { code: 'selected/wanted', fix: 'pool-b/catalog/paint' }, routing: { modelPoolScope: 'defaults_only' } },
  ] satisfies Array<{ roles: Partial<AppSettings['roleModels']>; routing: Partial<AppSettings['assistantRouting']> }>)('uses only the allowed image model for %o', async ({ roles, routing }) => {
    const { status, run } = await runNode({
      image: true, automatic: true, roles, routing: { ...routing },
      imageProviders: [fixtureImageProvider('pool-a'), fixtureImageProvider('pool-b')],
    });
    expect(status).toBe('completed');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    expect(outboundFetch).toHaveBeenCalledWith('https://pool-b.invalid/v1/images/generations', expect.anything(), expect.anything());
    expect(run?.modelUsed).toBe('pool-b/catalog/paint');
  });

  it.each([
    { roles: {}, routing: { modelPoolScope: 'custom', customModelPool: [] } },
    { roles: {}, routing: { modelPoolScope: 'custom', customModelPool: ['selected/wanted'] } },
    { roles: {}, routing: { modelPoolScope: 'defaults_only' } },
    { roles: { defaultModel: 'selected/wanted' }, routing: { modelPoolScope: 'defaults_only' } },
  ] satisfies Array<{ roles: Partial<AppSettings['roleModels']>; routing: Partial<AppSettings['assistantRouting']> }>)('never sends to an image provider when the allowed pool has no compatible entry: %o', async ({ roles, routing }) => {
    const { status, run } = await runNode({
      image: true, automatic: true, roles, routing: { ...routing },
      imageProviders: [fixtureImageProvider('pool-a')],
    });
    expect(outboundFetch).not.toHaveBeenCalled();
    expect(status).toBe('failed');
    expect(run?.artifact?.testResult?.output).toMatch(/请为图像节点选择/);
  });

  it('does not turn an ambiguous bare model ID in the image pool into a different provider permission', async () => {
    const first = fixtureImageProvider('pool-a');
    const second = fixtureImageProvider('pool-b');
    first.models[0]!.id = second.models[0]!.id = 'paint';
    const { status, run } = await runNode({
      image: true, automatic: true, roles: {}, imageProviders: [first, { ...second, enabled: false }],
      routing: { modelPoolScope: 'custom', customModelPool: ['paint'] },
    });
    expect(outboundFetch).not.toHaveBeenCalled();
    expect(status).toBe('failed');
    expect(run?.artifact?.testResult?.output).toMatch(/请为图像节点选择/);
  });

  it('refuses an inherited image-output model that does not accept text instead of routing elsewhere', async () => {
    const { status, run } = await runNode({
      image: true, automatic: true, inherited: 'edit-only/catalog/paint',
      imageProviders: [fixtureImageProvider('edit-only', ['image']), fixtureImageProvider('pool-b')],
    });
    expect(outboundFetch).not.toHaveBeenCalled();
    expect(status).toBe('failed');
    expect(run?.artifact?.testResult?.output).toMatch(/请为图像节点选择/);
  });

  it('still uses a fixed eligible image model outside the automatic pool', async () => {
    const { status, run } = await runNode({
      image: true, automatic: true, model: 'outside/catalog/paint', locked: true,
      imageProviders: [fixtureImageProvider('outside'), fixtureImageProvider('pool-b')],
      routing: { modelPoolScope: 'custom', customModelPool: ['pool-b/catalog/paint'] },
    });
    expect(status).toBe('completed');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    expect(outboundFetch).toHaveBeenCalledWith('https://outside.invalid/v1/images/generations', expect.anything(), expect.anything());
    expect(run?.modelUsed).toBe('outside/catalog/paint');
  });

  it('pins an automatic ref by provenance, then clears that provenance and invalidates review on a manual update', async () => {
    const repoPath = process.cwd();
    const settings = AppSettingsSchema.parse({ canvas: { executionMode: 'plan_first' } });
    const graph = GraphSchema.parse({
      id: 'fixture', taskId: 'fixture-task', repoPath, title: 'Fixture', rootGoal: '',
      nodes: [], edges: [], createdAt: 0, updatedAt: 0,
    });
    let task = TaskSummarySchema.parse({
      id: graph.taskId, projectId: 'fixture-project', title: 'Fixture', status: 'idle',
      createdAt: 0, updatedAt: 0,
    });
    const project = ProjectSchema.parse({ id: task.projectId, name: 'Fixture', repoPath, createdAt: 0, updatedAt: 0 });
    const graphs: GraphRepository = {
      getByTaskId: () => graph, saveGraph: () => {}, listRuns: () => ({}), saveRun: () => {}, deleteByTaskId: () => {},
    };
    const tasks: TaskRepository = {
      list: () => [task], getById: () => task, save: (next) => { task = next; }, delete: () => false,
      listMessages: () => [], appendMessage: () => {},
    };
    const projects: ProjectRepository = {
      list: () => [project], getById: () => project, getByRepoPath: () => project, save: () => {}, delete: () => false,
    };
    const service = new GraphService(graphs, tasks, { emit: vi.fn() }, {} as WaveScheduler,
      () => settings, undefined, undefined, projects);
    const automatic = service.batchCreateNodes(task.id, {
      nodes: [{ type: 'review', title: 'Model', model: 'selected/wanted' }],
    }).createdNodes[0]!;
    expect(automatic.config.automaticModelRef).toBe('selected/wanted');
    const grant = ReviewedWave.request(graph, settings, reviewedRevision(graph))!;
    expect(grant.current(graph)).toBe(true);

    const routes = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
    const response = await routes.request(`/${task.id}/nodes/${automatic.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ model: 'selected/wanted', modelLockedByUser: false, automaticModelRef: 'selected/wanted' }),
    });
    expect(response.status).toBe(200);
    expect(automatic.config.model).toBe('selected/wanted');
    expect(automatic.config.modelLockedByUser).toBe(true);
    expect(automatic.config.automaticModelRef).toBeUndefined();
    expect(grant.current(graph)).toBe(false);
    expect(outboundFetch).not.toHaveBeenCalled();
  });
});
