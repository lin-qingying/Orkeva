import { describe, expect, it } from 'vitest';
import { GraphSchema, NodeSchema, RunSchema, type EdgePayloadMode, type ToolNodeKind, type ToolNodeSnapshot } from '@orkeva/shared';
import { compileNodeContext, extractEdgePayload } from '../context/compiler.js';
import { projectToolSnapshotForModel } from '../context/network-tool-diagnostics.js';

const url = 'https://fixture-user:fixture-password@fixture.invalid/account-route?parameter=fixture-query#fixture-fragment';
const snapshot: ToolNodeSnapshot = {
  status: 'ok',
  httpStatus: 200,
  latencyMs: 4,
  ports: [],
  logTail: ['fixture-local-log'],
  consoleErrors: ['fixture-console-detail'],
  networkErrors: ['fixture-network-detail'],
  screenshotUrl: '/api/assets/fixture/browser_snapshot_reference.png',
  pageTitle: 'fixture-private-title',
  responseHeaders: { 'x-example': 'fixture-header' },
  responsePreview: 'ordinary requested response',
};

function node(kind: ToolNodeKind, value = snapshot) {
  return NodeSchema.parse({
    id: 'network-tool', type: 'tool', nodeKind: 'tool', title: 'Network check', prompt: '',
    position: { x: 0, y: 0 },
    toolConfig: { toolKind: kind, method: 'GET', url },
    toolSnapshot: value,
  });
}

