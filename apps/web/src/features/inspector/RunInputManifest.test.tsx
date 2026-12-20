import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Run } from '@orkeva/shared';
import { recordedAttempts, RunInputManifest, selectRecordedAttempt } from './RunInputManifest';

function run(id: string, nodeId: string, startedAt: number): Run {
  return {
    id, nodeId, startedAt, status: 'completed', steps: [], output: '',
    compiledContext: { nodeId, compiledAt: startedAt, slices: [], totalTokens: 0, budgetTokens: 128, rootGoal: '' },
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  };
}

describe('execution evidence selection', () => {
  it.each([false, true])('shows the interruption reason only on a matching archived selection (zh=%s)', isZh => {
    const old: Run = { ...run('old', 'target', 1), status: 'stale', endedAt: 2, interruptionReason: 'approved-plan-changed' };
    const latest = run('new', 'target', 3);
    const render = (attempts: Run[], selectedRunId: string, owner = 'target') => renderToStaticMarkup(
      createElement(RunInputManifest, { attempts, selectedRunId, latestRunId: latest.id, historyNodeId: owner,
        onSelectRun: () => {}, isZh }),
    );
    const notice = isZh ? '已批准的计划发生了变化' : 'The approved plan changed';
    expect(render([old, latest], old.id)).toContain(notice);
    expect(render([old, latest], latest.id)).not.toContain(notice);
    expect(render([latest], old.id)).not.toContain(notice);
    expect(render([old, old], old.id)).not.toContain(notice);
    expect(render([old], old.id, 'other')).not.toContain(notice);
    for (const invalid of [{ interruptionReason: undefined }, { status: 'failed' as const }, { endedAt: 0 },
      { compiledContext: { ...old.compiledContext, nodeId: 'other' } }]) {
      expect(render([{ ...old, ...invalid }], old.id)).not.toContain(notice);
    }
  });

  it('filters out preview and other-node records', () => {
    const first = run('one', 'target', 1);
    const actual = recordedAttempts({
      one: first, two: run('two', 'other', 4), preview: run('run_preview_thing', 'target', 3),
    }, 'target');
    expect(actual).toEqual([first]);
  });

  it('never falls through from a pinned but missing run to live evidence', () => {
    const older = run('older', 'target', 1);
    const newer = run('newer', 'target', 2);
    expect(selectRecordedAttempt([newer, older], older.id, newer.id)).toBe(older);
    expect(selectRecordedAttempt([newer], older.id, newer.id)).toBeUndefined();
    expect(selectRecordedAttempt([newer, older], undefined, newer.id)).toBe(newer);
  });

  it('marks empty running totals as possibly incomplete and does not claim every attempt was observed', () => {
    const selected = {
      ...run('running', 'target', 1),
      status: 'running' as const,
      inputManifest: {
        version: 1 as const,
        declared: { nodeInstruction: true as const, inheritGoal: false, edges: [] },
        resolved: [], handoffs: [], sent: 'not-instrumented' as const, observations: [],
        unlistedObservationCount: 0,
      },
    };
    const html = renderToStaticMarkup(createElement(RunInputManifest, {
      attempts: [selected], selectedRunId: selected.id, onSelectRun: () => {}, isZh: false,
    }));
    expect(html).toContain('Selected run · Saved input evidence');
    expect(html).toContain('A count of zero does not mean no adapter or tool was called');
    expect(html).toContain('not every internal notice or tool attempt');
    expect(html).toContain('provider receipt of any content is unverified');
  });

  it('shows the saved producer and read ordinal only for the selected complete historical files projection', () => {
    const saved = (id: string, producerRunId?: string): Run => {
      const attempt = run(id, 'target', id === 'old' ? 1 : 2);
      const edge = { edgeId: 'file-list', sourceNodeId: 'producer' };
      attempt.compiledContext.slices = [{ ...edge, sourceTitle: 'Producer', mode: 'files',
        content: '// menu.txt [read]', tokens: 5, truncated: false }];
      attempt.inputManifest = {
        version: 1, handoffs: [], sent: 'not-instrumented', observations: [], unlistedObservationCount: 0,
        declared: { nodeInstruction: true, inheritGoal: false,
          edges: [{ ...edge, requestedMode: 'files', kind: 'context', enabled: true, consideredByCompiler: true }] },
        resolved: [{ edgeId: 'file-list', projection: 'files', compiler: 'included',
          ...(producerRunId && { autoFileReads: { producerRunId, entries: [{ file: 1, stepIndex: 5, item: 2 }] } }) }],
      };
      return attempt;
    };
    const old = saved('old', 'p1');
    const latest = saved('latest', 'p2');
    const render = (selectedRunId: string, attempts = [latest, old], isZh = false) =>
      renderToStaticMarkup(createElement(RunInputManifest, {
        attempts, selectedRunId, latestRunId: latest.id, onSelectRun: () => {}, isZh,
      }));
    const en = render('old');
    expect(en).toContain('Producer run: p1');
    expect(en).not.toContain('Producer run: p2');
    expect(en).toContain('File-list item 1 · Producer step 6 · Read item 2');
    expect(en).toContain('does not attest other reads, a resource version, or delivery');
    expect(render('old', [latest, old], true)).toContain('文件条目 1 · 来源步骤 6 · 读取分项 2');
    expect(render('old', [latest])).not.toContain('Producer run: p2');
    expect(render('legacy', [latest, saved('legacy')])).toContain('No verifiable built-in read reference was saved');
    expect(render('invalid', [saved('invalid', 'invalid')])).not.toContain('Saved references for the automatic file list');
  });

  it('shows only the first local Chat request of the selected turn and exactly the complete saved edge', () => {
    function attempt(id: string, first?: 'retained' | 'replaced') {
      const result = run(id, 'target', 1);
      const edges = [
        { edgeId: 'complete-ref', sourceNodeId: 'a', compiler: 'included' as const },
        { edgeId: 'clipped-ref', sourceNodeId: 'b', compiler: 'budget-truncated' as const },
        { edgeId: 'omitted-ref', sourceNodeId: 'c', compiler: 'budget-omitted' as const },
      ];
      result.compiledContext.slices = edges.slice(0, 2).map((e, i) => ({
        edgeId: e.edgeId, sourceNodeId: e.sourceNodeId, sourceTitle: 'Same title', mode: 'files',
        content: 'same path', tokens: 2, truncated: i === 1,
      }));
      result.inputManifest = {
        version: 1, sent: 'not-instrumented', observations: [], unlistedObservationCount: 0,
        declared: { nodeInstruction: true, inheritGoal: false, edges: edges.map(e => ({
          edgeId: e.edgeId, sourceNodeId: e.sourceNodeId, requestedMode: 'files', kind: 'context',
          enabled: true, consideredByCompiler: true,
        })) },
        resolved: edges.map(e => ({ edgeId: e.edgeId, projection: 'files', compiler: e.compiler })),
        handoffs: [{ turn: 1, adapter: 'text', adapterReturned: false, roleInstruction: true,
          projectInstructions: false, taskGoal: false, edgeFormat: 'xml', ...(first && { firstChatRequest: first }) }],
      };
      return result;
    }
    const prior = attempt('prior', 'retained');
    const latest = attempt('latest', 'replaced');
    const legacy = attempt('legacy');
    const render = (selectedRunId: string, isZh = false, attempts = [latest, prior, legacy]) =>
      renderToStaticMarkup(createElement(RunInputManifest, {
        attempts, latestRunId: latest.id, selectedRunId, onSelectRun: () => {}, isZh,
      }));
    const en = render('prior');
    expect(en).toContain('First recorded Chat Completions request this turn (local fetch entry)');
    expect(en).toContain('Original compiled message retained.');
    expect(en).toContain('Edges with complete compiled slices: complete-ref');
    expect(en).not.toMatch(/complete-ref,|complete compiled slices: clipped|complete compiled slices: omitted/);
    expect(en).toContain('No recorded return');
    expect(en).toContain('does not attest to other retries, transmission, receipt, or use');
    expect(render('prior', true)).toContain('完整编译片段的入边: complete-ref');
    expect(render('latest')).toContain('The original compiled message was replaced.');
    expect(render('latest')).not.toContain('Edges with complete compiled slices');
    expect(render('legacy')).toContain('No verifiable local text request was recorded');
    expect(render('legacy')).not.toContain('Original compiled message retained');
    prior.inputManifest!.handoffs.push({ ...prior.inputManifest!.handoffs[0]! });
    expect(render('prior')).not.toContain('Original compiled message retained');
    prior.inputManifest!.handoffs.pop();
    prior.inputManifest!.handoffs[0]!.turn = -1;
    expect(render('prior')).not.toContain('First recorded Chat Completions request');
    prior.inputManifest!.handoffs[0]!.turn = 1;
    // The panel can receive previously saved JSON without a new-schema decode.
    for (const raw of ['future-value', true]) {
      Object.assign(prior.inputManifest!.handoffs[0]!, { firstChatRequest: raw });
      expect(render('prior')).not.toContain('First recorded Chat Completions request');
    }
    prior.inputManifest!.handoffs[0]!.firstChatRequest = 'retained';
    Object.assign(prior.inputManifest!, { version: 2 });
    expect(render('prior')).not.toContain('First recorded Chat Completions request');
    prior.inputManifest!.version = 1;
    expect(render('prior', false, [prior, { ...prior }])).not.toContain('First recorded Chat Completions request');
    prior.compiledContext.nodeId = 'another-node';
    expect(render('prior')).not.toContain('First recorded Chat Completions request');
  });

  it('labels Responses separately, without inferring a protocol from older or contradictory records', () => {
    const first = run('standard-responses', 'target', 1);
    first.compiledContext.slices = [
      { edgeId: 'full-edge', sourceNodeId: 'producer', sourceTitle: 'Saved source',
        mode: 'files', content: 'compiled file display', tokens: 5, truncated: false },
      { edgeId: 'partial-edge', sourceNodeId: 'other', sourceTitle: 'Other source',
        mode: 'files', content: 'clipped', tokens: 2, truncated: true },
    ];
    first.inputManifest = {
      version: 1, sent: 'not-instrumented', unlistedObservationCount: 0, observations: [],
      declared: { nodeInstruction: true, inheritGoal: false, edges: first.compiledContext.slices.map(s => ({
        edgeId: s.edgeId, sourceNodeId: s.sourceNodeId, requestedMode: 'files', kind: 'context',
        enabled: true, consideredByCompiler: true,
      })) },
      resolved: first.compiledContext.slices.map(s => ({
        edgeId: s.edgeId, projection: 'files', compiler: s.truncated ? 'budget-truncated' : 'included',
      })),
      handoffs: [{ turn: 1, adapter: 'text', adapterReturned: false, roleInstruction: true,
        projectInstructions: false, taskGoal: true, edgeFormat: 'xml', firstResponsesRequest: 'retained' }],
    };
    const testRender = (isZh = false) => renderToStaticMarkup(createElement(RunInputManifest, {
      attempts: [first], selectedRunId: first.id, isZh, onSelectRun: () => {},
    }));
    const title = 'First recorded Responses text request this turn (local fetch entry)';
    let html = testRender();
    expect(html).toContain(title);
    expect(html).toContain('Original compiled input item retained.');
    expect(html).toContain('Edges with complete compiled slices: full-edge');
    expect(html).not.toContain('full-edge, partial-edge');
    expect(html).not.toContain('First recorded Chat Completions');
    expect(html).toContain('does not attest continuation state, later retries, transmission, receipt, or use');
    expect(testRender(true)).toContain('本轮首个有记录的 Responses 文本请求（本地 fetch 入口）');

    const saved = first.inputManifest.handoffs[0]!;
    saved.firstResponsesRequest = 'replaced';
    html = testRender();
    expect(html).toContain('The original compiled input item was replaced.');
    expect(html).not.toContain('Edges with complete compiled slices');
    saved.firstResponsesRequest = 'unverifiable';
    expect(testRender()).toContain('Retention of the original compiled input item could not be verified');
    delete saved.firstResponsesRequest;
    expect(testRender()).toContain('No verifiable local text request was recorded');
    expect(testRender()).not.toContain(title);
    Object.assign(saved, { firstResponsesRequest: 'invalid' });
    expect(testRender()).not.toContain(title);

    saved.firstResponsesRequest = 'retained';
    saved.firstChatRequest = 'replaced';
    html = testRender();
    expect(html).not.toContain(title);
    expect(html).not.toContain('First recorded Chat Completions');
    expect(html).toContain('No verifiable local text request was recorded');
  });

  it('renders individual read outcomes separately from clipped working messages', () => {
    const selected: Run = {
      ...run('read', 'target', 1),
      inputManifest: {
        version: 1,
        declared: { nodeInstruction: true, inheritGoal: false, edges: [] },
        resolved: [], handoffs: [], sent: 'not-instrumented', unlistedObservationCount: 0,
        observations: [{
          stepId: 'step-read', stepIndex: 0, recordedAfterTurn: 1, result: 'ok', truncatedBeforeAppend: true,
          readFile: {
            outcome: 'returned-items', resourceVersion: 'not-recorded',
            items: [
              { item: 1, outcome: 'text', range: { startLine: 2, endLine: 5, partial: true } },
              { item: 2, outcome: 'binary-omitted' },
              { item: 3, outcome: 'error' },
            ],
          },
        }],
      },
    };
    const html = renderToStaticMarkup(createElement(RunInputManifest, {
      attempts: [selected], selectedRunId: selected.id, onSelectRun: () => {}, isZh: false,
    }));
    expect(html).toContain('Paths and resource versions not recorded here');
    expect(html).toContain('individual retention in the working message is unverified');
    expect(html).toContain('Text returned');
    expect(html).toContain('2–5');
    expect(html).toContain('Binary; no file body returned');
    expect(html).toContain('Read failed');
    expect(html).toContain('Tool returned a response');
    expect(html).not.toContain('Success result');

    const receipt = selected.inputManifest!.observations[0]!.readFile!;
    receipt.items = [{ item: 1, outcome: 'error' }, { item: 2, outcome: 'error' }];
    const failedBatchHtml = renderToStaticMarkup(createElement(RunInputManifest, {
      attempts: [selected], selectedRunId: selected.id, onSelectRun: () => {}, isZh: false,
    }));
    expect(failedBatchHtml).toContain('Tool returned a response');
    expect(failedBatchHtml.match(/Read failed/g)).toHaveLength(2);
    expect(failedBatchHtml).not.toContain('Success result');
  });
});

