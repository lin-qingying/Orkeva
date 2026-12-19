import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NodeInputManifest, Run } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { AttemptInputComparison } from './AttemptInputComparison';
import {
  attemptPairStillCurrent, compareAttemptInputs, isFinalRecordedAttempt, prepareAttemptPair, retireMissingAttemptPair,
  type AttemptPairChoice,
} from './attempt-input-comparison';

const edge = (edgeId: string): NodeInputManifest['declared']['edges'][number] => ({
  edgeId, sourceNodeId: 'source-' + edgeId, requestedMode: 'summary', kind: 'context',
  enabled: true, consideredByCompiler: true,
});
const handoff: NodeInputManifest['handoffs'][number] = {
  turn: 1, adapter: 'text', adapterReturned: true, roleInstruction: false, projectInstructions: false,
  taskGoal: true, edgeFormat: 'xml',
};
const manifest = (): NodeInputManifest => ({
  version: 1, declared: { nodeInstruction: true, inheritGoal: true, edges: [edge('document')] },
  resolved: [{ edgeId: 'document', projection: 'entity-summary', compiler: 'included',
    entityRevisionId: 'captured-v1', entityRevisionVersion: 1 }],
  handoffs: [handoff], observations: [], sent: 'not-instrumented', unlistedObservationCount: 0,
});
const run = (id: string, inputManifest?: NodeInputManifest, nodeId = 'node'): Run => ({
  id, nodeId, status: 'completed', startedAt: 3, endedAt: 4, steps: [], output: '<raw result not compared>',
  compiledContext: { nodeId, compiledAt: 3, slices: [], rootGoal: '<raw instructions not compared>', totalTokens: 0, budgetTokens: 1200 },
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, inputManifest,
});

