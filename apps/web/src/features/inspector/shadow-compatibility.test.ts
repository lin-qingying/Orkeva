import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compatibilityText, ShadowCompatibilityCheck } from './ShadowCompatibilityCheck';
import { compareShadowJson, compareShadowRecipe, MAX_SHADOW_MESSAGE_CHARS } from './shadow-compatibility';

const current = {
  schemaVersion: 2, kind: 'readonly-shadow',
  basis: { graphId: 'g', generation: 10, canvasEdgeId: 'source-to-review' },
  target: { nodeId: 'review' },
  inputs: [
    { port: 'draft', source: { kind: 'artifact-revision', nodeId: 'doc', revisionId: 'v1', version: 1 }, state: 'fixed-reference' },
    { port: 'proof', source: { kind: 'future-producer-slot', nodeId: 'verify', output: 'verification' }, state: 'awaiting-planned-output' },
  ] as const,
  waitingCondition: { sourceNodeId: 'verify', condition: 'success', transfersMaterial: false },
} as const;
type Basis = NonNullable<Parameters<typeof compareShadowRecipe>[1]>;
const expected: Basis = { ...current, inputs: [...current.inputs] };

describe('isolated compatibility checking for this shadow recipe only', () => {
  it('accepts the exact descriptor without returning input or implying execution', () => {
    expect(compareShadowJson(JSON.stringify(current), expected)).toEqual({ state: 'accepted' });
    expect(compareShadowRecipe(current, undefined)).toEqual({ state: 'mismatch', property: 'no-current-draft' });
  });

  it.each([
    [{ ...current, schemaVersion: 1 }, { state: 'unsupported', reason: 'version' }],
    [{ source: 'verify', target: 'review', payloadMode: 'summary' }, { state: 'unsupported', reason: 'version' }],
    [{ ...current, basis: { ...current.basis, generation: 11 } }, { state: 'mismatch', property: 'canvas-generation' }],
    [{ ...current, target: { nodeId: 'another' } }, { state: 'mismatch', property: 'review-target' }],
    [{ ...current, waitingCondition: { ...current.waitingCondition, transfersMaterial: true } }, { state: 'unsupported', reason: 'shape' }],
    [{ ...current, waitingCondition: { ...current.waitingCondition, condition: 'settled' } }, { state: 'mismatch', property: 'order-condition' }],
    [{ ...current, extra: 'not a supported field' }, { state: 'unsupported', reason: 'shape' }],
  ])('reports precise stage or mismatch without coercion', (given, result) => {
    expect(compareShadowRecipe(given, expected)).toEqual(result);
  });

  it('cannot replace the pinned and planned references with an active revision or previous attempt', () => {
    expect(compareShadowRecipe({
      ...current, inputs: [
        { ...current.inputs[0], source: { ...current.inputs[0].source, revisionId: 'v2', version: 2 } },
        current.inputs[1],
      ],
    }, expected)).toEqual({ state: 'mismatch', property: 'document-revision' });
    expect(compareShadowRecipe({
      ...current, inputs: [current.inputs[0], {
        ...current.inputs[1], source: { ...current.inputs[1].source, attemptId: 'previous-run' },
      }],
    }, expected)).toEqual({ state: 'unsupported', reason: 'shape' });
  });

  it('rejects invalid or oversized advanced text', () => {
    expect(compareShadowJson('{not JSON}', expected)).toEqual({ state: 'unsupported', reason: 'json' });
    expect(compareShadowJson(' '.repeat(MAX_SHADOW_MESSAGE_CHARS + 1), expected)).toEqual({ state: 'unsupported', reason: 'length' });
  });

  it('makes compatibility advisory and keeps the advanced text controls collapsed', () => {
    const markup = renderToStaticMarkup(createElement(ShadowCompatibilityCheck, { draft: expected, isZh: false }));
    expect(markup).toContain('Compare example');
    expect(markup).toContain('Recipe matches. This does not make it runnable.');
    expect(markup).toContain('<details><summary');
    expect(markup).not.toContain('<details open');
    expect(compatibilityText({state: 'mismatch', property: 'document-revision'}, true)).toBe('不匹配：明确选定的文档修订不同。');
  });
});
