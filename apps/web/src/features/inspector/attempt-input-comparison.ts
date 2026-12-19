import { savedFixedDocumentPortStatus, savedInputProvenance } from './saved-input-provenance';
import { savedLocalChatAssemblies, savedLocalResponsesAssemblies } from './saved-local-chat-assembly';
import type { LocalChatAssembly, LocalResponsesAssembly, NodeInputManifest, Run } from '@orkeva/shared';

type Edge = NodeInputManifest['declared']['edges'][number];
type Resolution = NodeInputManifest['resolved'][number];
type Handoff = NodeInputManifest['handoffs'][number];
type EdgeRecord = { declared: Edge; resolved?: Resolution };
type EdgeChange = { id: string; baseline?: EdgeRecord; comparison?: EdgeRecord };
type ChangedHandoff = { turn: number; baseline?: Handoff; comparison?: Handoff };
type ChangedLocalChatAssembly = { turn: number; baseline?: LocalChatAssembly; comparison?: LocalChatAssembly };
type LocalResponsesComparison = { turn: number } & (
  | { kind: 'changed'; baseline: LocalResponsesAssembly; comparison: LocalResponsesAssembly }
  | { kind: 'missing'; baseline?: LocalResponsesAssembly; comparison?: LocalResponsesAssembly }
);
type ProtocolScope = { protocol: 'chat' | 'responses'; turns: number[] };
type AssemblyEvidence =
  | { kind: 'chat'; turns: ReadonlyMap<number, LocalChatAssembly> }
  | { kind: 'responses'; turns: ReadonlyMap<number, LocalResponsesAssembly> }
  | { kind: 'conflicting' | 'none' };

function localAssemblyEvidence(run: Run): AssemblyEvidence {
  const chat = savedLocalChatAssemblies(run);
  const responses = savedLocalResponsesAssemblies(run);
  // Execution uses one resolved target for the whole attempt. A malformed
  // archive that marks both protocols cannot establish either label here.
  if (chat.size && responses.size) return { kind: 'conflicting' };
  if (chat.size) return { kind: 'chat', turns: chat };
  if (responses.size) return { kind: 'responses', turns: responses };
  return { kind: 'none' };
}
type Unavailable = 'different-node' | 'same-run' | 'unfinished' | 'not-recorded' | 'ambiguous-record' | 'unverifiable-fixed-port';
export type AttemptInputComparisonResult = { state: 'unavailable'; reason: Unavailable } | {
  state: 'compared';
  edges: EdgeChange[];
  unchangedEdges: number;
  changedHandoffs: ChangedHandoff[];
  changedLocalChatAssemblies?: ChangedLocalChatAssembly[];
  localResponsesComparisons?: LocalResponsesComparison[];
  incomparableLocalProtocols?: { baseline: ProtocolScope; comparison: ProtocolScope };
  inheritGoal?: { baseline: boolean; comparison: boolean };
};

export function isFinalRecordedAttempt(run: Run) {
  return !run.id.startsWith('run_preview_') && (run.status === 'completed' || run.status === 'failed' || run.status === 'stale')
    && typeof run.endedAt === 'number' && Number.isFinite(run.endedAt);
}

function unique<T, Id>(list: readonly T[], idOf: (entry: T) => Id): Map<Id, T> | undefined {
  const map = new Map<Id, T>();
  for (const entry of list) {
    const id = idOf(entry);
    if (map.has(id)) return undefined;
    map.set(id, entry);
  }
  return map;
}

function byEdge(manifest: NodeInputManifest) {
  const declared = unique(manifest.declared.edges, (entry) => entry.edgeId);
  const resolved = unique(manifest.resolved, (entry) => entry.edgeId);
  if (!declared || !resolved || [...resolved.keys()].some((id) => !declared.has(id))) return undefined;
  return new Map([...declared].map(([id, value]) => [id, { declared: value, resolved: resolved.get(id) }]));
}

function edgeFields({ declared: a, resolved: b }: EdgeRecord) {
  return [
    a.sourceNodeId, a.kind, a.enabled, a.consideredByCompiler, a.requestedMode,
    a.orderRelease?.condition, a.orderRelease?.sourceNodeId, a.orderRelease?.sourceRunId, a.orderRelease?.batchId, a.orderRelease?.approvedRevision,
    b?.projection, b?.compiler, b?.traceRunId, b?.entityRevisionId, b?.entityRevisionVersion,
    b?.proof?.sourceRunId, b?.proof?.batchId, b?.proof?.approvedRevision, b?.proof?.output, b?.proof?.port,
    b?.entityUsesUnversionedValue, b?.entityProjectionClipped, b?.fixedDocumentPort,
  ];
}

