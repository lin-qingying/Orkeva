import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NodeInputManifest, Run } from '@orkeva/shared';
import { RunInputManifest } from './RunInputManifest';
import { savedInputProvenance } from './saved-input-provenance';

type Edge = NodeInputManifest['declared']['edges'][number];
type Resolved = NodeInputManifest['resolved'][number];
type Slice = Run['compiledContext']['slices'][number];

const edge = (edgeId: string, changes?: Partial<Edge>): Edge => ({
  edgeId, sourceNodeId: 'archived-source-' + edgeId, kind: 'context', enabled: true, consideredByCompiler: true,
  requestedMode: 'summary', ...changes,
});
const resolution = (edgeId: string, changes?: Partial<Resolved>): Resolved => ({
  edgeId, projection: 'summary', compiler: 'included', ...changes,
});
const slice = (edgeId: string, changes?: Partial<Slice>): Slice => ({
  edgeId, sourceNodeId: 'archived-source-' + edgeId, sourceTitle: 'saved label ' + edgeId,
  mode: 'summary', tokens: 4, content: 'synthetic opaque material', truncated: false,
  ...changes,
});

function saved(declared: Edge[], resolved: Resolved[], slices: Slice[]): Run {
  return {
    id: 'recorded-attempt', nodeId: 'historical-target', status: 'completed', startedAt: 10, endedAt: 15,
    steps: [], output: 'unused', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    compiledContext: { nodeId: 'historical-target', rootGoal: 'unused', compiledAt: 11, totalTokens: 4,
      budgetTokens: 128, slices },
    inputManifest: { version: 1, declared: { nodeInstruction: true, inheritGoal: false, edges: declared },
      resolved, sent: 'not-instrumented', handoffs: [], observations: [], unlistedObservationCount: 0 },
  };
}

function declarationMarkup(run: Run, isZh = false) {
  const html = renderToStaticMarkup(<RunInputManifest
    attempts={[run]} selectedRunId={run.id} onSelectRun={() => {}} isZh={isZh} />);
  return html.split(isZh ? '已保存的本地适配器记录' : 'Saved local adapter records')[0]!;
}