describe('selected Verify outcome', () => {
  const saved = (id: string, exitCode: number): Run => ({
    ...run(id, 'verify', 3), endedAt: 5, status: exitCode === 0 ? 'completed' : 'failed',
    artifact: { summary: 'PRIVATE SUMMARY', decisions: [], openQuestions: [], files: [], filesChanged: 0,
      insertions: 0, deletions: 0, testResult: { command: 'PRIVATE COMMAND', output: 'PRIVATE OUTPUT',
        exitCode, passed: 0, failed: 0 } },
  });
  const display = (attempts: Run[], selectedRunId?: string, verifyNodeId: string | undefined = 'verify') =>
    renderToStaticMarkup(createElement(RunInputManifest, { attempts, latestRunId: 'new',
      selectedRunId, verifyNodeId, onSelectRun: () => {}, isZh: false }));

  it('uses only the selected attempt, not the latest or inferred command results', () => {
    const older = saved('old', 12);
    const latest = saved('new', 0);
    expect(display([latest, older], 'old')).toContain('Archived status: Failed');
    expect(display([latest, older], 'old')).toContain('Exit code in the saved result: 12');
    expect(display([latest, older], 'old')).not.toContain('PRIVATE');
    expect(display([latest, older], 'new')).toContain('Archived status: Completed');
    expect(display([latest, older], 'new')).toContain('Exit code in the saved result: 0');
    expect(display([latest], 'old')).not.toContain('Archived status:');
    expect(display([latest], undefined)).not.toContain('Selected run outcome');
  });

  it('does not infer terminal metadata on incomplete, ambiguous or mismatched evidence', () => {
    const older = saved('old', 12);
    for (const attempts of [
      [older, { ...older }], [{ ...older, nodeId: 'other' }],
      [{ ...older, compiledContext: { ...older.compiledContext, nodeId: 'other' } }],
      [{ ...older, endedAt: undefined }], [{ ...older, endedAt: 1 }],
      [{ ...older, status: 'running' as const }],
    ]) {
      const markup = display(attempts, 'old');
      expect(markup).toContain('No verifiable final status');
      expect(markup).not.toContain('Exit code in the saved result:');
    }
    expect(display([{ ...older, artifact: undefined }], 'old')).toContain('No verifiable exit code');
    expect(display([{ ...older, artifact: undefined }], 'old')).toContain('Archived status: Failed');
  });
});
