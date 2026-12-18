import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Run } from '@orkeva/shared';
import { RecordedEvidenceScope } from './RecordedEvidenceScope';
import { ArchivedInputExcerpts } from './ArchivedInputExcerpts';
import {
  ARCHIVED_EXCERPT_LIMIT, archivedExcerptCandidates, captureArchivedExcerptReview, formatArchivedExcerpt, prepareArchivedExcerpt,
} from './archived-input-excerpts';

const main = 'recorded-edge';
const captured = '苹果🍎 Synthetic recorded input';

function archived(content = captured): Run {
  return {
    id: 'run_old_revision', nodeId: 'recorded-node', status: 'completed', startedAt: 100, endedAt: 105,
    output: 'UNSELECTED STEP OUTPUT', steps: [{ id: 'worker', kind: 'text', content: 'UNSELECTED WORKER', timestamp: 103 }],
    usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 },
    compiledContext: { nodeId: 'recorded-node', rootGoal: 'UNSELECTED GOAL', budgetTokens: 100, totalTokens: 8,
      compiledAt: 100, slices: [
        { edgeId: main, sourceNodeId: 'summary-node', sourceTitle: 'Archived summary', mode: 'summary', tokens: 4, content, truncated: false },
        { edgeId: 'other-edge', sourceNodeId: 'entity-node', sourceTitle: 'Entity material', mode: 'summary',
          tokens: 4, content: 'UNSELECTED ENTITY', truncated: false },
      ],
    },
    inputManifest: {
      version: 1, sent: 'not-instrumented', observations: [], unlistedObservationCount: 0, handoffs: [],
      declared: { nodeInstruction: true, inheritGoal: true, edges: [
        { edgeId: main, sourceNodeId: 'summary-node', requestedMode: 'summary', kind: 'context', enabled: true, consideredByCompiler: true },
        { edgeId: 'other-edge', sourceNodeId: 'entity-node', requestedMode: 'summary', kind: 'context', enabled: true, consideredByCompiler: true },
      ] },
      resolved: [
        { edgeId: main, projection: 'summary', compiler: 'included' },
        { edgeId: 'other-edge', projection: 'entity-summary', compiler: 'included', entityRevisionId: 'entity-revision' },
      ],
    },
  };
}

