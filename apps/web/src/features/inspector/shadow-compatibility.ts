type Condition = 'success' | 'failure' | 'settled';

export type ShadowComparisonBasis = {
  schemaVersion: 2;
  kind: 'readonly-shadow';
  basis: { graphId: string; generation: number; canvasEdgeId: string };
  target: { nodeId: string };
  inputs: [
    { port: 'draft'; source: { kind: 'artifact-revision'; nodeId: string; revisionId: string; version: number }; state: 'fixed-reference' },
    { port: 'proof'; source: { kind: 'future-producer-slot'; nodeId: string; output: 'verification' }; state: 'awaiting-planned-output' },
  ];
  waitingCondition: { sourceNodeId: string; condition: Condition; transfersMaterial: false };
};

export const MAX_SHADOW_MESSAGE_CHARS = 4096;

export type ShadowCompatibility =
  | { state: 'accepted' }
  | { state: 'unsupported'; reason: 'length' | 'json' | 'version' | 'shape' }
  | { state: 'mismatch'; property: 'no-current-draft' | 'canvas-generation' | 'edge' | 'review-target' |
    'document-revision' | 'future-producer' | 'order-condition' };

type Obj = Record<string, unknown>;
function record(value: unknown): Obj | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined;
}
function fields(value: unknown, keys: readonly string[]): Obj | undefined {
  const obj = record(value);
  return obj && Object.keys(obj).length === keys.length && keys.every((key) => Object.hasOwn(obj, key)) ? obj : undefined;
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}
function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function isCondition(value: unknown): value is Condition {
  return value === 'success' || value === 'failure' || value === 'settled';
}

/**
 * Only compares a plain read-only recipe descriptor to one already generated
 * by this view. The supplied object is never returned, imported or executed.
 */
export function compareShadowRecipe(candidate: unknown, expected?: ShadowComparisonBasis): ShadowCompatibility {
  const header = record(candidate);
  if (!header || header.schemaVersion !== 2 || header.kind !== 'readonly-shadow') {
    return { state: 'unsupported', reason: 'version' };
  }
  const root = fields(header, ['schemaVersion', 'kind', 'basis', 'target', 'inputs', 'waitingCondition']);
  const basis = fields(header.basis, ['graphId', 'generation', 'canvasEdgeId']);
  const target = fields(header.target, ['nodeId']);
  const waiting = fields(header.waitingCondition, ['sourceNodeId', 'condition', 'transfersMaterial']);
  const inputs = Array.isArray(header.inputs) && header.inputs.length === 2 ? header.inputs : [];
  const draft = fields(inputs[0], ['port', 'source', 'state']);
  const proof = fields(inputs[1], ['port', 'source', 'state']);
  const fixed = fields(draft?.source, ['kind', 'nodeId', 'revisionId', 'version']);
  const future = fields(proof?.source, ['kind', 'nodeId', 'output']);
  if (!root || !basis || !target || !waiting || !identifier(basis.graphId) ||
    !identifier(basis.canvasEdgeId) || !positiveInteger(basis.generation) || !identifier(target.nodeId) ||
    !draft || draft.port !== 'draft' || draft.state !== 'fixed-reference' || !fixed ||
    fixed.kind !== 'artifact-revision' || !identifier(fixed.nodeId) || !identifier(fixed.revisionId) ||
    !positiveInteger(fixed.version) || !proof || proof.port !== 'proof' ||
    proof.state !== 'awaiting-planned-output' || !future || future.kind !== 'future-producer-slot' ||
    future.output !== 'verification' || !identifier(future.nodeId) || !identifier(waiting.sourceNodeId) ||
    !isCondition(waiting.condition) || waiting.transfersMaterial !== false) {
    return { state: 'unsupported', reason: 'shape' };
  }

  if (!expected) return { state: 'mismatch', property: 'no-current-draft' };
  if (basis.graphId !== expected.basis.graphId || basis.generation !== expected.basis.generation) {
    return { state: 'mismatch', property: 'canvas-generation' };
  }
  if (basis.canvasEdgeId !== expected.basis.canvasEdgeId) return { state: 'mismatch', property: 'edge' };
  if (target.nodeId !== expected.target.nodeId) return { state: 'mismatch', property: 'review-target' };
  const source = expected.inputs[0].source;
  if (fixed.nodeId !== source.nodeId || fixed.revisionId !== source.revisionId || fixed.version !== source.version) {
    return { state: 'mismatch', property: 'document-revision' };
  }
  if (future.nodeId !== expected.inputs[1].source.nodeId) return { state: 'mismatch', property: 'future-producer' };
  if (waiting.sourceNodeId !== expected.waitingCondition.sourceNodeId ||
    waiting.condition !== expected.waitingCondition.condition) {
    return { state: 'mismatch', property: 'order-condition' };
  }
  return { state: 'accepted' };
}

export function compareShadowJson(text: string, expected?: ShadowComparisonBasis): ShadowCompatibility {
  if (text.length > MAX_SHADOW_MESSAGE_CHARS) return { state: 'unsupported', reason: 'length' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: 'unsupported', reason: 'json' };
  }
  return compareShadowRecipe(value, expected);
}
