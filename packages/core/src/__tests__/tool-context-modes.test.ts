import { expect, it } from 'vitest';
import { EdgePayloadModeSchema, GraphSchema, NodeSchema, type ToolNodeKind } from '@orkeva/shared';
import { compileNodeContext, extractEdgePayload, formatCompiledContextXml } from '../context/compiler.js';
import { projectToolSnapshotForModel } from '../context/network-tool-diagnostics.js';

function source(toolKind: ToolNodeKind) {
  return NodeSchema.parse({
    id: 'src', type: 'tool', title: 'Result', prompt: 'fixture-prompt', position: { x: 0, y: 0 },
    toolConfig: {
      toolKind, command: 'fixture-command', dbPath: 'fixture-path', sql: 'fixture-sql',
      previewCode: 'fixture-code', previewFormat: 'svg',
    },
    // A saved snapshot can include fields from an earlier tool configuration.
    toolSnapshot: {
      status: 'ok', sessionId: 'fixture-session', ports: [4321], exitCode: 0, logTail: ['fixture-log'],
      consoleErrors: ['fixture-console'], networkErrors: ['fixture-network'], responsePreview: 'fixture-response',
      tables: [{ name: 'fixture-table', columns: ['fixture-column'] }],
      columns: ['fixture-column'], rows: [['fixture-record']], rowCount: 1,
    },
  });
}

for (const [kind, text] of [
  ['terminal', 'fixture-log'], ['database', 'fixture-record'], ['live_preview', 'fixture-code'],
] as const) {
  it(`routes ${kind} content only through an explicitly enabled full edge`, () => {
    const tool = source(kind);
    const original = source(kind);
    const graph = GraphSchema.parse({
      id: 'g', taskId: 't', title: 'Test', rootGoal: 'Test', repoPath: '/test', createdAt: 1, updatedAt: 1,
      nodes: [tool, { id: 'dst', type: 'code', title: 'Consumer', prompt: '', position: { x: 0, y: 0 } }],
      edges: [
        { id: 'edge', source: 'src', target: 'dst', payloadMode: 'summary' },
        { id: 'disabled', source: 'src', target: 'dst', enabled: false, payloadMode: 'full' },
      ],
    });
    for (const mode of EdgePayloadModeSchema.options) {
      graph.edges[0]!.payloadMode = mode;
      const ctx = compileNodeContext(graph, 'dst');
      expect(ctx.slices).toHaveLength(1);
      const payload = extractEdgePayload(tool, mode);
      expect(ctx.slices[0]!.content).toBe(payload.content);
      if (mode === 'full') {
        expect(formatCompiledContextXml(ctx)).toContain(text);
        expect(payload.content).not.toMatch(/fixture-(response|console|network|session|prompt)/);
      } else {
        expect([payload.preview, payload.content, formatCompiledContextXml(ctx)].join(' ')).not.toContain('fixture-');
      }
    }
    expect(tool).toEqual(original);
  });

  it(`does not include ${kind} raw errors in status summaries or inspection`, () => {
    const tool = source(kind);
    const snap = tool.toolSnapshot!;
    snap.status = 'error';
    snap.error = 'fixture-raw-error';
    if (kind === 'terminal') snap.exitCode = 1;
    for (const mode of ['summary', 'error', 'files', 'diff'] as const) {
      const { content } = extractEdgePayload(tool, mode);
      expect(content).not.toContain('fixture-');
      if (mode === 'error' || mode === 'summary') {
        expect(content).toContain('error');
        if (kind === 'terminal') expect(content).toContain('Exit code: 1');
        if (kind === 'database') expect(content).toContain('Rows: 1');
        if (kind === 'live_preview') expect(content).toContain('Format: svg');
      }
    }
    const inspected = projectToolSnapshotForModel(tool.toolConfig, snap, 'inspect');
    expect(inspected?.status).toBe('error');
    expect(JSON.stringify(inspected)).not.toContain('fixture-');
  });
}

it('handles saved tool records without a kind, config, result arrays or a known payload mode', () => {
  const tool = source('database');
  tool.toolConfig = undefined;
  expect(extractEdgePayload(tool, 'summary').content).not.toContain('fixture-');
  const legacy = source('terminal');
  legacy.toolSnapshot = { status: 'ok' } as typeof legacy.toolSnapshot;
  expect(extractEdgePayload(legacy, 'summary').content).not.toContain('fixture-');
  expect(extractEdgePayload(source('database'), 'old' as 'full').content).not.toContain('fixture-');
});
