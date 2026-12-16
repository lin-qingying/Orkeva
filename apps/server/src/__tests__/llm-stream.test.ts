import {
  AppSettingsSchema,
  ProviderConfigSchema,
  ProviderModelEntrySchema,
  type WireProtocol,
} from '@orkeva/shared';
import { Response } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';

// Exercise the public turn API without making any provider requests.
vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));
vi.mock('../infrastructure/logging/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

afterEach(() => vi.resetAllMocks());

function frame(data: unknown): string {
  return 'data: ' + JSON.stringify(data) + '\n\n';
}

function turn(
  protocol: WireProtocol,
  response: Response | string,
  options: Pick<Parameters<MultiProtocolLlmClient['streamTurn']>[0], 'onTextDelta' | 'abortSignal'> & {
    streamEnabled?: boolean;
  } = {},
) {
  const { streamEnabled = true, ...callbacks } = options;
  const client = new MultiProtocolLlmClient({} as LocalProviderStore, () => AppSettingsSchema.parse({}));
  vi.mocked(outboundFetch).mockResolvedValueOnce({
    response: typeof response === 'string' ? new Response(response) : response,
    effectiveProxy: null,
    clearGuard: vi.fn(),
  });
  return client.streamTurn({
    target: {
      provider: ProviderConfigSchema.parse({ id: 'fixture', name: 'Fixture', maxRetries: 0, streamEnabled }),
      model: ProviderModelEntrySchema.parse({ id: 'test' }),
      baseUrl: 'https://fixture.invalid',
      keys: [],
      protocol,
    },
    messages: [{ role: 'user', content: 'test' }],
    ...callbacks,
  });
}

const delta = frame({ type: 'response.output_text.delta', delta: '答案' });
const complete = frame({ type: 'response.completed', response: { status: 'completed', usage: { total_tokens: 2 } } });
const tool = frame({
  type: 'response.output_item.done',
  item: { type: 'function_call', name: 'lookup', call_id: 'call_1', arguments: '{"id":1}' },
});
const chat = frame({ choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: null }] });
const anthropic = frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } });
const gemini = frame({ candidates: [{ content: { parts: [{ text: 'hello' }] } }] });