describe('historical input metadata foil', () => {
  it('reports pinned-revision, request projection, budget, and adapter coverage differences without text', () => {
    const a = manifest();
    const b = manifest();
    b.declared.inheritGoal = false;
    b.declared.edges[0]!.requestedMode = 'full';
    b.resolved = [{
      edgeId: 'document', projection: 'entity-detail', compiler: 'budget-truncated',
      entityRevisionId: 'captured-v2', entityRevisionVersion: 2, entityUsesUnversionedValue: true,
    }];
    b.handoffs = [{
      ...handoff, adapter: 'image', edgeFormat: '1200-character-prefix',
      imageTextCoverage: [{ edgeId: 'document', coverage: 'prefix' }],
    }];
    const result = compareAttemptInputs(run('baseline', a), run('another', b));
    expect(result).toMatchObject({
      state: 'compared', unchangedEdges: 0, inheritGoal: { baseline: true, comparison: false },
      edges: [{
        id: 'document', baseline: { resolved: { entityRevisionId: 'captured-v1' } },
        comparison: { declared: { requestedMode: 'full' }, resolved: { entityRevisionId: 'captured-v2', compiler: 'budget-truncated' } },
      }],
      changedHandoffs: [{ turn: 1, baseline: { adapter: 'text' }, comparison: { adapter: 'image' } }],
    });
    expect(JSON.stringify(result)).not.toContain('raw');
  });

  it('does not infer identity from matching metadata or material sharing from an old ID', () => {
    const a = manifest();
    a.resolved = [];
    const b = structuredClone(a);
    expect(compareAttemptInputs(run('baseline', a), run('compared', b))).toEqual({
      state: 'compared', edges: [], unchangedEdges: 1, changedHandoffs: [],
    });
    b.declared.edges[0]!.sourceNodeId = 'different-source';
    expect(compareAttemptInputs(run('baseline', a), run('compared', b))).toMatchObject({
      state: 'compared', edges: [{ id: 'document', comparison: { declared: { sourceNodeId: 'different-source' } } }],
      unchangedEdges: 0,
    });
  });

  it('shows a missing old edge and newly declared but unresolved edge separately', () => {
    const b = manifest();
    b.declared.edges = [{ ...edge('different'), enabled: false, consideredByCompiler: false }];
    b.resolved = [];
    const result = compareAttemptInputs(run('before', manifest()), run('after', b));
    expect(result).toMatchObject({
      state: 'compared',
      edges: [
        { id: 'document', baseline: { resolved: { entityRevisionVersion: 1 } }, comparison: undefined },
        { id: 'different', baseline: undefined, comparison: { declared: { enabled: false }, resolved: undefined } },
      ],
    });
  });

  it('refuses to guess missing records, duplicates or an unexpected unresolved association', () => {
    const a = manifest();
    a.resolved.push(a.resolved[0]!);
    const b = manifest();
    b.resolved[0]!.edgeId = 'not-declared';
    const c = manifest();
    c.handoffs.push(handoff);
    expect(compareAttemptInputs(run('left', a), run('right', manifest()))).toEqual({ state: 'unavailable', reason: 'ambiguous-record' });
    expect(compareAttemptInputs(run('left', b), run('right', manifest()))).toEqual({ state: 'unavailable', reason: 'ambiguous-record' });
    expect(compareAttemptInputs(run('left', c), run('right', manifest()))).toEqual({ state: 'unavailable', reason: 'ambiguous-record' });
    expect(compareAttemptInputs(run('left'), run('right', manifest()))).toEqual({ state: 'unavailable', reason: 'not-recorded' });
  });

  it('does not compare running, unfinished stale, graph previews, same ID or another node', () => {
    const a = run('baseline', manifest());
    const b = run('candidate', manifest());
    expect(compareAttemptInputs(a, { ...b, status: 'running' })).toEqual({ state: 'unavailable', reason: 'unfinished' });
    expect(isFinalRecordedAttempt({ ...b, endedAt: undefined, status: 'stale' })).toBe(false);
    expect(isFinalRecordedAttempt({ ...b, id: 'run_preview_normal' })).toBe(false);
    expect(compareAttemptInputs(a, a)).toEqual({ state: 'unavailable', reason: 'same-run' });
    expect(compareAttemptInputs(a, run('foreign', manifest(), 'different-node'))).toEqual({ state: 'unavailable', reason: 'different-node' });
  });

  it('retires a confirmed pair across a committed deletion and a same-ID return', () => {
    const baseline = run('one', manifest());
    const peer = run('two', manifest());
    const pair = prepareAttemptPair(baseline, peer)!;
    const confirmed: AttemptPairChoice = { stage: 'confirmed', pair };
    expect(retireMissingAttemptPair(confirmed, baseline, peer)).toBe(confirmed);
    const retired = retireMissingAttemptPair(confirmed, baseline);
    expect(retired).toEqual({ stage: 'retired' });
    expect(retireMissingAttemptPair(retired, baseline, peer)).toBe(retired);
    expect(prepareAttemptPair(baseline, peer)).toEqual(pair); // available for a new deliberate confirmation
  });

  it('retires a chosen but not yet confirmed pair when either saved identity changes', () => {
    const baseline = run('one', manifest());
    const peer = run('two', manifest());
    const pair = prepareAttemptPair(baseline, peer)!;
    const replaced = run('two', manifest());
    replaced.inputManifest!.resolved[0]!.entityRevisionId = 'revision-2';
    expect(attemptPairStillCurrent(pair, baseline, replaced)).toBe(false);
    expect(retireMissingAttemptPair({ stage: 'chosen', pair }, baseline, replaced)).toEqual({ stage: 'retired' });
    expect(attemptPairStillCurrent(pair, { ...baseline, endedAt: 8 }, peer)).toBe(false);
    expect(attemptPairStillCurrent(pair, baseline, { ...peer, output: 'text is intentionally not checked' })).toBe(true);
  });

  it.each([false, true])('keeps comparison opt-in and isolated, lang zh=%s', (isZh) => {
    const first = run('baseline', manifest());
    const second = run('candidate', manifest());
    const markup = renderToStaticMarkup(createElement(AttemptInputComparison, {
      baseline: first, attempts: [first, second, { ...second, id: 'running', status: 'running' },
        run('foreign', manifest(), 'other')], isZh,
    }));
    expect(markup).toContain('data-canvas-read-only-preview');
    expect(markup).toContain('nokey');
    expect(markup).toContain('value="" selected=""');
    expect(markup).toContain('value="candidate"');
    expect(markup).not.toContain('value="running"');
    expect(markup).not.toContain('value="foreign"');
    expect(markup).not.toContain('value="baseline"');
    expect(markup).not.toContain('role="status"');
    expect(markup).toContain('aria-disabled="true" aria-expanded="false"');
    expect(markup).not.toContain('&lt;raw');
  });
});


