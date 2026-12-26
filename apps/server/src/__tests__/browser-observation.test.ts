import fs from 'node:fs';
import { Response } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileNodeContext, extractEdgePayload, type GraphRepository, type TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, capturedBrowserFix, GraphSchema, type BrowserObservationOwner, type ToolNodeSnapshot } from '@orkeva/shared';
import { BrowserObservationChanged, GraphService } from '../services/graph-service.js';
import { probeBrowserToolNode } from '../infrastructure/tools/live-tool-runtime.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import { createTaskRoutes } from '../routes/tasks.js';

vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));
const settings = AppSettingsSchema.parse({});
const owner: BrowserObservationOwner = { taskId: 'task', graphId: 'graph', graphCreatedAt: 1, nodeId: 'browser' };
const captured = { ...owner, id: '9333271c-d6bc-4ec5-abda-12b8e2e7fed1', viewport: 'mobile' as const,
  requestedOrigin: 'https://request.invalid', documentOrigin: 'https://document.invalid', capturedAt: 46 };
const snapshot: ToolNodeSnapshot = { browserObservation: captured, status: 'error', httpStatus: 502, ports: [], logTail: [],
  consoleErrors: ['TypeError: private-secret', 'private-secret'], networkErrors: ['HTTP 504 https://third.invalid/private-secret'] };
afterEach(() => vi.restoreAllMocks());

function fixture() {
  const graph = GraphSchema.parse({ id: owner.graphId, taskId: owner.taskId, repoPath: '/never-access', title: '', rootGoal: '',
    createdAt: 1, updatedAt: 1, edges: [], nodes: [{ id: owner.nodeId, type: 'tool', nodeKind: 'tool', title: 'Browser', prompt: '',
      position: { x: 0, y: 0 }, toolConfig: { toolKind: 'browser', url: 'https://unobserved.invalid' }, toolSnapshot: snapshot }] });
  const graphs = { getByTaskId: () => graph, listRuns: () => ({}), saveGraph: vi.fn() } as unknown as GraphRepository;
  const tasks = { getById: () => ({ id: owner.taskId }), save: vi.fn() } as unknown as TaskRepository;
  const service = new GraphService(graphs, tasks, { emit: vi.fn() }, { runWaveLoop: vi.fn() } as never, () => settings);
  vi.spyOn(service, 'requireWorkspace').mockReturnValue({} as never);
  vi.spyOn(service, 'getNodeWorkspace').mockResolvedValue('/never-access');
  return { graph, service, parent: graph.nodes[0]! };
}

it('keeps only closed diagnostic categories, origin(s), status, time and an exact capture identity', () => {
  const result = capturedBrowserFix(snapshot, owner)!;
  expect(result.prompt).toContain('TypeError ×1');
  expect(result.prompt).toContain('HTTP 504 ×1');
  expect(result.prompt).toContain('HTTP 502');
  expect(result.prompt).not.toMatch(/private-secret|third.invalid/);
  for (const altered of [{ taskId: 'another' }, { graphCreatedAt: 2 }, { graphId: 'new' }, { nodeId: 'same-title' }]) {
    expect(capturedBrowserFix(snapshot, { ...owner, ...altered })).toBeUndefined();
  }
  expect(capturedBrowserFix({ ...snapshot, browserObservation: undefined }, owner)).toBeUndefined();
  expect(capturedBrowserFix({ ...snapshot, browserObservation: { ...captured, requestedOrigin: 'https://document.invalid/private' } }, owner)).toBeUndefined();
});