describe('single historical input declaration provenance', () => {
  it('labels the saved declaration source and attached title separately even when two edges share one source', () => {
    const first = edge('a', { sourceNodeId: 'one-archived-node' });
    const second = edge('b', { sourceNodeId: 'one-archived-node' });
    const run = saved([first, second], [resolution('a'), resolution('b')], [
      slice('a', { sourceNodeId: 'one-archived-node', sourceTitle: 'first archived label' }),
      slice('b', { sourceNodeId: 'one-archived-node', sourceTitle: 'second archived label' }),
    ]);
    expect(savedInputProvenance(run)).toMatchObject([
      { edgeId: 'a', state: 'recorded', sourceTitle: 'first archived label' },
      { edgeId: 'b', state: 'recorded', sourceTitle: 'second archived label' },
    ]);
    for (const isZh of [true, false]) {
      const html = declarationMarkup(run, isZh);
      expect(html).toContain(isZh ? '历史声明来源' : 'Historically declared source');
      expect(html).toContain(isZh ? '已保存的来源名称' : 'Saved source title');
      expect(html).toContain('one-archived-node');
      expect(html).not.toContain('synthetic opaque material');
    }
  });

  it.each([
    ['source identity', slice('selected', { sourceNodeId: 'different-source', sourceTitle: 'unrelated title' })],
    ['requested view', slice('selected', { mode: 'full', sourceTitle: 'unrelated title' })],
    ['compiler capture', slice('selected', { truncated: true, sourceTitle: 'unrelated title' })],
  ])('does not attach a title or a revision when archived %s disagrees', (_name, inconsistentSlice) => {
    const run = saved([edge('selected')], [
      resolution('selected', { projection: 'entity-summary', entityRevisionId: 'misleading-revision', entityRevisionVersion: 4 }),
    ], [inconsistentSlice]);
    expect(savedInputProvenance(run)).toMatchObject([{ edgeId: 'selected', state: 'unverifiable' }]);
    for (const isZh of [true, false]) {
      const html = declarationMarkup(run, isZh);
      expect(html).toContain('archived-source-selected');
      expect(html).toContain(isZh ? '所保存的来源记录无法核对' : 'Saved source records cannot be verified');
      expect(html).not.toMatch(/unrelated title|misleading-revision/);
    }
  });

  it('does not pick the last duplicate declaration, resolution or title and leaves independent rows readable', () => {
    const base = saved([edge('ok'), edge('bad')], [resolution('ok'), resolution('bad')], [slice('ok'), slice('bad')]);
    const manifest = base.inputManifest!;
    const duplicateVersions: Run[] = [
      { ...base, inputManifest: { ...manifest, declared: { ...manifest.declared,
        edges: [...manifest.declared.edges, edge('bad', { sourceNodeId: 'conflicting-declaration' })] } } },
      { ...base, inputManifest: { ...manifest, resolved: [...manifest.resolved,
        resolution('bad', { entityRevisionId: 'conflicting-resolution', entityRevisionVersion: 2 })] } },
      { ...base, compiledContext: { ...base.compiledContext, slices: [...base.compiledContext.slices,
        slice('bad', { sourceTitle: 'conflicting-title' })] } },
    ];
    for (const run of duplicateVersions) {
      expect(savedInputProvenance(run)).toMatchObject([
        { edgeId: 'ok', state: 'recorded', sourceTitle: 'saved label ok' },
        { edgeId: 'bad', state: 'unverifiable' },
      ]);
      const html = declarationMarkup(run);
      expect(html).toContain('saved label ok');
      expect(html.match(/Saved source records cannot be verified/g)).toHaveLength(1);
      expect(html).not.toMatch(/saved label bad|conflicting-declaration|conflicting-resolution|conflicting-title/);
    }
  });

  it('distinguishes expected omissions, waiting, limited inputs, lineage, disabled and absence of a resolution', () => {
    const declarations = [edge('omitted'), edge('waiting'), edge('limited'),
      edge('lineage', { kind: 'derives', consideredByCompiler: false }),
      edge('disabled', { enabled: false, consideredByCompiler: false }), edge('missing')];
    const run = saved(declarations, [
      resolution('omitted', { compiler: 'budget-omitted' }), resolution('waiting', { projection: 'awaiting-artifact' }),
      resolution('limited', { compiler: 'budget-truncated' }),
    ], [slice('waiting'), slice('limited', { truncated: true })]);
    const rows = savedInputProvenance(run);
    expect(rows.map(({ state }) => state)).toEqual(['recorded', 'recorded', 'recorded', 'lineage', 'disabled', 'not-recorded']);
    expect(rows[0]).not.toHaveProperty('sourceTitle');
    const html = declarationMarkup(run);
    for (const label of ['Omitted by budget', 'No-output placeholder', 'Clipped by budget', 'Lineage only', 'Disabled', 'No saved resolution record']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Saved source records cannot be verified');
  });

  it('checks actual compiling edge semantics instead of inferring lineage from an inconsistent flag', () => {
    const run = saved([
      edge('produces', { kind: 'produces' }), edge('feedback', { kind: 'feedback' }),
      edge('false-produces', { kind: 'produces', consideredByCompiler: false }),
      edge('true-derives', { kind: 'derives' }), edge('true-disabled', { enabled: false }),
    ], [resolution('produces'), resolution('feedback')], [slice('produces'), slice('feedback')]);
    expect(savedInputProvenance(run).map(({ state }) => state)).toEqual([
      'recorded', 'recorded', 'unverifiable', 'unverifiable', 'unverifiable',
    ]);
  });

  it.each(['files', 'summary-fallback', 'entity-detail'] as const)(
    'does not present %s for an archived summary request even when the saved slice appears to match', (projection) => {
      const run = saved([edge('one')], [resolution('one', { projection })], [slice('one')]);
      expect(savedInputProvenance(run)).toMatchObject([{ state: 'unverifiable' }]);
      expect(declarationMarkup(run)).toContain('Saved source records cannot be verified');
      expect(declarationMarkup(run)).not.toContain('saved label one');
    },
  );

  it('accepts compiler-produced fallback and special-source projections for their allowed modes', () => {
    const requests: Array<[Edge['requestedMode'], Resolved['projection']]> = [
      ['diff', 'summary-fallback'], ['files', 'summary-fallback'], ['error', 'summary-fallback'],
      ['files', 'entity-detail'], ['summary', 'entity-summary'], ['full', 'full'],
      ['diff', 'tool-snapshot'], ['error', 'decision'], ['files', 'goal'], ['full', 'awaiting-artifact'],
    ];
    const run = saved(
      requests.map(([mode], index) => edge(String(index), { requestedMode: mode })),
      requests.map(([, projection], index) => resolution(String(index), { projection })),
      requests.map(([mode], index) => slice(String(index), { mode })),
    );
    expect(savedInputProvenance(run).every(({ state }) => state === 'recorded')).toBe(true);
    expect(declarationMarkup(run).match(/Requested output unavailable; summary fallback/g)).toHaveLength(3);
  });

  it('does not expose an entity revision or a trace under a projection that cannot produce it', () => {
    const run = saved(
      [edge('entity'), edge('trace'), edge('valid-full', { requestedMode: 'full' })],
      [
        resolution('entity', { entityRevisionId: 'unsupported-entity', entityRevisionVersion: 3 }),
        resolution('trace', { traceRunId: 'unsupported-trace' }),
        resolution('valid-full', { projection: 'full', traceRunId: 'supported-full-trace' }),
      ],
      [slice('entity'), slice('trace'), slice('valid-full', { mode: 'full' })],
    );
    expect(savedInputProvenance(run).map(({ state }) => state)).toEqual(['unverifiable', 'unverifiable', 'recorded']);
    const html = declarationMarkup(run);
    expect(html).toContain('supported-full-trace');
    expect(html).not.toMatch(/unsupported-entity|unsupported-trace/);
  });

  it('does not substitute a compiled packet from another target or infer a legacy resolution', () => {
    const run = saved([edge('one')], [resolution('one')], [slice('one')]);
    expect(savedInputProvenance({ ...run, compiledContext: { ...run.compiledContext, nodeId: 'other' } }))
      .toMatchObject([{ edgeId: 'one', state: 'unverifiable' }]);
    const old = { ...run, inputManifest: undefined };
    expect(savedInputProvenance(old)).toEqual([]);
    expect(declarationMarkup(old)).toContain('This older run saved a compiled packet without separate resolution or delivery evidence.');
  });
});