describe('separate first local Chat assembly observations', () => {
  const local = (id: string, ...handoffs: readonly NodeInputManifest['handoffs'][number][]) => {
    const m = manifest();
    m.declared.edges[0]!.requestedMode = 'files';
    m.resolved = [{ edgeId: 'document', projection: 'files', compiler: 'included' }];
    m.handoffs = [...handoffs];
    const archived = run(id, m);
    archived.compiledContext.slices = [{
      edgeId: 'document', sourceNodeId: 'source-document', sourceTitle: 'Same title',
      mode: 'files', tokens: 3, truncated: false,
      get content(): string { throw new Error('The comparison must not open the text'); },
    }];
    return archived;
  };

  it('does not add separate assembly differences to legacy edge or handoff results', () => {
    const a = local('selected', { ...handoff, firstChatRequest: 'retained' });
    const b = local('peer', { ...handoff, firstChatRequest: 'replaced' });
    const legacyShape = { state: 'compared', edges: [], unchangedEdges: 1, changedHandoffs: [] };
    expect(compareAttemptInputs(a, b)).toEqual({ ...legacyShape,
      changedLocalChatAssemblies: [{ turn: 1, baseline: 'retained', comparison: 'replaced' }] });
    expect(compareAttemptInputs(a, local('similar', { ...handoff, firstChatRequest: 'retained' }))).toEqual(legacyShape);
    expect(compareAttemptInputs(local('old', handoff), local('older', handoff))).toEqual(legacyShape);
    expect(compareAttemptInputs(a, local('legacy', handoff))).toEqual({ ...legacyShape,
      changedLocalChatAssemblies: [{ turn: 1, baseline: 'retained', comparison: undefined }] });
    const image = local('image', { ...handoff, adapter: 'image', edgeFormat: '1200-character-prefix', firstChatRequest: 'replaced' });
    expect(compareAttemptInputs(a, image)).toMatchObject({
      changedHandoffs: [{ turn: 1, comparison: { adapter: 'image' } }],
      changedLocalChatAssemblies: [{ turn: 1, baseline: 'retained', comparison: undefined }],
    });
  });

  it('compares same-protocol Responses separately without changing the old counts', () => {
    const a = local('selected', { ...handoff, firstResponsesRequest: 'retained' });
    const b = local('peer', { ...handoff, firstResponsesRequest: 'replaced' });
    const unchangedInputs = { state: 'compared', edges: [], unchangedEdges: 1, changedHandoffs: [] };
    expect(compareAttemptInputs(a, b)).toEqual({ ...unchangedInputs,
      localResponsesComparisons: [{ turn: 1, kind: 'changed', baseline: 'retained', comparison: 'replaced' }],
    });
    const pair = prepareAttemptPair(a, b, [a, b])!;
    b.inputManifest!.handoffs[0]!.firstResponsesRequest = 'unverifiable';
    expect(compareAttemptInputs(a, b)).toEqual({ ...unchangedInputs,
      localResponsesComparisons: [{ turn: 1, kind: 'changed', baseline: 'retained', comparison: 'unverifiable' }],
    });
    expect(attemptPairStillCurrent(pair, a, b, [a, b])).toBe(false);
    b.inputManifest!.handoffs[0]!.firstResponsesRequest = 'retained';
    expect(compareAttemptInputs(a, b)).toEqual(unchangedInputs);
    expect(compareAttemptInputs(local('old-left', handoff), local('old-right', handoff))).toEqual(unchangedInputs);
  });

  it('distinguishes absent Responses evidence from known different protocols without comparing their states', () => {
    const a = local('selected', { ...handoff, firstResponsesRequest: 'retained' });
    const unchangedInputs = { state: 'compared', edges: [], unchangedEdges: 1, changedHandoffs: [] };
    const actualChat = local('chat', { ...handoff, firstChatRequest: 'replaced' });
    expect(compareAttemptInputs(a, actualChat)).toEqual({ ...unchangedInputs,
      incomparableLocalProtocols: { baseline: { protocol: 'responses', turns: [1] }, comparison: { protocol: 'chat', turns: [1] } },
    });
    expect(compareAttemptInputs(actualChat, a)).toEqual({ ...unchangedInputs,
      incomparableLocalProtocols: { baseline: { protocol: 'chat', turns: [1] }, comparison: { protocol: 'responses', turns: [1] } },
    });
    const b = local('unknown', handoff);
    const oneMissing = { ...unchangedInputs,
      localResponsesComparisons: [{ turn: 1, kind: 'missing', baseline: 'retained', comparison: undefined }],
    };
    expect(compareAttemptInputs(a, b)).toEqual(oneMissing);
    b.inputManifest!.handoffs[0] = { ...handoff, firstResponsesRequest: 'replaced', firstChatRequest: 'retained' };
    expect(compareAttemptInputs(a, b)).toEqual(oneMissing);
    b.inputManifest!.handoffs[0] = { ...handoff };
    Object.assign(b.inputManifest!.handoffs[0]!, { firstResponsesRequest: true });
    expect(compareAttemptInputs(a, b)).toEqual(oneMissing);
    expect(compareAttemptInputs(a, run('really-old'))).toEqual({ state: 'unavailable', reason: 'not-recorded' });
  });

  it('compares only matching saved Responses turns and sorts numeric ordinals', () => {
    const a = local('selected', { ...handoff, turn: 10, firstResponsesRequest: 'retained' },
      { ...handoff, turn: 2, firstResponsesRequest: 'unverifiable' });
    const b = local('peer', { ...handoff, turn: 10, firstResponsesRequest: 'replaced' },
      { ...handoff, turn: 3, firstResponsesRequest: 'retained' });
    const compiled = compareAttemptInputs(a, b);
    expect(compiled).not.toHaveProperty('changedLocalChatAssemblies');
    expect(compiled).toMatchObject({
      localResponsesComparisons: [
        { turn: 2, kind: 'missing', baseline: 'unverifiable', comparison: undefined },
        { turn: 3, kind: 'missing', baseline: undefined, comparison: 'retained' },
        { turn: 10, kind: 'changed', baseline: 'retained', comparison: 'replaced' },
      ],
    });
  });

  it('keeps cross-protocol turn ordinals separate and refuses mixed protocols on one archive', () => {
    const a = local('selected', { ...handoff, turn: 10, firstResponsesRequest: 'retained' },
      { ...handoff, turn: 4, firstResponsesRequest: 'unverifiable' });
    const b = local('peer', { ...handoff, turn: 2, firstChatRequest: 'retained' });
    const result = compareAttemptInputs(a, b);
    expect(result).toMatchObject({ incomparableLocalProtocols: {
      baseline: { protocol: 'responses', turns: [4, 10] },
      comparison: { protocol: 'chat', turns: [2] },
    } });
    expect(result).not.toHaveProperty('localResponsesComparisons');
    expect(result).not.toHaveProperty('changedLocalChatAssemblies');

    const pair = prepareAttemptPair(a, b, [a, b])!;
    const contradictory = local('peer', { ...handoff, turn: 2, firstChatRequest: 'retained' },
      { ...handoff, turn: 4, firstResponsesRequest: 'replaced' });
    const invalid = compareAttemptInputs(a, contradictory);
    expect(invalid).not.toHaveProperty('incomparableLocalProtocols');
    expect(invalid).not.toHaveProperty('changedLocalChatAssemblies');
    expect(invalid).toMatchObject({
      localResponsesComparisons: [
        { turn: 4, kind: 'missing', baseline: 'unverifiable', comparison: undefined },
        { turn: 10, kind: 'missing', baseline: 'retained', comparison: undefined },
      ],
    });
    expect(attemptPairStillCurrent(pair, a, contradictory, [a, contradictory])).toBe(false);
  });

  it.each(['chosen', 'confirmed'] as const)('retires a %s Responses comparison on changed/ambiguous same-ID evidence', (stage) => {
    const a = local('selected', { ...handoff, firstResponsesRequest: 'retained' });
    const b = local('peer', { ...handoff, firstResponsesRequest: 'replaced' });
    const pair = prepareAttemptPair(a, b, [a, b])!;
    const saved: AttemptPairChoice = { stage, pair };
    expect(attemptPairStillCurrent(pair, a, b, [b, local('not-selected'), a])).toBe(true);
    for (const altered of [
      local('peer', { ...handoff, firstChatRequest: 'replaced' }),
      local('peer', handoff),
      local('peer', { ...handoff, firstResponsesRequest: 'unverifiable' }),
      { ...b, compiledContext: { ...b.compiledContext, nodeId: 'other' } },
    ]) {
      expect(retireMissingAttemptPair(saved, a, altered, [a, altered])).toEqual({ stage: 'retired' });
    }
    const duplicate = [a, b, { ...b }];
    const retired = retireMissingAttemptPair(saved, a, b, duplicate);
    expect(retired).toEqual({ stage: 'retired' });
    expect(retireMissingAttemptPair(retired, a, b, [a, b])).toEqual({ stage: 'retired' });
    expect(prepareAttemptPair(a, b, [a, b])).toEqual(pair); // Requires a new deliberate choice.
  });

  it('matches exact saved turn numbers, sorts numerically, and keeps unknown distinct from an observed uncertainty', () => {
    const a = local('selected',
      { ...handoff, turn: 10, firstChatRequest: 'replaced' },
      { ...handoff, turn: 2, firstChatRequest: 'unverifiable' },
      { ...handoff, turn: 1.5, firstChatRequest: 'retained' });
    const b = local('peer',
      { ...handoff, turn: 3, firstChatRequest: 'retained' },
      { ...handoff, turn: 2 },
      { ...handoff, turn: 10, firstChatRequest: 'retained' });
    expect(compareAttemptInputs(a, b)).toMatchObject({
      changedLocalChatAssemblies: [
        { turn: 2, baseline: 'unverifiable', comparison: undefined },
        { turn: 3, baseline: undefined, comparison: 'retained' },
        { turn: 10, baseline: 'replaced', comparison: 'retained' },
      ],
    });
    Object.assign(b.inputManifest!.handoffs[1]!, { firstChatRequest: true });
    Object.assign(b.inputManifest!.handoffs[2]!, { firstChatRequest: 'future' });
    expect(compareAttemptInputs(a, b)).toMatchObject({
      changedLocalChatAssemblies: [
        { turn: 2, baseline: 'unverifiable', comparison: undefined },
        { turn: 3, baseline: undefined, comparison: 'retained' },
        { turn: 10, baseline: 'replaced', comparison: undefined },
      ],
    });
    b.inputManifest!.handoffs.push({ ...b.inputManifest!.handoffs[0]! });
    expect(compareAttemptInputs(a, b)).toEqual({ state: 'unavailable', reason: 'ambiguous-record' });
  });

  it('requires confirmation again after a saved observation changes, disappears or has ambiguous archive identity', () => {
    const a = local('selected', { ...handoff, firstChatRequest: 'retained' });
    const b = local('peer', { ...handoff, firstChatRequest: 'replaced' });
    const pair = prepareAttemptPair(a, b, [a, b])!;
    const choice: AttemptPairChoice = { stage: 'confirmed', pair };
    expect(attemptPairStillCurrent(pair, a, b, [b, a])).toBe(true);
    expect(attemptPairStillCurrent(pair, a, b, [a, b, local('new-run', { ...handoff, firstChatRequest: 'retained' })])).toBe(true);
    for (const altered of [
      local('peer', handoff),
      local('peer', { ...handoff, firstChatRequest: 'unverifiable' }),
      { ...b, compiledContext: { ...b.compiledContext, nodeId: 'not-the-saved-node' } },
      { ...b, inputManifest: { ...b.inputManifest!, version: 2 } } as unknown as Run,
    ]) {
      expect(retireMissingAttemptPair(choice, a, altered, [a, altered])).toEqual({ stage: 'retired' });
    }
    const unsafe = [a, b, { ...b }];
    const retired = retireMissingAttemptPair(choice, a, b, unsafe);
    expect(retired).toEqual({ stage: 'retired' });
    expect(prepareAttemptPair(a, b, unsafe)).toBeUndefined();
    expect(retireMissingAttemptPair(retired, a, b, [a, b])).toEqual({ stage: 'retired' });
    expect(prepareAttemptPair(a, b, [a, b])).toEqual(pair); // A new deliberate choice is still possible.
  });
});