describe('immutable repair projection with real graph mutations but no execution', () => {
  const input = { expectedBrowserObservationId: captured.id, title: 'Fix', prompt: 'untrusted private draft', type: 'fix' as const,
    edgeKind: 'feedback' as const, payloadMode: 'error' as const, autoRun: false };
  it('a config edit before append and a new capture after append cannot retarget a queued fix', async () => {
    const { service, graph, parent } = fixture();
    expect(extractEdgePayload(parent, 'error').content).toContain('URL: https://document.invalid');
    expect(extractEdgePayload(parent, 'error').content).not.toContain('unobserved.invalid');
    const fix = (await service.appendNode(owner.taskId, owner.nodeId, input))!;
    expect(graph.edges[0]?.edgeKind).toBe('derives');
    expect(fix.prompt).toContain('https://document.invalid');
    parent.toolSnapshot = { ...snapshot, browserObservation: { ...captured, documentOrigin: 'https://other.invalid' }, httpStatus: 409 };
    expect(fix.prompt).toContain('HTTP 502');
    expect(fix.prompt).not.toMatch(/private|unobserved|other.invalid|409/);
    expect(compileNodeContext(graph, fix.id).slices).toEqual([]);
  });
  it('refuses a receipt superseded while awaiting workspace resolution, before appending or scheduling', async () => {
    const { service, parent, graph } = fixture();
    vi.mocked(service.getNodeWorkspace).mockImplementationOnce(async () => {
      parent.toolSnapshot = { ...snapshot, browserObservation: { ...captured, id: 'b4441bd9-5e31-4a27-bba3-5a781b33e067' } };
      return '/never-access';
    });
    await expect(service.appendNode(owner.taskId, owner.nodeId, { ...input, autoRun: true })).rejects.toThrow(BrowserObservationChanged);
    expect(graph.edges).toHaveLength(0); expect(graph.nodes).toHaveLength(1);
  });
});

it('issues origin-only receipts from the actual run, including redirects and failed requests (all network mocked)', async () => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(false);
  const response = new Response(null, { status: 502 });
  Object.defineProperty(response, 'url', { value: 'https://redirect.invalid/secret?key=token' });
  vi.mocked(outboundFetch).mockResolvedValueOnce({ response, effectiveProxy: null, clearGuard: vi.fn() });
  const cfg = { toolKind: 'browser' as const, url: 'https://user:pass@request.invalid/path?q=token', viewport: 'tablet' as const };
  const first = await probeBrowserToolNode(cfg, settings.network, undefined, owner);
  expect(first.browserObservation).toMatchObject({ ...owner, requestedOrigin: 'https://request.invalid', documentOrigin: 'https://redirect.invalid', viewport: 'tablet' });
  expect(JSON.stringify(first.browserObservation)).not.toMatch(/user|pass|token|path|secret/);
  vi.mocked(outboundFetch).mockRejectedValueOnce(new Error('sensitive'));
  const failed = await probeBrowserToolNode(cfg, settings.network, undefined, owner);
  expect(failed.browserObservation?.documentOrigin).toBeUndefined();
  expect(failed.browserObservation?.id).not.toBe(first.browserObservation?.id);
  expect(failed.browserObservation?.requestedOrigin).toBe('https://request.invalid');
});

it('late probe completion cannot replace a newer run on the same node', async () => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(false);
  const { graph, service } = fixture();
  const app = createTaskRoutes({} as never, {} as never, service, { settingsStore: { getSettings: () => settings } } as never);
  const endpoint = '/task/nodes/browser/tool/run';
  let resolve!: (value: Awaited<ReturnType<typeof outboundFetch>>) => void;
  let started!: () => void;
  const entered = new Promise<void>(ok => { started = ok; });
  vi.mocked(outboundFetch).mockImplementationOnce(() => new Promise(ok => { resolve = ok; started(); }));
  const later = () => ({ response: new Response(null, { status: 503 }), effectiveProxy: null, clearGuard: vi.fn() });
  vi.mocked(outboundFetch).mockResolvedValueOnce(later());
  const run = (url: string) => app.request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
  const a = run('https://a.invalid'); await entered;
  expect((await run('https://b.invalid')).status).toBe(200);
  resolve(later()); expect((await a).status).toBe(409);
  expect(graph.nodes[0]?.toolSnapshot?.browserObservation?.requestedOrigin).toBe('https://b.invalid');
});
