import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Run } from '@orkeva/shared';
import { RunInputManifest } from '../inspector/RunInputManifest';
import { RecordedEvidenceScope, recordedEvidenceRows } from './RecordedEvidenceScope';

const slice = {
  edgeId: 'e-doc', sourceNodeId: 'doc', sourceTitle: '保存时的菜单', mode: 'summary' as const,
  content: '苹果🍎', tokens: 3, truncated: false,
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
      edgeId: 'e-doc', label: '保存时的菜单', projection: 'entity-summary', characters: 3, clipped: true,
      selectedVersion: 3, mixesUnversionedValues: true,
    }]);
    for (const [isZh, label] of [[true, '查看执行 run_real 的证据范围（只读）'], [false, 'View evidence scope for run run_real (read-only)']] as const) {
      const markup = renderToStaticMarkup(<RecordedEvidenceScope run={run} isZh={isZh} />);
      expect(markup).toContain(label);
      expect(markup).toContain('data-recorded-attempt="run_real"');
      expect(markup).not.toContain('保存时的菜单');
      expect(markup).toContain('aria-expanded="false"');
      expect(markup).not.toMatch(/苹果|secret goal|private attempt output|<textarea|<section/);
    }
  });

  it('describes the projection that was captured, not an unavailable requested diff', () => {
    const m = run.inputManifest!;
    const fallback: Run = { ...run,
      compiledContext: { ...run.compiledContext, slices: [{ ...slice, mode: 'diff' }] },
      inputManifest: { ...m,
        declared: { ...m.declared, edges: [{ ...m.declared.edges[0]!, requestedMode: 'diff' }] },
        resolved: [{ ...m.resolved[0]!, projection: 'summary-fallback' }],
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

  it('offers no preview without a real recorded attempt and correctly matched compiler evidence', () => {
    const m = run.inputManifest!;
    for (const other of [
      { ...run, id: 'run_preview_change' }, { ...run, nodeId: 'different' }, { ...run, inputManifest: undefined },
      { ...run, endedAt: undefined }, { ...run, status: 'running' as const },
      { ...run, compiledContext: { ...run.compiledContext, slices: [slice, slice] } },
      { ...run, inputManifest: { ...m, resolved: [{ ...m.resolved[0]!, compiler: 'budget-omitted' as const }] } },
      { ...run, inputManifest: { ...m, resolved: [{ ...m.resolved[0]!, projection: 'awaiting-artifact' as const }] } },
      { ...run, inputManifest: { ...m, declared: { ...m.declared, edges: [{ ...m.declared.edges[0]!, enabled: false }] } } },
    ]) {
      expect(renderToStaticMarkup(<RecordedEvidenceScope run={other} isZh />)).toBe('');
    }
  });
});