describe('user-prepared historical input excerpts', () => {
  it('quotes one archived edge with provenance, and never includes a different source, node output or task goal', () => {
    const run = archived();
    expect(archivedExcerptCandidates(run)).toEqual([
      { edgeId: main, sourceNodeId: 'summary-node', label: 'Archived summary' },
    ]);
    expect(prepareArchivedExcerpt(run, 'other-edge')).toBeNull();
    expect(prepareArchivedExcerpt(run, 'missing-edge')).toBeNull();
    const quote = prepareArchivedExcerpt(run, main);
    expect(quote?.text).toBe(captured);
    expect(quote?.characters).toBe(Array.from(captured).length);
    for (const isZh of [false, true]) {
      const copied = formatArchivedExcerpt(quote!, isZh);
      expect(copied).toContain(run.id);
      expect(copied).toContain(main);
      expect(copied).toContain('summary-node');
      expect(copied).toContain(captured);
      expect(copied).not.toContain('UNSELECTED');
    }
  });

  it('has no candidate from preview, live, stale, legacy, malformed time or wrong historical node', () => {
    const base = archived();
    for (const wrong of [
      { ...base, id: 'run_preview_temp' }, { ...base, status: 'running' as const },
      { ...base, status: 'stale' as const }, { ...base, inputManifest: undefined },
      { ...base, endedAt: 99 }, { ...base, endedAt: undefined },
      { ...base, compiledContext: { ...base.compiledContext, nodeId: 'other-node' } },
      { ...base, compiledContext: { ...base.compiledContext, compiledAt: 120 } },
      { ...base, compiledContext: { ...base.compiledContext, compiledAt: 99 } },
    ]) {
      expect(archivedExcerptCandidates(wrong)).toEqual([]);
      expect(prepareArchivedExcerpt(wrong, main)).toBeNull();
    }
    expect(archivedExcerptCandidates({ ...base, status: 'failed' })).toHaveLength(1);
  });

  it('rejects ambiguous or unproved edges, full/tool projections, fallback and cropped summaries', () => {
    const base = archived();
    const manifest = base.inputManifest!;
    const source = manifest.resolved[0]!;
    const edge = manifest.declared.edges[0]!;
    const slice = base.compiledContext.slices[0]!;
    for (const ineligible of [
      { ...base, inputManifest: { ...manifest, resolved: [source, source] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, projection: 'full' as const }] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, projection: 'summary-fallback' as const }] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, projection: 'tool-snapshot' as const }] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, entityUsesUnversionedValue: true }] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, traceRunId: 'old-trace' }] } },
      { ...base, inputManifest: { ...manifest, resolved: [{ ...source, compiler: 'budget-truncated' as const }] } },
      { ...base, inputManifest: { ...manifest, declared: { ...manifest.declared, edges: [edge, edge] } } },
      { ...base, inputManifest: { ...manifest, declared: { ...manifest.declared, edges: [{ ...edge, sourceNodeId: 'different' }] } } },
      { ...base, inputManifest: { ...manifest, declared: { ...manifest.declared, edges: [{ ...edge, enabled: false }] } } },
      { ...base, inputManifest: { ...manifest, declared: { ...manifest.declared, edges: [{ ...edge, kind: 'feedback' as const }] } } },
      { ...base, compiledContext: { ...base.compiledContext, slices: [slice, slice] } },
      { ...base, compiledContext: { ...base.compiledContext, slices: [{ ...slice, truncated: true }] } },
    ]) expect(prepareArchivedExcerpt(ineligible, main)).toBeNull();
  });

  it('rejects known links and paths even beyond the visible excerpt rather than silently cropping them away', () => {
    for (const material of [
      'https://example.invalid/synthetic', 'example.invalid', '/private/example', 'C:\\fixtures\\sample.txt',
      '../fixtures/example', 'reports/raw-run', 'sample.sqlite', '[details](#section)', '-----BEGIN SYNTHETIC KEY-----',
    ]) {
      expect(prepareArchivedExcerpt(archived('A'.repeat(ARCHIVED_EXCERPT_LIMIT + 1) + '\n' + material), main)).toBeNull();
    }
  });

  it('masks known secret-shaped lines first, clips on code-point boundaries, labels normalization/cut and does not edit the Run', () => {
    const run = archived('Known public wording\r\napi_key: SYNTHETICKEYONLY\r\n' + '🍎'.repeat(650));
    const before = JSON.stringify(run);
    const excerpt = prepareArchivedExcerpt(run, main)!;
    expect(excerpt).toMatchObject({ masked: true, clipped: true, normalized: true, characters: ARCHIVED_EXCERPT_LIMIT });
    expect(Array.from(excerpt.text)).toHaveLength(ARCHIVED_EXCERPT_LIMIT);
    expect(excerpt.text.endsWith('🍎')).toBe(true);
    expect(excerpt.text).not.toContain('SYNTHETICKEYONLY');
    expect(excerpt.text).toContain('█');
    expect(formatArchivedExcerpt(excerpt, false)).toMatch(/Some content masked.*Line endings normalized/);
    expect(formatArchivedExcerpt(excerpt, true)).toMatch(/后续未引用.*部分内容已掩码.*换行已统一/);
    const omittedMask = prepareArchivedExcerpt(archived('🍎'.repeat(600) + '\napi_key: SYNTHETIC'), main);
    expect(omittedMask).toMatchObject({ clipped: true, masked: false });
    expect(JSON.stringify(run)).toBe(before);
  });

  it('recognizes source drift even when masked or clipped changes would not change the displayed quote', () => {
    const before = 'A public title\napi_key: OLD-MOCK\n' + '苹果'.repeat(330);
    const baseline = archived(before);
    const review = captureArchivedExcerptReview(baseline, main)!;
    expect(review.matches(archived(before))).toBe(true);
    for (const changed of [before.replace('OLD-MOCK', 'NEW-MOCK'), before.slice(0, -1) + '梨']) {
      const replacement = archived(changed);
      expect(prepareArchivedExcerpt(replacement, main)).toEqual(review.excerpt);
      expect(review.matches(replacement)).toBe(false);
    }
  });

  it('rejects isolated surrogates rather than quoting different text through the clipboard', () => {
    expect(prepareArchivedExcerpt(archived('A \uD800 lone high surrogate'), main)).toBeNull();
    expect(prepareArchivedExcerpt(archived('A \uDC00 lone low surrogate'), main)).toBeNull();
    expect(prepareArchivedExcerpt(archived('A paired emoji 🍎'), main)?.text).toBe('A paired emoji 🍎');
  });

  it('keeps both disclosure bodies and any precise text closed by default in both languages', () => {
    for (const isZh of [true, false]) {
      const run = archived();
      const parent = renderToStaticMarkup(<RecordedEvidenceScope run={run} isZh={isZh} />);
      const local = renderToStaticMarkup(<ArchivedInputExcerpts run={run} isZh={isZh} />);
      expect(local).toContain(isZh ? '整理这次执行的历史摘录' : 'Prepare excerpts from this run');
      expect(parent).not.toContain(isZh ? '整理这次执行的历史摘录' : 'Prepare excerpts from this run');
      expect(local).not.toMatch(/Synthetic recorded input|UNSELECTED|<textarea|<select|<button/);
      expect(parent).not.toContain(captured);
    }
  });
});