describe('network tool context for models', () => {
  it.each(['summary', 'diff', 'files', 'error'] as const)(
    'omits HTTP response content and raw configuration in %s mode',
    (mode) => {
      const payload = extractEdgePayload(node('http_client'), mode);
      expect(payload.content).not.toMatch(/fixture-(user|password|query|fragment|header|local-log|network-detail)|account-route/);
      expect(payload.content).not.toContain(snapshot.responsePreview);
      if (mode === 'summary' || mode === 'error') expect(payload.content).toContain('https://fixture.invalid');
    },
  );

  it('allows an explicitly full edge to transport a successful HTTP body but never headers', () => {
    const tool = node('http_client');
    const payload = extractEdgePayload(tool, 'full');
    expect(payload.content).toContain('GET https://fixture.invalid');
    expect(payload.content).toContain(snapshot.responsePreview);
    expect(payload.content).not.toMatch(/fixture-(user|password|query|fragment|header)|account-route/);
    expect(tool.toolSnapshot?.responseHeaders).toEqual(snapshot.responseHeaders);
    expect(tool.toolConfig?.url).toBe(url);
  });

  it('shows browser diagnostics as counts, without copying old trace or title', () => {
    const tool = node('browser', { ...snapshot, status: 'error', error: 'fixture-legacy-detail', httpStatus: 502 });
    const summary = extractEdgePayload(tool, 'summary');
    expect(summary.content).toContain('1 console error(s)');
    expect(summary.content).toContain('1 network error(s)');
    expect(summary.content).toContain('HTTP 502');
    expect(summary.content).not.toMatch(/fixture-(legacy-detail|user|password|query|network-detail|console-detail|private-title|header)/);
    expect(summary.content).not.toContain(snapshot.screenshotUrl);
    expect(extractEdgePayload(tool, 'files').content).toContain(snapshot.screenshotUrl);
    expect(extractEdgePayload(tool, 'full').content).toContain(snapshot.screenshotUrl);
    expect(tool.toolSnapshot?.consoleErrors).toEqual(snapshot.consoleErrors);
  });

  it('does not forward unrecognized screenshot references', () => {
    const tool = node('browser', { ...snapshot, screenshotUrl: url });
    expect(extractEdgePayload(tool, 'files').content).not.toContain(url);
  });

  it('keeps inspect and all edge modes free of historical HTTP error content', () => {
    const tool = node('http_client', {
      ...snapshot, status: 'error', error: 'fixture-legacy-diagnostic', httpStatus: 401,
      responsePreview: 'fixture-legacy-body',
    });
    const modes: EdgePayloadMode[] = ['summary', 'diff', 'files', 'error', 'full'];
    for (const mode of modes) {
      expect(extractEdgePayload(tool, mode).content).not.toMatch(/fixture-(legacy-|header|query)/);
    }
    const inspect = projectToolSnapshotForModel(tool.toolConfig, tool.toolSnapshot, 'inspect');
    expect(inspect).toMatchObject({ status: 'error', httpStatus: 401, error: 'HTTP 401' });
    expect(inspect?.responsePreview).toBeUndefined();
    expect(inspect?.responseHeaders).toBeUndefined();
    expect(projectToolSnapshotForModel(tool.toolConfig, snapshot, 'inspect')?.responsePreview).toBeUndefined();
    expect(projectToolSnapshotForModel(undefined, tool.toolSnapshot, 'inspect')?.error).toBeUndefined();
  });

  it('preserves safe diagnostics when a historical network snapshot omitted its arrays', () => {
    const tool = node('browser');
    const oldSnapshot = {
      status: 'error', httpStatus: 503, latencyMs: 'fixture-private-metadata',
      error: 'fixture-private-legacy-error',
    } as unknown as ToolNodeSnapshot;
    const result = projectToolSnapshotForModel(tool.toolConfig, oldSnapshot, 'inspect');
    expect(result).toMatchObject({ status: 'error', error: 'HTTP 503', consoleErrors: [], networkErrors: [] });
    expect(JSON.stringify(result)).not.toContain('fixture-private');
  });

  it('does not include historical HTTP args or previews when replaying an ordinary run trace', () => {
    const source = NodeSchema.parse({
      id: 'code', type: 'code', title: 'Fixture', prompt: '', position: { x: 0, y: 0 },
      artifact: { summary: 'ordinary artifact' },
    });
    const run = RunSchema.parse({
      id: 'run', nodeId: source.id, status: 'completed', startedAt: 0, output: '',
      compiledContext: { nodeId: source.id, rootGoal: '', slices: [], totalTokens: 0, budgetTokens: 100, compiledAt: 0 },
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      steps: [
        { id: 'network', kind: 'tool', callId: 'network', tool: 'http_fetch', status: 'error',
          argsSummary: 'GET ' + url, preview: 'fixture-historical-preview', timestamp: 0 },
        { id: 'other', kind: 'tool', callId: 'other', tool: 'other_tool', status: 'ok',
          argsSummary: 'ordinary tool args', preview: 'ordinary preview', timestamp: 1 },
      ],
    });
    const result = extractEdgePayload(source, 'full', run);
    expect(result.content).toContain('[tool:http_fetch] => error');
    expect(result.content).toContain('[tool:other_tool] ordinary tool args => ordinary preview');
    expect(result.content).not.toMatch(/fixture-(user|password|query|fragment|historical-preview)|account-route/);
    expect(run.steps[0]).toMatchObject({ argsSummary: 'GET ' + url, preview: 'fixture-historical-preview' });
  });

  it('skips disabled edges and observes the enabled edge mode in compiled context', () => {
    const source = node('http_client');
    const downstream = NodeSchema.parse({ id: 'target', type: 'code', title: 'Target', prompt: '', position: { x: 0, y: 0 } });
    const makeGraph = (enabled: boolean, payloadMode: EdgePayloadMode) => GraphSchema.parse({
      id: 'fixture', taskId: 'fixture', title: 'fixture', repoPath: '/fixture', rootGoal: '',
      nodes: [source, downstream],
      edges: [{ id: 'edge', source: source.id, target: downstream.id, edgeKind: 'context', enabled, payloadMode }],
      createdAt: 0, updatedAt: 0,
    });

    expect(compileNodeContext(makeGraph(false, 'full'), downstream.id).slices).toEqual([]);
    const summary = compileNodeContext(makeGraph(true, 'summary'), downstream.id).slices[0]?.content;
    expect(summary).not.toContain(snapshot.responsePreview);
    const full = compileNodeContext(makeGraph(true, 'full'), downstream.id).slices[0]?.content;
    expect(full).toContain(snapshot.responsePreview);
    expect(full).not.toContain('fixture-query');
  });
});