function handoffFields(entry: Handoff) {
  return [
    entry.adapter, entry.adapterReturned, entry.roleInstruction, entry.projectInstructions, entry.taskGoal, entry.edgeFormat,
    entry.imageTextCoverage?.map((value) => [value.edgeId, value.coverage]),
  ];
}

function sameHandoff(a: Handoff, b: Handoff) {
  return JSON.stringify(handoffFields(a)) === JSON.stringify(handoffFields(b));
}

export type PreparedAttemptPair = Readonly<{
  baselineId: string; baselineEvidence: string; peerId: string; peerEvidence: string;
}>;

function evidenceIdentity(run: Run, local: AssemblyEvidence): string {
  const m = run.inputManifest;
  // Local participation/identity proof, not content identity. No prompts, slice
  // contents, discussion, tool results or graph reads are used.
  return JSON.stringify([
    run.id, run.nodeId, run.startedAt, run.endedAt, run.status, run.compiledContext.compiledAt,
    m?.version, m?.declared.inheritGoal,
    m?.declared.edges.map((declared) => [declared.edgeId, ...edgeFields({ declared })]),
    m?.resolved.map((entry) => [
      entry.edgeId, entry.projection, entry.compiler, entry.traceRunId, entry.entityRevisionId,
      entry.proof?.sourceRunId, entry.proof?.batchId, entry.proof?.approvedRevision, entry.proof?.output, entry.proof?.port,
      entry.entityRevisionVersion, entry.entityUsesUnversionedValue, entry.entityProjectionClipped, entry.fixedDocumentPort,
    ]),
    m?.handoffs.map((h) => [h.turn, ...handoffFields(h)]),
    savedFixedDocumentPortStatus(run),
    ['turns' in local ? [...local.turns] : [], local.kind],
  ]);
}

export function prepareAttemptPair(baseline: Run, peer: Run, attempts?: readonly Run[]): PreparedAttemptPair | undefined {
  if (baseline.id === peer.id || baseline.nodeId !== peer.nodeId
    || !isFinalRecordedAttempt(baseline) || !isFinalRecordedAttempt(peer)) return undefined;
  const a = localAssemblyEvidence(baseline);
  const b = localAssemblyEvidence(peer);
  // This local evidence requires checking the whole archive for ambiguous IDs.
  if (attempts && (a.kind !== 'none' || b.kind !== 'none') && (attempts.filter(run => run.id === baseline.id).length !== 1 ||
    attempts.filter(run => run.id === peer.id).length !== 1)) return undefined;
  return {
    baselineId: baseline.id, baselineEvidence: evidenceIdentity(baseline, a),
    peerId: peer.id, peerEvidence: evidenceIdentity(peer, b),
  };
}

export type AttemptPairChoice = { stage: 'none' | 'retired' }
  | { stage: 'chosen' | 'confirmed'; pair: PreparedAttemptPair };

export function attemptPairStillCurrent(pair: PreparedAttemptPair, baseline: Run, peer?: Run, attempts?: readonly Run[]) {
  if (!peer || baseline.id !== pair.baselineId || peer.id !== pair.peerId) return false;
  const current = prepareAttemptPair(baseline, peer, attempts);
  return current?.baselineEvidence === pair.baselineEvidence && current.peerEvidence === pair.peerEvidence;
}

export function retireMissingAttemptPair(choice: AttemptPairChoice, baseline: Run, peer?: Run, attempts?: readonly Run[]): AttemptPairChoice {
  return 'pair' in choice && !attemptPairStillCurrent(choice.pair, baseline, peer, attempts) ? { stage: 'retired' } : choice;
}