function capturedDocumentRun(id: string, fixed: boolean) {
  const m = manifest();
  m.declared.edges[0]!.requestedMode = 'full';
  m.resolved[0] = { ...m.resolved[0]!, projection: 'entity-detail', entityUsesUnversionedValue: false,
    ...(fixed && { fixedDocumentPort: 'required-document' }) };
  const attempt = run(id, m);
  attempt.compiledContext.slices = [{
    edgeId: 'document', sourceNodeId: 'source-document', sourceTitle: 'Saved document',
    mode: 'full', tokens: 2, truncated: false,
    get content(): string { throw new Error('Comparison must not read compiled text'); },
  }];
  return attempt;
}

describe('fixed port metadata in the historical comparison', () => {
  it('compares the explicit saved port even when both runs resolved the same V1', () => {
    const unmarked = capturedDocumentRun('older', false);
    const fixed = capturedDocumentRun('locked', true);
    const result = compareAttemptInputs(unmarked, fixed);
    expect(result).toMatchObject({
      state: 'compared', unchangedEdges: 0, changedHandoffs: [],
      edges: [{ id: 'document',
        baseline: { resolved: { entityRevisionId: 'captured-v1' } },
        comparison: { resolved: { entityRevisionId: 'captured-v1', fixedDocumentPort: 'required-document' } },
      }],
    });
    expect(compareAttemptInputs(unmarked, capturedDocumentRun('other-old', false))).toEqual({
      state: 'compared', unchangedEdges: 1, edges: [], changedHandoffs: [],
    });
  });

  it('leaves historical no-marker comparison alone, but does not promote or keep a marked competing input', () => {
    const addOtherRoute = (attempt: Run) => attempt.inputManifest!.declared.edges.push({
      ...edge('alternate'), sourceNodeId: 'source-document', kind: 'produces',
    });
    const earlier = capturedDocumentRun('earlier', false);
    const latest = capturedDocumentRun('latest', false);
    addOtherRoute(earlier);
    addOtherRoute(latest);
    expect(compareAttemptInputs(earlier, latest)).toMatchObject({ state: 'compared', unchangedEdges: 2 });
    const pinned = capturedDocumentRun('pinned', true);
    const approved = prepareAttemptPair(earlier, pinned)!;
    const conflicting = capturedDocumentRun('pinned', true);
    conflicting.compiledContext.slices.push({
      edgeId: 'undeclared-same-source', sourceNodeId: 'source-document', sourceTitle: 'Other saved view',
      mode: 'summary', tokens: 1, truncated: false,
      get content(): string { throw new Error('Comparison must not read any slice contents'); },
    });
    expect(retireMissingAttemptPair({ stage: 'confirmed', pair: approved }, earlier, conflicting)).toEqual({ stage: 'retired' });
    expect(compareAttemptInputs(earlier, conflicting)).toEqual({ state: 'unavailable', reason: 'unverifiable-fixed-port' });
    addOtherRoute(pinned);
    expect(compareAttemptInputs(earlier, pinned)).toEqual({ state: 'unavailable', reason: 'unverifiable-fixed-port' });
  });

  it('retires an already-confirmed pair if only fixed-port evidence is added, removed or no longer corroborated', () => {
    const baseline = capturedDocumentRun('one', false);
    const peer = capturedDocumentRun('two', false);
    const pair = prepareAttemptPair(baseline, peer)!;
    const updated = capturedDocumentRun('two', true);
    expect(retireMissingAttemptPair({ stage: 'confirmed', pair }, baseline, updated)).toEqual({ stage: 'retired' });
    const withLock = prepareAttemptPair(baseline, updated)!;
    expect(attemptPairStillCurrent(withLock, baseline, peer)).toBe(false);
    const changedPacket = capturedDocumentRun('two', true);
    changedPacket.compiledContext.slices[0]!.sourceNodeId = 'different-source';
    expect(attemptPairStillCurrent(withLock, baseline, changedPacket)).toBe(false);
    expect(compareAttemptInputs(baseline, changedPacket))
      .toEqual({ state: 'unavailable', reason: 'unverifiable-fixed-port' });
  });
});

