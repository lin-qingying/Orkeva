import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry, type TaskRepository } from '@orkeva/core';
import {
  AppSettingsSchema, GraphSchema, ProviderConfigSchema, TaskSummarySchema,
  type ChatMessage, type ProviderConfig, type Run,
} from '@orkeva/shared';
import { Response } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeRunner } from '../engine/node-runner.js';
import { MultiProtocolLlmClient, toAssistantLlmMessage, type LlmMessage, type LlmTurnResult } from '../infrastructure/llm/llm-client.js';
import { logger } from '../infrastructure/logging/logger.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { GraphService } from '../services/graph-service.js';

// Native protocol fixtures only. The tests do not contact a model, read credentials, or execute tools.
vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));
vi.mock('../infrastructure/logging/logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

const model = 'fixture-gemini';
const textSignature = Buffer.from('fictional-token-text').toString('base64');
const callSignature = Buffer.from('fictional-token-call').toString('base64');
const tailSignature = Buffer.from('fictional-token-tail').toString('base64');
const otherSignature = Buffer.from('fictional-token-next').toString('base64');
const alternateSignature = Buffer.from('fictional-token-alternate').toString('base64');

function fixture(overrides: Partial<ProviderConfig> = {}) {
  const settings = AppSettingsSchema.parse({ guardrails: { autoGitCheckpoint: false } });
  const provider = ProviderConfigSchema.parse({
    id: 'fixture', name: 'Fixture', maxRetries: 0, primaryProtocol: 'gemini',
    endpoints: { gemini: 'https://fixture.invalid/v1beta' }, models: [{ id: model }],
    ...overrides,
  });
  let current: ProviderConfig | null = provider;
  const store = {
    listPublic: () => current ? [current] : [],
    getRaw: (id: string) => current?.id === id ? current : null,
  } as unknown as LocalProviderStore;
  const replaceProvider = (next: ProviderConfig | null) => {
    // A real settings save replaces, rather than mutates, the existing snapshot.
    current = next === null ? null : ProviderConfigSchema.parse(next);
  };
  return { settings, provider, store, replaceProvider, client: new MultiProtocolLlmClient(store, () => settings) };
}

function candidate(parts: object[], finishReason?: 'STOP', index = 0) {
  return { candidates: [{ index, finishReason, content: { role: 'model', parts } }] };
}

function gatewayReply(...frames: object[]) {
  const body = frames.map((data) => 'data: ' + JSON.stringify(data) + '\n\n').join('');
  return { response: new Response(body), effectiveProxy: null, clearGuard: vi.fn() };
}

function gatewayError(status: number) {
  return { response: new Response('Synthetic gateway failure.', { status }), effectiveProxy: null, clearGuard: vi.fn() };
}

function reply(...frames: object[]) {
  vi.mocked(outboundFetch).mockResolvedValueOnce(gatewayReply(...frames));
}

const accountA = 'not-a-real-key-a';
const accountB = 'not-a-real-key-b';

function roundRobin(maxRetries = 0) {
  const parsed = ProviderConfigSchema.parse({
    id: 'fixture', name: 'Fixture', maxRetries, primaryProtocol: 'gemini',
    endpoints: { gemini: 'https://fixture.invalid/v1beta' }, models: [{ id: model }],
    keyRoutingStrategy: 'round_robin', keys: [
      { id: 'fixture-key-a', apiKey: accountA }, { id: 'fixture-key-b', apiKey: accountB },
    ],
  });
  return fixture(parsed);
}

function appendFixtureToolResult(messages: LlmMessage[], turn: LlmTurnResult) {
  const tc = turn.toolCalls[0]!;
  messages.push(toAssistantLlmMessage(turn), {
    role: 'tool', toolCallId: tc.id, toolName: tc.name, content: 'Fixture tool result',
  });
}

function sawAccounts() {
  return vi.mocked(outboundFetch).mock.calls.map(([url]) => new URL(String(url)).searchParams.get('key'));
}

function outgoingContents(call: number) {
  const body = vi.mocked(outboundFetch).mock.calls[call]?.[1]?.body;
  return JSON.parse(String(body)).contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
}

function inspect(id: string | undefined, nodeId: string, signature?: string) {
  return {
    functionCall: { ...(id ? { id } : {}), name: 'inspect_node_artifact', args: { nodeId } },
    ...(signature ? { thoughtSignature: signature } : {}),
  };
}

async function ask(overrides: Partial<ProviderConfig> = {}) {
  const { settings, store, client } = fixture(overrides);
  const task = TaskSummarySchema.parse({
    id: 'fixture-task', projectId: 'fixture-project', title: 'Fixture',
    model: `fixture/${model}`, status: 'idle', createdAt: 0, updatedAt: 0,
  });
  const history: ChatMessage[] = [];
  const tasks: TaskRepository = {
    list: () => [task], getById: () => task, save: () => {}, delete: () => false,
    listMessages: () => history, appendMessage: (message) => { history.push(message); },
  };
  const graphs = {
    requireWorkspace: () => ({ repoPath: '/fixture', project: { name: 'Fixture', instructions: '' } }),
    getGraph: () => null, getRuns: () => ({}),
  } as unknown as GraphService;
  const emit = vi.fn();
  const orchestrator = new ChatOrchestratorService(
    tasks, graphs, client, { emit }, undefined, new ToolRegistry(), store, () => settings,
  );
  const result = await orchestrator.sendMessage(task.id, { content: 'Check the fixture.', attachments: [] });
  return { result, history, emit };
}

describe('Gemini native tool continuation', () => {
  it('preserves the original ordered parts across sequential and parallel Graph Manager tool calls', async () => {
    const first = { text: 'Checking first.', thoughtSignature: textSignature };
    const thought = { thought: true, text: 'Fixture summary.' };
    const callA = inspect('fixture-A', 'node-a', callSignature);
    const middle = { text: 'Checking the other node.' };
    const callB = inspect('fixture-B', 'node-b');
    const tail = { text: '', thoughtSignature: tailSignature };
    const next = inspect(undefined, 'node-c', otherSignature);
    reply(
      candidate([inspect('not-the-chosen-candidate', 'alternate', alternateSignature)], undefined, 1),
      candidate([first, thought, callA]),
      candidate([middle, callB, tail], 'STOP'),
      { usageMetadata: { totalTokenCount: 3 } },
    );
    reply(candidate([next], 'STOP'));
    reply(candidate([{ text: 'All done.' }], 'STOP'));

    const { result, history, emit } = await ask();

    expect(result.assistantMessage.content).toContain('All done.');
    expect(outboundFetch).toHaveBeenCalledTimes(3);
    expect(vi.mocked(outboundFetch).mock.calls.map(([, request]) => request?.redirect))
      .toEqual([undefined, 'error', 'error']);
    const secondRequest = outgoingContents(1);
    expect(secondRequest[1]).toEqual({ role: 'model', parts: [first, thought, callA, middle, callB, tail] });
    expect(secondRequest[2]).toEqual({
      role: 'user', parts: [
        { functionResponse: { id: 'fixture-A', name: 'inspect_node_artifact', response: { content: expect.any(String) } } },
        { functionResponse: { id: 'fixture-B', name: 'inspect_node_artifact', response: { content: expect.any(String) } } },
      ],
    });
    const thirdRequest = outgoingContents(2);
    expect(thirdRequest.slice(0, secondRequest.length)).toEqual(secondRequest);
    expect(thirdRequest[3]).toEqual({ role: 'model', parts: [next] });
    expect(thirdRequest[4]).toEqual({
      role: 'user', parts: [{ functionResponse: { name: 'inspect_node_artifact', response: { content: expect.any(String) } } }],
    });
    expect(JSON.stringify(thirdRequest)).not.toContain(alternateSignature);
    const publicData = JSON.stringify([history, emit.mock.calls, vi.mocked(logger.info).mock.calls]);
    for (const signature of [textSignature, callSignature, tailSignature, otherSignature]) {
      expect(publicData).not.toContain(signature);
    }
  });

  it('keeps a strict signed tool round on the originating account, then rotates the next independent turn', async () => {
    const firstCall = inspect('fixture-first-step', 'node-a', callSignature);
    const secondCall = inspect('fixture-second-step', 'node-b', otherSignature);
    const { client } = roundRobin();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Start a signed tool round.' }];
    vi.mocked(outboundFetch).mockImplementation(async (url, request) => {
      const key = new URL(String(url)).searchParams.get('key');
      const contents = JSON.parse(String(request.body)).contents;
      if (contents[0]?.parts[0]?.text === 'Independent next turn.') {
        return key === accountB && request.redirect === undefined
          ? gatewayReply(candidate([{ text: 'Next turn on B.' }], 'STOP')) : gatewayError(400);
      }
      switch (contents.length) {
        case 1:
          return key === accountA ? gatewayReply(candidate([firstCall], 'STOP')) : gatewayError(400);
        case 3:
        case 5: {
          const expected = contents.length === 3 ? [firstCall] : [firstCall, secondCall];
          const valid = key === accountA && request.redirect === 'error' && expected.every((call, i) =>
            JSON.stringify(contents[2 * i + 1]?.parts[0]) === JSON.stringify(call) &&
            contents[2 * i + 2]?.parts[0]?.functionResponse?.id === call.functionCall.id,
          );
          if (!valid) return gatewayError(400);
          return gatewayReply(candidate(contents.length === 3 ? [secondCall] : [{ text: 'Signed round done.' }], 'STOP'));
        }
        default:
          return gatewayError(400);
      }
    });

    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'Signed round done.' });
    await expect(client.streamTurn({
      target: client.resolveTarget(`fixture/${model}`),
      messages: [{ role: 'user', content: 'Independent next turn.' }],
    })).resolves.toMatchObject({ text: 'Next turn on B.' });
    expect(sawAccounts()).toEqual([accountA, accountA, accountA, accountB]);
  });

  it('reports an unavailable signed account without falling back to the second account', async () => {
    const { client } = roundRobin();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture.' }];
    reply(candidate([inspect('fixture-unavailable', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    // A normally rotates out; B cannot validate A's continuation and must not be tried.
    vi.mocked(outboundFetch).mockImplementationOnce(async (url, request) => {
      const retryingA = new URL(String(url)).searchParams.get('key') === accountA;
      return retryingA && String(request.body).includes(callSignature) ? gatewayError(401) : gatewayError(400);
    });
    await expect(client.streamTurn({ target, messages })).rejects.toThrow(/原账户.*未切换/);
    expect(sawAccounts()).toEqual([accountA, accountA]);
  });

  it('retains transient retries on the one account that can finish the signed round', async () => {
    const { client } = roundRobin(1);
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture.' }];
    reply(candidate([inspect('fixture-retry', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    const admitsA = (url: string, body: unknown) =>
      new URL(url).searchParams.get('key') === accountA && String(body).includes(callSignature);
    vi.mocked(outboundFetch)
      .mockImplementationOnce(async (url, request) => admitsA(url, request.body) ? gatewayError(503) : gatewayError(400))
      .mockImplementationOnce(async (url, request) => admitsA(url, request.body)
        ? gatewayReply(candidate([{ text: 'On A after retry.' }], 'STOP')) : gatewayError(400));
    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'On A after retry.' });
    expect(sawAccounts()).toEqual([accountA, accountA, accountA]);
  });

  it('drops native state from an older user exchange even if the same target is reused', async () => {
    const { client } = fixture();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Previous user exchange.' }];
    reply(candidate([inspect('old-native-id', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    messages.push({ role: 'user', content: 'New user exchange.' });
    reply(candidate([{ text: 'Fresh response.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'Fresh response.' });
    expect(vi.mocked(outboundFetch).mock.calls[1]?.[1]?.redirect).toBeUndefined();
    expect(JSON.stringify(outgoingContents(1))).not.toContain(callSignature);
    expect(JSON.stringify(outgoingContents(1))).not.toContain('old-native-id');
  });

  const revoke: Array<[string, (current: ProviderConfig) => ProviderConfig | null]> = [
    ['account disabled', (p) => { p.keys[0]!.enabled = false; return p; }],
    ['account removed', (p) => { p.keys.shift(); return p; }],
    ['same account ID with a different key', (p) => { p.keys[0]!.apiKey = 'fictional-rotated-value'; return p; }],
    ['provider disabled', (p) => ({ ...p, enabled: false })],
    ['provider removed', () => null],
    ['model removed', (p) => ({ ...p, models: [] })],
    ['model no longer picked', (p) => { p.models[0]!.picked = false; return p; }],
    ['Gemini endpoint changed', (p) => ({ ...p, endpoints: { ...p.endpoints, gemini: 'https://changed.invalid/v1beta' } })],
    ['effective protocol changed', (p) => ({ ...p, primaryProtocol: 'chat', endpoints: { ...p.endpoints, chat: 'https://changed.invalid/v1' } })],
    ['auth strategy changed', (p) => ({ ...p, authHeader: 'bearer' })],
    ['custom auth changed', (p) => ({ ...p, customHeaders: { Authorization: 'Bearer fictional-new-value' } })],
  ];

  it.each(revoke)('does not send after a settings save: %s', async (_label, apply) => {
    const { client, provider, replaceProvider } = roundRobin();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture.' }];
    reply(candidate([inspect('fixture-before-change', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    replaceProvider(apply(structuredClone(provider)));
    reply(candidate([{ text: 'Old settings would have sent another request.' }], 'STOP'));
    // The target already held by the turn is still the old object.
    expect(target.keys[0]?.enabled).toBe(true);
    expect(target.keys[0]?.apiKey).toBe(accountA);
    await expect(client.streamTurn({ target, messages })).rejects.toThrow(/原账户.*未切换/);
    expect(sawAccounts()).toEqual([accountA]);
  });

  it('keeps signed continuation after a semantically identical settings save and label changes', async () => {
    const { client, provider, replaceProvider } = roundRobin();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture.' }];
    reply(candidate([inspect('fixture-relabelled', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    const saved = structuredClone(provider);
    saved.name = 'New fixture display name';
    saved.models[0]!.displayName = 'New model label';
    saved.keys[0]!.label = 'New account label';
    saved.keys[1]!.apiKey = 'new-fictional-backup-value';
    replaceProvider(saved);
    reply(candidate([{ text: 'Original authentication unchanged.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'Original authentication unchanged.' });
    expect(sawAccounts()).toEqual([accountA, accountA]);
    expect(outgoingContents(1)[1]?.parts[0]?.thoughtSignature).toBe(callSignature);
  });

  it('rechecks the live account after a transient error before sending a retry', async () => {
    const { client, provider, replaceProvider } = roundRobin(1);
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture.' }];
    reply(candidate([inspect('fixture-retry-settings', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    vi.mocked(outboundFetch).mockImplementationOnce(async () => {
      const saved = structuredClone(provider);
      saved.keys[0]!.enabled = false;
      replaceProvider(saved);
      return gatewayError(503);
    });
    reply(candidate([{ text: 'Must not retry after disabling the account.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).rejects.toThrow(/原账户.*未切换/);
    expect(sawAccounts()).toEqual([accountA, accountA]);
  });

  it('continues a keyless credential scope when custom headers are semantically unchanged', async () => {
    const { client, provider, replaceProvider } = fixture({
      customHeaders: { Authorization: 'Bearer fictional-custom-value', 'X-Fixture-Tenant': 'fixture' },
    });
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check without a standard key.' }];
    reply(candidate([inspect('fixture-keyless-stable', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    replaceProvider({
      ...provider, name: 'A harmless label change',
      customHeaders: { 'x-fixture-tenant': 'fixture', authorization: 'Bearer fictional-custom-value' },
    });
    reply(candidate([{ text: 'Equivalent custom authentication.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'Equivalent custom authentication.' });
    expect(sawAccounts()).toEqual([null, null]);
    expect(outgoingContents(1)[1]?.parts[0]?.thoughtSignature).toBe(callSignature);
  });

  it.each([
    ['custom authentication changed', { customHeaders: { Authorization: 'Bearer fictional-different-value' } }],
    ['standard key added', { keys: ProviderConfigSchema.parse({
      id: 'only-a-fixture', name: 'Fixture', keys: [{ id: 'fixture-provider-key', apiKey: accountA }],
    }).keys }],
  ] satisfies Array<[string, Partial<ProviderConfig>]>)('stops a keyless signed scope when %s', async (_label, patch) => {
    const { client, provider, replaceProvider } = fixture({
      customHeaders: { Authorization: 'Bearer fictional-custom-value' },
    });
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check without a standard key.' }];
    reply(candidate([inspect('fixture-keyless-change', 'node-a', callSignature)], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    replaceProvider({ ...provider, ...patch });
    reply(candidate([{ text: 'Old keyless settings would have sent again.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).rejects.toThrow(/原账户.*未切换/);
    expect(sawAccounts()).toEqual([null]);
  });

  it('keeps the legacy format for a same-account unsigned call with only a native ID', async () => {
    const { provider } = roundRobin();
    const unsigned = inspect('unsigned-same-account-id', 'node-a');
    reply(candidate([unsigned], 'STOP'));
    reply(candidate([{ text: 'Ordinary same-account completion.' }], 'STOP'));

    const { result } = await ask({ ...provider, keys: [provider.keys[0]!] });

    expect(result.assistantMessage.content).toContain('Ordinary same-account completion.');
    expect(sawAccounts()).toEqual([accountA, accountA]);
    expect(vi.mocked(outboundFetch).mock.calls[1]?.[1]?.redirect).toBeUndefined();
    expect(outgoingContents(1)[1]?.parts).toEqual([
      { functionCall: { name: 'inspect_node_artifact', args: { nodeId: 'node-a' } } },
    ]);
    expect(outgoingContents(1)[2]?.parts).toEqual([
      { functionResponse: { name: 'inspect_node_artifact', response: { content: expect.any(String) } } },
    ]);
  });

  it('preserves an ID-only follower once a signed tool round is established', async () => {
    const { client } = roundRobin();
    const target = client.resolveTarget(`fixture/${model}`);
    const messages: LlmMessage[] = [{ role: 'user', content: 'Check the fixture over multiple steps.' }];
    const signed = inspect('signed-opening-id', 'node-a', callSignature);
    const follower = inspect('unsigned-follower-id', 'node-b');
    reply(candidate([signed], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    reply(candidate([follower], 'STOP'));
    appendFixtureToolResult(messages, await client.streamTurn({ target, messages }));
    reply(candidate([{ text: 'Signed tool round done.' }], 'STOP'));

    await expect(client.streamTurn({ target, messages })).resolves.toMatchObject({ text: 'Signed tool round done.' });
    expect(sawAccounts()).toEqual([accountA, accountA, accountA]);
    expect(vi.mocked(outboundFetch).mock.calls.map(([, request]) => request?.redirect))
      .toEqual([undefined, 'error', 'error']);
    const wire = outgoingContents(2);
    expect(wire[1]?.parts).toEqual([signed]);
    expect(wire[3]?.parts).toEqual([follower]);
    expect(wire[4]?.parts).toEqual([
      { functionResponse: { id: 'unsigned-follower-id', name: 'inspect_node_artifact', response: { content: 'Fixture tool result' } } },
    ]);
  });

  it('preserves old key rotation for an unsigned function call', async () => {
    const { provider } = roundRobin();
    reply(candidate([inspect('unsigned-id', 'node-a')], 'STOP'));
    reply(candidate([{ text: 'Done after ordinary rotation.' }], 'STOP'));
    const { result } = await ask(provider);
    expect(result.assistantMessage.content).toContain('Done after ordinary rotation.');
    expect(sawAccounts()).toEqual([accountA, accountB]);
    expect(vi.mocked(outboundFetch).mock.calls[1]?.[1]?.redirect).toBeUndefined();
    expect(outgoingContents(1)[1]?.parts).toEqual([
      { functionCall: { name: 'inspect_node_artifact', args: { nodeId: 'node-a' } } },
    ]);
  });

  it('omits provider-native continuation if the original response was redirected', async () => {
    const call = inspect('redirected-fixture-id', 'node-a', callSignature);
    const response = new Response('data: ' + JSON.stringify(candidate([call], 'STOP')) + '\n\n');
    Object.defineProperty(response, 'redirected', { value: true });
    vi.mocked(outboundFetch).mockResolvedValueOnce({ response, effectiveProxy: null, clearGuard: vi.fn() });
    reply(candidate([{ text: 'Ordinary fallback.' }], 'STOP'));
    const { result } = await ask();

    expect(result.assistantMessage.content).toContain('Ordinary fallback.');
    expect(vi.mocked(outboundFetch).mock.calls.map(([, request]) => request?.redirect))
      .toEqual([undefined, undefined]);
    expect(outgoingContents(1)[1]?.parts).toEqual([
      { functionCall: { name: 'inspect_node_artifact', args: { nodeId: 'node-a' } } },
    ]);
    expect(JSON.stringify(outgoingContents(1))).not.toContain('redirected-fixture-id');
    expect(JSON.stringify(outgoingContents(1))).not.toContain(callSignature);
  });

  it('keeps the native state out of serializable results and unrelated model/protocol requests', async () => {
    const { client } = fixture();
    const target = client.resolveTarget(`fixture/${model}`);
    const user = { role: 'user', content: 'Check the fixture.' } as const;
    reply(candidate([inspect('fixture-native-id', 'node-a', callSignature)], 'STOP'));
    const first = await client.streamTurn({ target, messages: [user] });
    const assistant = toAssistantLlmMessage(first);
    const messages = [
      user,
      assistant,
      { role: 'tool', toolCallId: first.toolCalls[0]!.id, toolName: 'inspect_node_artifact', content: 'Fixture result' } as const,
    ];
    expect(JSON.stringify([first, assistant])).not.toContain(callSignature);
    expect(JSON.stringify([first, assistant])).not.toContain('fixture-native-id');

    reply(candidate([{ text: 'Other Gemini model.' }], 'STOP'));
    await client.streamTurn({ target: { ...target, model: { ...target.model, id: 'fixture-other-model' } }, messages });
    expect(outgoingContents(1)[1]?.parts).toEqual([
      { functionCall: { name: 'inspect_node_artifact', args: { nodeId: 'node-a' } } },
    ]);
    expect(JSON.stringify(outgoingContents(1))).not.toContain('fixture-native-id');
    expect(JSON.stringify(outgoingContents(1))).not.toContain(callSignature);

    reply({ choices: [{ index: 0, delta: { content: 'Compatible ordinary response.' }, finish_reason: 'stop' }] });
    await client.streamTurn({ target: { ...target, protocol: 'chat', baseUrl: 'https://other.invalid/v1' }, messages });
    const normalizedBody = String(vi.mocked(outboundFetch).mock.calls[2]?.[1]?.body);
    expect(normalizedBody).toContain('inspect_node_artifact');
    expect(normalizedBody).not.toContain('fixture-native-id');
    expect(normalizedBody).not.toContain(callSignature);
  });

  it('uses the same native continuation for a Graph Node and leaves opaque data out of the run trace', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-gemini-continuation-'));
    try {
      const { settings, client } = fixture();
      const graph = GraphSchema.parse({
        id: 'fixture-graph', taskId: 'fixture-task', title: 'Fixture', rootGoal: 'Check', repoPath: cwd,
        nodes: [{
          id: 'fixture-node', type: 'review', title: 'Fixture node', prompt: 'Check',
          config: { model: `fixture/${model}` }, position: { x: 0, y: 0 },
        }],
        edges: [], createdAt: 0, updatedAt: 0,
      });
      const node = graph.nodes[0]!;
      const calls = { functionCall: { id: 'fixture-native-node', name: 'read_file', args: { path: 'unused' } }, thoughtSignature: callSignature };
      reply(candidate([calls], 'STOP'));
      reply(candidate([{ text: 'Node done.' }], 'STOP'));
      const emit = vi.fn();
      const runs: Record<string, Run> = {};
      const runner = new NodeRunner(client, new ToolRegistry(), { emit });
      const status = await runner.executeNode({
        taskId: graph.taskId, graph, runs, node, settings,
        hooks: {
          waitIfPaused: async () => true, waitForGuard: async () => false,
          onProposeSubnodes: vi.fn(), onPersist: vi.fn(), abortSignal: { aborted: false },
        },
      });
      expect(status).toBe('completed');
      expect(outboundFetch).toHaveBeenCalledTimes(2);
      expect(outgoingContents(1).at(-2)).toEqual({ role: 'model', parts: [calls] });
      expect(outgoingContents(1).at(-1)).toMatchObject({
        role: 'user', parts: [{ functionResponse: { id: 'fixture-native-node', name: 'read_file' } }],
      });
      expect(JSON.stringify([runs, emit.mock.calls])).not.toContain(callSignature);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});
