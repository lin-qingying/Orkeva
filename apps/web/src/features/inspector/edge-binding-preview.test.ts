import { describe, expect, it } from 'vitest';
import { candidatePortContract, previewBinding } from './edge-binding-preview';

describe('read-only proposed binding', () => {
  const explore = candidatePortContract({ type: 'explore' });
  const code = candidatePortContract({ type: 'code' });

  it('permits two distinct material port matches between the same pair', () => {
    expect(previewBinding(explore, code, { relation: 'data', outlet: 'summary', inlet: 'requirements' }))
      .toEqual({ state: 'matched', material: 'summary' });
    expect(previewBinding(explore, code, { relation: 'data', outlet: 'files', inlet: 'references' }))
      .toEqual({ state: 'matched', material: 'files' });
  });

  it('does not coerce mismatched material or confuse direction', () => {
    expect(previewBinding(explore, code, { relation: 'data', outlet: 'files', inlet: 'requirements' }))
      .toEqual({ state: 'type-mismatch' });
    expect(previewBinding(explore, code, { relation: 'data', outlet: 'references', inlet: 'files' }))
      .toEqual({ state: 'unknown-port' });
  });

  it('does not silently choose a port or infer a contract for a group', () => {
    expect(previewBinding(explore, code, { relation: 'data' })).toEqual({ state: 'choose-ports' });
    expect(previewBinding(candidatePortContract({ type: 'code', nodeKind: 'group' }), code, { relation: 'data' }))
      .toEqual({ state: 'missing-ports' });
  });

  it('requires an explicit order condition and never ties it to data type matching', () => {
    expect(previewBinding(explore, code, { relation: 'order' })).toEqual({ state: 'choose-condition' });
    expect(previewBinding(explore, code, { relation: 'order', condition: 'failure' }))
      .toEqual({ state: 'order-only', condition: 'failure' });
    expect(previewBinding(explore, code, { relation: 'lineage' })).toEqual({ state: 'lineage-only' });
  });
});