it('compares saved verification attempts and retires confirmation when the same peer changes publication', () => {
  const withProof = (id: string) => {
    const r = capturedDocumentRun(id, true);
    const proof = { batchId: 'batch-' + id, sourceRunId: 'verify-' + id, approvedRevision: 'same-plan', output:'verification' as const, port:'proof' as const };
    r.inputManifest!.declared.edges.push(edge('verify'));
    r.inputManifest!.resolved.push({ edgeId:'verify', projection:'verification-result-v1', compiler:'included', proof });
    r.compiledContext.slices.push({edgeId:'verify',sourceNodeId:'source-verify',sourceTitle:'Verify',mode:'summary',content:'same',tokens:1,truncated:false});
    return r;
  };
  const a=withProof('one'), b=withProof('two');
  expect(compareAttemptInputs(a,b)).toMatchObject({state:'compared',unchangedEdges:1,edges:[{id:'verify'}]});
  const confirmed=prepareAttemptPair(a,b)!;
  b.inputManifest!.resolved.at(-1)!.proof!.sourceRunId='different';
  expect(attemptPairStillCurrent(confirmed,a,b)).toBe(false);
});

it('compares the success-only release without requiring or inventing a data slice', () => {
  const make = (id: string) => {
    const run = capturedDocumentRun(id, true);
    run.inputManifest!.declared.edges.push({ ...edge('verify'), consideredByCompiler: false,
      orderRelease: { condition:'success', sourceNodeId:'source-verify', sourceRunId:'run-verify-' + id,
        batchId:'batch-' + id, approvedRevision:'approved-' + id } });
    return run;
  };
  const a = make('a'), b = make('b');
  expect(compareAttemptInputs(a,b)).toMatchObject({state:'compared',unchangedEdges:1,
    edges:[{id:'verify',baseline:{declared:{orderRelease:{sourceRunId:'run-verify-a'}}},
      comparison:{declared:{orderRelease:{sourceRunId:'run-verify-b'}}}}]});
  const pair = prepareAttemptPair(a,b)!;
  b.inputManifest!.declared.edges[1]!.orderRelease!.approvedRevision += '-changed';
  expect(attemptPairStillCurrent(pair,a,b)).toBe(false);
  b.inputManifest!.declared.edges[1]!.orderRelease!.sourceRunId = b.id;
  expect(compareAttemptInputs(a,b)).toMatchObject({state:'unavailable'});
});
