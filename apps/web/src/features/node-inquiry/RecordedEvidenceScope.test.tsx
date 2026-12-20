import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Run } from '@orkeva/shared';
import { RunInputManifest } from '../inspector/RunInputManifest';
import { RecordedEvidenceList, RecordedEvidenceScope, recordedEvidenceNotices, recordedEvidenceRows, recordedEvidenceView } from './RecordedEvidenceScope';

const slice = {
  edgeId: 'e-doc', sourceNodeId: 'doc', sourceTitle: '保存时的菜单', mode: 'summary' as const,
  content: '苹果🍎', tokens: 3, truncated: true,
};
const run: Run = {
  id: 'run_real', nodeId: 'review', status: 'completed', startedAt: 100, endedAt: 105,
  compiledContext: { nodeId: 'review', rootGoal: 'secret goal not used by this panel',
    slices: [slice], totalTokens: 3, budgetTokens: 20, compiledAt: 101 },
  steps: [], output: 'private attempt output not used by this panel',
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  inputManifest: {
    version: 1,
    declared: { nodeInstruction: true, inheritGoal: true, edges: [{
      edgeId: 'e-doc', sourceNodeId: 'doc', requestedMode: 'summary', kind: 'context',
      enabled: true, consideredByCompiler: true,
    }] },
    resolved: [{
      edgeId: 'e-doc', projection: 'entity-summary', compiler: 'budget-truncated',
      entityRevisionId: 'rev-doc-3', entityRevisionVersion: 3, entityUsesUnversionedValue: true,
    }],
    sent: 'not-instrumented', handoffs: [], observations: [], unlistedObservationCount: 0,
  },
};