describe('LLM stream completion', () => {
  it('reads split UTF-8, CRLF, comments, multiline data and a final event without trailing LF', async () => {
    const body = ': ping\r\n\r\nevent: response.output_text.delta\r\n' +
      'data: {"type":"response.output_text.delta",\r\ndata: "delta":"答案"}\r\n\r\n' + complete.trim();
    const bytes = new TextEncoder().encode(body);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const b of bytes) controller.enqueue(Uint8Array.of(b));
        controller.close();
      },
    });
    const onTextDelta = vi.fn();
    await expect(turn('responses', new Response(stream), { onTextDelta })).resolves.toMatchObject({
      text: '答案', usage: { totalTokens: 2 },
    });
    expect(onTextDelta).toHaveBeenCalledExactlyOnceWith('答案');
  });

  it.each([
    ['responses', delta, complete, delta],
    ['responses', delta, complete, tool],
    ['chat', chat, frame({ choices: [{ finish_reason: 'stop' }] }), chat],
    ['anthropic', anthropic, frame({ type: 'message_stop' }), anthropic],
    ['gemini', gemini, frame({ candidates: [{ finishReason: 'STOP' }] }), gemini],
  ] as const)('rejects extra %s output after the model terminal without forwarding it', async (protocol, start, end, tail) => {
    const onTextDelta = vi.fn();
    await expect(turn(protocol, start + end + tail, { onTextDelta })).rejects.toThrow(/after model completion/);
    expect(onTextDelta).toHaveBeenCalledOnce();
  });

  it('rejects a repeated terminal or a failure between the model terminal and [DONE]', async () => {
    await expect(turn('responses', delta + complete + complete)).rejects.toThrow(/after model completion/);
    const failure = frame({ type: 'response.failed' });
    await expect(turn('responses', delta + complete + failure + 'data: [DONE]\n\n')).rejects.toThrow('response.failed');
  });

  it.each(['\n', '\r\n', '\r'])('returns immediately and unlocks a still-open stream on [DONE] with %j', async (nl) => {
    const cancel = vi.fn();
    const source = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(delta + complete + 'data: [DONE]' + nl + nl));
      },
      cancel,
    });
    const abort = new AbortController();
    const guard = setTimeout(() => abort.abort(), 1000); // Fail fast if the reader waits for EOF.
    try {
      await expect(turn('responses', new Response(source), { abortSignal: abort.signal })).resolves.toMatchObject({
        text: '答案', usage: { totalTokens: 2 },
      });
    } finally {
      clearTimeout(guard);
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });

  it('accepts Anthropic pings and SSE comments after its model terminal', async () => {
    const end = frame({ type: 'message_stop' });
    const ping = 'event: ping\n' + frame({ type: 'ping' });
    await expect(turn('anthropic', anthropic + end + ping + ': ping\n\n')).resolves.toMatchObject({ text: 'hello' });
  });

  it('does not let a later Gemini candidate complete the primary one', async () => {
    const first = frame({ candidates: [{ index: 0, content: { parts: [{ text: 'first' }] } }] });
    const second = frame({ candidates: [{ index: 1, finishReason: 'STOP', content: { parts: [{ text: 'other' }] } }] });
    const onTextDelta = vi.fn();
    await expect(turn('gemini', first + second, { onTextDelta })).rejects.toThrow(/incomplete stream/);
    expect(onTextDelta).toHaveBeenCalledExactlyOnceWith('first');
  });

  it('selects Gemini index zero across reordered chunks and preserves trailing usage', async () => {
    const start = frame({ candidates: [
      { index: 1, finishReason: 'STOP', content: { parts: [{ text: 'other' }] } },
      { index: 0, content: { parts: [{ text: 'first' }] } },
    ] });
    const end = frame({ candidates: [{ index: 0, finishReason: 'STOP' }] });
    const tail = frame({ candidates: [{ index: 2, finishReason: 'STOP' }] }) +
      frame({ usageMetadata: { totalTokenCount: 17 } });
    const onTextDelta = vi.fn();
    await expect(turn('gemini', start + end + tail, { onTextDelta })).resolves.toMatchObject({
      text: 'first', usage: { totalTokens: 17 },
    });
    expect(onTextDelta).toHaveBeenCalledExactlyOnceWith('first');
  });

  it('allows a completed tool-only response', async () => {
    await expect(turn('responses', tool + complete)).resolves.toMatchObject({
      toolCalls: [{ name: 'lookup', id: 'call_1', argumentsJson: '{"id":1}' }],
    });
  });

  it('leaves non-streaming Chat Completions on its JSON path', async () => {
    const response = JSON.stringify({ choices: [{ message: { content: 'json' } }] });
    await expect(turn('chat', response, { streamEnabled: false })).resolves.toMatchObject({ text: 'json' });
  });

  it('rejects an incomplete Responses message item despite an overall completion marker', async () => {
    const itemDone = (status: string) => frame({ type: 'response.output_item.done', item: {
      type: 'message', status,
    } });
    await expect(turn('responses', delta + itemDone('completed') + complete)).resolves.toMatchObject({ text: '答案' });
    await expect(turn('responses', delta + itemDone('incomplete') + complete)).rejects.toThrow('incomplete output item');
  });

  it('validates fragmented tool arguments only when the full call is available', async () => {
    const start = frame({ choices: [{ delta: { tool_calls: [
      { index: 0, id: 'call_1', function: { name: 'lookup', arguments: '{"id":' } },
    ] } }] });
    const rest = frame({ choices: [{ delta: { tool_calls: [
      { index: 0, function: { arguments: '1}' } },
    ] } }] });
    const end = frame({ choices: [{ finish_reason: 'tool_calls' }] });
    await expect(turn('chat', start + rest + end)).resolves.toMatchObject({
      toolCalls: [{ id: 'call_1', name: 'lookup', argumentsJson: '{"id":1}' }],
    });
    await expect(turn('chat', start + end)).rejects.toThrow('malformed tool arguments');
    await expect(turn('chat', chat + end)).rejects.toThrow('missing tool calls');
  });

  it('prevents a completed indicator from concealing damaged tool calls', async () => {
    const damaged = frame({ type: 'response.output_item.done', item: {
      type: 'function_call', name: 'lookup', arguments: '{}', status: 'incomplete',
    } });
    await expect(turn('responses', delta + damaged + complete)).rejects.toThrow('incomplete output item');
    const bad = frame({ candidates: [{ finishReason: 'STOP', content: {
      parts: [{ functionCall: { name: 'lookup', args: [] } }],
    } }] });
    await expect(turn('gemini', bad)).rejects.toThrow('malformed tool arguments');
    const missingStart = frame({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{}' } });
    await expect(turn('anthropic', anthropic + missingStart + frame({ type: 'message_stop' })))
      .rejects.toThrow('malformed tool delta');
  });

  it('rejects a malformed text delta even if earlier text and a terminal are valid', async () => {
    const bad = frame({ type: 'response.output_text.delta', delta: {} });
    await expect(turn('responses', delta + bad + complete)).rejects.toThrow('malformed text delta');
  });

  it.each(['response.failed', 'response.incomplete', 'response.cancelled', 'error'])(
    'rejects %s after partial text or a pending tool call, without echoing payloads',
    async (type) => {
      const result = turn('responses', delta + tool + frame({ type, message: 'sensitive data' }) + complete);
      await expect(result).rejects.toThrow(type);
      await expect(result).rejects.not.toThrow('sensitive data');
    },
  );

  it.each(['data: {bad}\n\n', 'data: {}[]', 'data: null\n\n', 'data: []\n\n'])(
    'rejects malformed payload %j, even after valid data',
    async (bad) => {
      await expect(turn('responses', delta + complete + bad)).rejects.toThrow(/malformed/i);
    },
  );

  it('propagates callback errors rather than treating them as malformed frames', async () => {
    const onTextDelta = () => { throw new Error('sink failed'); };
    await expect(turn('responses', delta + complete, { onTextDelta })).rejects.toThrow('sink failed');
  });

  it('rejects a failure reported only by the SSE event name', async () => {
    await expect(turn('responses', 'event: error\ndata: {"message":"oops"}\n\n' + complete)).rejects.toThrow('error');
  });

  it('does not accept a completed event with nested failure status', async () => {
    const end = frame({ type: 'response.completed', response: { status: 'incomplete' } });
    await expect(turn('responses', delta + end)).rejects.toThrow(/incomplete/i);
  });

  it.each([
    ['responses', delta],
    ['responses', tool + 'data: [DONE]\n\n'],
    ['anthropic', anthropic],
    ['gemini', gemini],
    ['chat', chat + 'data: [DONE]\n\n'],
  ] as const)('rejects %s when transport ends without a successful model terminal', async (protocol, body) => {
    await expect(turn(protocol, body)).rejects.toThrow(/incomplete/i);
  });

  it('rejects a missing stream body, or a terminal-only response with no output', async () => {
    await expect(turn('responses', new Response(null))).rejects.toThrow(/incomplete/i);
    await expect(turn('responses', complete)).rejects.toThrow(/empty/i);
  });

  it('keeps HTTP, transport and cancellation errors distinct', async () => {
    await expect(turn('responses', new Response('unavailable', { status: 503 }))).rejects.toThrow(/HTTP 503/);
    const errored = new ReadableStream<Uint8Array>({ start(c) { c.error(new Error('link lost')); } });
    await expect(turn('responses', new Response(errored))).rejects.toThrow('link lost');
    const abortSignal = { aborted: false };
    const cancel = vi.fn();
    const source = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode(delta + complete)); },
      cancel,
    });
    await expect(turn('responses', new Response(source), {
      abortSignal,
      onTextDelta: () => { abortSignal.aborted = true; },
    })).rejects.toThrow('Execution aborted');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('preserves final chat usage and does not require a delta on the finish frame', async () => {
    const end = frame({ choices: [{ index: 0, finish_reason: 'stop' }] });
    const usage = frame({ choices: [], usage: { total_tokens: 17 } });
    await expect(turn('chat', chat + end + usage + 'data: [DONE]\n\n')).resolves.toMatchObject({
      text: 'hello', usage: { totalTokens: 17 },
    });
  });

  it('accepts a complete Anthropic message and a Gemini STOP', async () => {
    const messageEnd = frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }) +
      frame({ type: 'message_stop' });
    await expect(turn('anthropic', anthropic + messageEnd)).resolves.toMatchObject({ text: 'hello' });
    const finish = frame({ candidates: [{ finishReason: 'STOP' }] });
    await expect(turn('gemini', gemini + finish)).resolves.toMatchObject({ text: 'hello' });
  });

  it.each([
    ['chat', chat + frame({ choices: [{ finish_reason: 'length' }] }) + 'data: [DONE]\n\n'],
    ['anthropic', anthropic + frame({ type: 'error', error: { type: 'overloaded_error' } })],
    ['anthropic', anthropic + frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }) + frame({ type: 'message_stop' })],
    ['gemini', gemini + frame({ candidates: [{ finishReason: 'MAX_TOKENS' }] })],
    ['gemini', frame({ promptFeedback: { blockReason: 'SAFETY' } })],
  ] as const)('fails instead of completing a %s turn with a non-success reason', async (protocol, body) => {
    await expect(turn(protocol, body)).rejects.toThrow(/error|incomplete|blocked/i);
  });
});