/** Compare only captured metadata of two explicitly chosen attempts of one node. */
export function compareAttemptInputs(baseline: Run, comparison: Run): AttemptInputComparisonResult {
  if (baseline.nodeId !== comparison.nodeId) return { state: 'unavailable', reason: 'different-node' };
  if (baseline.id === comparison.id) return { state: 'unavailable', reason: 'same-run' };
  if (!isFinalRecordedAttempt(baseline) || !isFinalRecordedAttempt(comparison)) {
    return { state: 'unavailable', reason: 'unfinished' };
  }
  const a = baseline.inputManifest;
  const b = comparison.inputManifest;
  if (a?.version !== 1 || b?.version !== 1) return { state: 'unavailable', reason: 'not-recorded' };
  if (savedFixedDocumentPortStatus(baseline) === 'unverifiable' || savedFixedDocumentPortStatus(comparison) === 'unverifiable') {
    return { state: 'unavailable', reason: 'unverifiable-fixed-port' };
  }
  for (const run of [baseline, comparison]) {
    const orders = run.inputManifest!.declared.edges.filter(e => e.orderRelease !== undefined);
    if (orders.length && (orders.length !== 1 || !savedInputProvenance(run).some(row =>
      row.state === 'order-only' && row.declared === orders[0]))) return { state: 'unavailable', reason: 'ambiguous-record' };
    const marked = run.inputManifest!.resolved.filter((entry) => entry.proof || entry.projection === 'verification-result-v1');
    if (marked.length && (marked.length !== 1 || !savedInputProvenance(run).some((row) =>
      row.state === 'recorded' && row.resolved === marked[0]))) return { state: 'unavailable', reason: 'ambiguous-record' };
  }
  const left = byEdge(a);
  const right = byEdge(b);
  const leftHandoffs = unique(a.handoffs, (entry) => entry.turn);
  const rightHandoffs = unique(b.handoffs, (entry) => entry.turn);
  if (!left || !right || !leftHandoffs || !rightHandoffs) return { state: 'unavailable', reason: 'ambiguous-record' };
  const edges: EdgeChange[] = [];
  let unchangedEdges = 0;
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const first = left.get(id);
    const second = right.get(id);
    const secondFields = second ? edgeFields(second) : undefined;
    if (first && secondFields && edgeFields(first).every((value, i) => value === secondFields[i])) unchangedEdges += 1;
    else edges.push({ id, baseline: first, comparison: second });
  }
  const changedHandoffs: ChangedHandoff[] = [];
  for (const turn of [...new Set([...leftHandoffs.keys(), ...rightHandoffs.keys()])].sort((x, y) => x - y)) {
    const first = leftHandoffs.get(turn);
    const second = rightHandoffs.get(turn);
    if (!first || !second || !sameHandoff(first, second)) changedHandoffs.push({ turn, baseline: first, comparison: second });
  }
  // Keep protocol-specific evidence apart from the original input/adapter
  // comparison. A missing value describes only the archive, not a request.
  const localA = localAssemblyEvidence(baseline);
  const localB = localAssemblyEvidence(comparison);
  const changedLocalChatAssemblies: ChangedLocalChatAssembly[] = [];
  const localResponsesComparisons: LocalResponsesComparison[] = [];
  const crossProtocol = 'turns' in localA && 'turns' in localB && localA.kind !== localB.kind
    ? {
        baseline: { protocol: localA.kind, turns: [...localA.turns.keys()] },
        comparison: { protocol: localB.kind, turns: [...localB.turns.keys()] },
      }
    : undefined;
  if (!crossProtocol) {
    const aTurns = 'turns' in localA ? localA.turns : undefined;
    const bTurns = 'turns' in localB ? localB.turns : undefined;
    const turns = new Set([...(aTurns?.keys() ?? []), ...(bTurns?.keys() ?? [])]);
    for (const turn of [...turns].sort((a, b) => a - b)) {
      const first = aTurns?.get(turn);
      const second = bTurns?.get(turn);
      if (first === second) continue;
      if (localA.kind === 'responses' || localB.kind === 'responses') {
        if (first && second) localResponsesComparisons.push({ turn, kind: 'changed', baseline: first, comparison: second });
        else localResponsesComparisons.push({ turn, kind: 'missing', baseline: first, comparison: second });
      } else {
        changedLocalChatAssemblies.push({ turn, baseline: first, comparison: second });
      }
    }
  }
  return {
    state: 'compared', edges, unchangedEdges, changedHandoffs,
    ...(changedLocalChatAssemblies.length > 0 && { changedLocalChatAssemblies }),
    ...(localResponsesComparisons.length > 0 && { localResponsesComparisons }),
    ...(crossProtocol && { incomparableLocalProtocols: crossProtocol }),
    ...(a.declared.inheritGoal === b.declared.inheritGoal ? {}
      : { inheritGoal: { baseline: a.declared.inheritGoal, comparison: b.declared.inheritGoal } }),
  };
}