describe('recorded evidence scope', () => {
  it('represents only the provided snapshot, clipped and mixed source honestly, not raw text', () => {
    expect(recordedEvidenceRows(run)).toEqual([{
      edgeId: 'e-doc', sourceNodeId: 'doc', sourceTitle: '保存时的菜单', projection: 'entity-summary', characters: 3, clipped: true,
      selectedVersion: 3, mixesUnversionedValues: true,
    }]);
    for (const [isZh, label] of [[true, '查看执行 run_real 的证据范围（只读）'], [false, 'View evidence scope for run run_real (read-only)']] as const) {
      const markup = renderToStaticMarkup(<RecordedEvidenceScope run={run} isZh={isZh} />);
      expect(markup).toContain(label);
      expect(markup).toContain('data-recorded-attempt="run_real"');
      expect(markup).toContain('data-canvas-read-only-preview');
      expect(markup).not.toContain('保存时的菜单');
      expect(markup).toContain('aria-expanded="false"');
      expect(markup).not.toMatch(/苹果|secret goal|private attempt output|<textarea|<section/);
    }
  });

  it.each([true, false])('identifies the exact archived source even when titles coincide or change (%s)', (isZh) => {
    const archived = (sourceNodeId: string, sourceTitle: string): Run => ({
      ...run,
      compiledContext: { ...run.compiledContext, slices: [{ ...slice, sourceNodeId, sourceTitle }] },
      inputManifest: { ...run.inputManifest!, declared: { ...run.inputManifest!.declared,
        edges: [{ ...run.inputManifest!.declared.edges[0]!, sourceNodeId }] } },
    });
    const display = (record: Run) => renderToStaticMarkup(
      <RecordedEvidenceList rows={recordedEvidenceRows(record)} isZh={isZh} />,
    );
    const oldA = archived('node-A', 'Menu');
    const oldC = archived('node-C', 'Menu');
    const newA = archived('node-A', 'Renamed menu');
    // Two different saved inputs can even have the same title in one attempt.
    const one = oldA.inputManifest!;
    const secondEdge = 'e-other-doc';
    const both: Run = { ...oldA,
      compiledContext: { ...oldA.compiledContext, slices: [
        ...oldA.compiledContext.slices, { ...oldC.compiledContext.slices[0]!, edgeId: secondEdge },
      ] },
      inputManifest: { ...one, declared: { ...one.declared, edges: [
        ...one.declared.edges, { ...oldC.inputManifest!.declared.edges[0]!, edgeId: secondEdge },
      ] }, resolved: [...one.resolved, { ...one.resolved[0]!, edgeId: secondEdge }] },
    };
    const items = display(both).match(/<li\b[^>]*>[\s\S]*?<\/li>/g);
    expect(items).toHaveLength(2);
    expect(items![0]).toMatch(/Menu[\s\S]+>node-A<\/code>/);
    expect(items![1]).toMatch(/Menu[\s\S]+>node-C<\/code>/);
    for (const [record, expectedId, title] of [[oldA, 'node-A', 'Menu'], [oldC, 'node-C', 'Menu'],
      [newA, 'node-A', 'Renamed menu']] as const) {
      const html = display(record);
      expect(html).toContain(isZh ? '来源节点 ID：' : 'Source node ID: ');
      expect(html).toContain(`>${expectedId}</code>`);
      expect(html).toContain(title);
      expect(html).not.toContain('苹果');
    }
    expect(display(oldA)).not.toMatch(/node-C|Renamed menu/);
    expect(display(oldC)).not.toContain('node-A');
    // A legacy row with no title can still identify the corroborated node once, by ID.
    expect(display(archived('node-A', '')).match(/node-A/g)).toHaveLength(1);
    // Matching blank IDs do not corroborate an identity, even when the title matches.
    for (const absent of ['', '   ']) {
      const record = archived(absent, 'Menu');
      expect(recordedEvidenceView(record)).toEqual({ rows: [], conflicting: 0, missingProvenance: 1 });
      expect(display(record)).toBe('');
    }
  });

  it('describes the projection that was captured, not an unavailable requested diff', () => {
    const m = run.inputManifest!;
    const fallback: Run = { ...run,
      compiledContext: { ...run.compiledContext, slices: [{ ...slice, mode: 'diff' }] },
      inputManifest: { ...m,
        declared: { ...m.declared, edges: [{ ...m.declared.edges[0]!, requestedMode: 'diff' }] },
        resolved: [{ edgeId: 'e-doc', projection: 'summary-fallback', compiler: 'budget-truncated' }],
      },
    };
    expect(recordedEvidenceRows(fallback)).toMatchObject([{ projection: 'summary-fallback' }]);
  });

  it('attaches to the selected archived run, and does not fall through to the latest or unavailable selection', () => {
    const newRun = { ...run, id: 'run_new', startedAt: 200, endedAt: 210 };
    const props = { attempts: [newRun, run], latestRunId: newRun.id, onSelectRun: () => {}, isZh: true,
      evidencePanelScope: 'synthetic task/graph generation/node' };
    const selected = renderToStaticMarkup(<RunInputManifest {...props} selectedRunId={run.id} />);
    const missing = renderToStaticMarkup(<RunInputManifest {...props} selectedRunId="run_missing" />);
    expect(selected).toContain('data-recorded-attempt="run_real"');
    expect(selected).not.toContain('data-recorded-attempt="run_new"');
    expect(selected).toContain('查看执行 run_real 的证据范围（只读）');
    expect(selected).toContain('aria-expanded="false"');
    expect(selected).not.toContain('aria-label="此执行的证据范围"');
    expect(missing).not.toContain('data-recorded-attempt=');
  });

  it('offers no preview without a real recorded attempt', () => {
    for (const other of [
      { ...run, id: 'run_preview_change' }, { ...run, nodeId: 'different' }, { ...run, inputManifest: undefined },
      { ...run, endedAt: undefined }, { ...run, status: 'running' as const },
    ]) {
      expect(recordedEvidenceView(other)).toEqual({ rows: [], conflicting: 0, missingProvenance: 0 });
      expect(renderToStaticMarkup(<RecordedEvidenceScope run={other} isZh />)).toBe('');
    }
  });

  it('does not use a saved title, version or even content length for conflicting source metadata', () => {
    const m = run.inputManifest!;
    const unreadable = {
      ...slice,
      get content(): string { throw new Error('Unverifiable slice content should not be read'); },
    };
    for (const other of [
      { ...run, compiledContext: { ...run.compiledContext, slices: [unreadable, unreadable] } },
      { ...run, compiledContext: { ...run.compiledContext, slices: [{ ...slice, sourceNodeId: 'other' }] } },
      { ...run, compiledContext: { ...run.compiledContext, slices: [unreadable] },
        inputManifest: { ...m, resolved: [{ edgeId: 'e-doc', projection: 'files' as const, compiler: 'budget-truncated' as const }] } },
      { ...run, compiledContext: { ...run.compiledContext, slices: [unreadable] },
        inputManifest: { ...m, resolved: [{ edgeId: 'e-doc', projection: 'summary-fallback' as const, compiler: 'budget-truncated' as const }] } },
      { ...run, inputManifest: { ...m, resolved: [{ ...m.resolved[0]!, traceRunId: 'unrelated-trace' }] } },
      { ...run, inputManifest: { ...m, resolved: [{ ...m.resolved[0]!, compiler: 'budget-omitted' as const }] } },
      { ...run, inputManifest: { ...m, declared: { ...m.declared, edges: [{ ...m.declared.edges[0]!, enabled: false }] } } },
    ]) {
      expect(recordedEvidenceView(other)).toEqual({ rows: [], conflicting: 1, missingProvenance: 0 });
      for (const isZh of [true, false]) {
        const collapsed = renderToStaticMarkup(<RecordedEvidenceScope run={other} isZh={isZh} />);
        expect(collapsed).toContain('aria-expanded="false"');
        expect(collapsed).not.toMatch(/保存时的菜单|rev-doc-3|苹果/);
      }
    }
  });

  it.each([
    [true, '来源或投影与声明不一致', '缺少可核对的来源信息', '没有可核对的材料'],
    [false, 'conflicting or ambiguous source or projection', 'lack enough source information', 'no currently verifiable evidence'],
  ] as const)('labels conflicts, missing fields and the empty scope separately in the chosen language', (isZh, conflict, missing, empty) => {
    const inconsistent = recordedEvidenceNotices({ rows: [], conflicting: 1, missingProvenance: 0 }, isZh);
    expect(inconsistent.map(({ kind }) => kind)).toEqual(['conflicting', 'empty']);
    expect(inconsistent[0]!.text).toContain(conflict);
    expect(inconsistent[1]!.text).toContain(empty);
    const underdocumented = recordedEvidenceNotices({ rows: [], conflicting: 0, missingProvenance: 2 }, isZh);
    expect(underdocumented.map(({ kind }) => kind)).toEqual(['missing', 'empty']);
    expect(underdocumented[0]!.text).toContain(missing);
    expect(underdocumented[0]!.text).not.toContain(conflict);
    expect(recordedEvidenceNotices(recordedEvidenceView(run), isZh)).toEqual([]);
  });

  it('does not claim a known incoming edge for an orphaned saved fragment', () => {
    const m = run.inputManifest!;
    const orphan = { ...run, inputManifest: { ...m, declared: { ...m.declared, edges: [] }, resolved: [] } };
    const view = recordedEvidenceView(orphan);
    expect(view).toEqual({ rows: [], conflicting: 0, missingProvenance: 1 });
    for (const isZh of [true, false]) {
      const notices = recordedEvidenceNotices(view, isZh);
      expect(notices.map(({ kind }) => kind)).toEqual(['missing', 'empty']);
      expect(notices[0]!.text).toContain(isZh ? '有些已存片段' : 'Some saved fragments');
      expect(notices[0]!.text).not.toMatch(/\d|incoming edges?|条入边|conflicting|不一致/);
    }
  });

  it('distinguishes missing provenance from conflicting metadata and ordinary absent material', () => {
    const m = run.inputManifest!;
    const missingResolution = { ...run, inputManifest: { ...m, resolved: [] } };
    const missingDeclaration = { ...run, inputManifest: { ...m, declared: { ...m.declared, edges: [] } } };
    for (const weak of [missingResolution, missingDeclaration]) {
      expect(recordedEvidenceView(weak)).toEqual({ rows: [], conflicting: 0, missingProvenance: 1 });
    }

    const omitted: Run = { ...run, compiledContext: { ...run.compiledContext, slices: [] },
      inputManifest: { ...m, resolved: [{ edgeId: 'e-doc', projection: 'summary', compiler: 'budget-omitted' }] } };
    const awaiting: Run = { ...run, compiledContext: { ...run.compiledContext, slices: [{ ...slice, truncated: false }] },
      inputManifest: { ...m, resolved: [{ edgeId: 'e-doc', projection: 'awaiting-artifact', compiler: 'included' }] } };
    for (const absent of [omitted, awaiting]) {
      expect(recordedEvidenceView(absent)).toEqual({ rows: [], conflicting: 0, missingProvenance: 0 });
      expect(renderToStaticMarkup(<RecordedEvidenceScope run={absent} isZh />)).toBe('');
    }
  });
});
