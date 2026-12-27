import { ArtifactSchema, NodeSchema, type ArtifactEntity, type ArtifactRevision } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import {
  applyArtifactSaveAcknowledgement, artifactGraphNode, readArtifactSaveAcknowledgement, reconcileArtifactGraphNode,
} from './artifact-save-acknowledgement';

const revision = (version: number, text = `text ${version}`, editedBy: 'ai' | 'user' = 'user'): ArtifactRevision =>
  ({ id: `r${version}`, version, content: text, createdAt: version * 100, editedBy });
const original = [revision(1), revision(2)];
const newer = [...original, revision(3, 'accepted'), revision(4, 'even newer')];
const entity = (revisions = original, activeVersion = revisions.at(-1)?.version ?? 1): ArtifactEntity =>
  ({ kind: 'document', content: revisions.find(entry => entry.version === activeVersion)?.content, activeVersion, revisions });
const opening = entity();
const acceptedEntity = entity(newer.slice(0, 3));
const node = NodeSchema.parse({ id: 'note', type: 'artifact', title: 'Original', prompt: '', position: { x: 13, y: 0 },
  artifactEntity: opening, artifact: { summary: 'previous', decisions: ['keep'], insertions: 3 } });
const acceptedNode = { ...node, title: 'outdated title', position: { x: 999, y: 999 },
  artifactEntity: acceptedEntity, artifact: ArtifactSchema.parse({ summary: 'saved summary', decisions: ['outdated'] }) };
const read = (payload: unknown, base = opening, text = 'accepted') =>
  readArtifactSaveAcknowledgement(payload, node.id, base, text);
const accepted = read({ node: acceptedNode })!;

describe('artifact save authority', () => {
  it('accepts only a matching, unique appended user revision with the exact submitted content', () => {
    expect(accepted?.revision.version).toBe(3);
    expect(read({ node: { ...acceptedNode, id: 'somewhere-else' } })).toBeNull();
    expect(read(null)).toBeNull();
    expect(read({ node: {} })).toBeNull();
    expect(read({ node })).toBeNull();
    expect(read({ node: acceptedNode }, opening, 'not submitted')).toBeNull();
    for (const artifactEntity of [
      { ...acceptedEntity, content: 'wrong' },
      { ...acceptedEntity, activeVersion: 2 },
      entity([...original, revision(3, 'accepted', 'ai')]),
      entity([...original, revision(3, 'first'), revision(3, 'accepted')]),
      entity([{ ...original[0]!, id: 'not-the-opening' }, original[1]!, revision(3, 'accepted')]),
    ]) expect(read({ node: { ...acceptedNode, artifactEntity } })).toBeNull();
  });

  it('supports graph artifacts with no recorded revision and exact intentionally blank text', () => {
    const first = entity([revision(1, '')]);
    expect(readArtifactSaveAcknowledgement({ node: { ...node, artifactEntity: first } }, node.id, undefined, '')?.revision.version).toBe(1);
  });

  it('publishes only authoritative artifact view and summary on the existing node', () => {
    expect(applyArtifactSaveAcknowledgement(node, accepted)).toMatchObject({
      id: node.id, title: node.title, position: node.position, status: node.status,
      artifactEntity: acceptedEntity, artifact: { summary: 'saved summary', decisions: ['keep'], insertions: 3 },
    });
    expect(applyArtifactSaveAcknowledgement(acceptedNode, accepted)).toBe(acceptedNode);
  });

  it('does not regress a higher or branched ledger, nor reset an independently selected active revision', () => {
    expect(applyArtifactSaveAcknowledgement({ ...node, artifactEntity: entity(newer) }, accepted)).toBeNull();
    expect(applyArtifactSaveAcknowledgement({ ...node, artifactEntity: entity(newer.slice(0, 3), 1) }, accepted)).toBeNull();
    expect(applyArtifactSaveAcknowledgement({ ...node, artifactEntity: entity([{ ...original[0]!, id: 'branch' }]) }, accepted)).toBeNull();
    expect(applyArtifactSaveAcknowledgement({ ...node, type: 'decision' }, accepted)).toBeNull();
  });

  it('retains acknowledged revisions through delayed smaller websocket histories without hiding real same-ledger navigation', () => {
    const confirmed = applyArtifactSaveAcknowledgement(node, accepted)!;
    const incoming = { ...node, title: 'new title', position: { x: 100, y: 100 }, status: 'stale' as const };
    expect(reconcileArtifactGraphNode(confirmed, incoming)).toMatchObject({
      title: incoming.title, position: incoming.position, status: 'stale',
      artifactEntity: acceptedEntity, artifact: { summary: 'saved summary' },
    });
    const deliberatelySwitched = { ...incoming, artifactEntity: entity(acceptedEntity.revisions, 1) };
    expect(reconcileArtifactGraphNode(confirmed, deliberatelySwitched)).toBe(deliberatelySwitched);
    const evenNewer = { ...incoming, artifactEntity: entity(newer) };
    expect(reconcileArtifactGraphNode(confirmed, evenNewer)).toBe(evenNewer);
  });

  it('reads the committed store snapshot rather than a previously rendered flow node', () => {
    const updated = applyArtifactSaveAcknowledgement(node, accepted)!;
    expect(artifactGraphNode([node], node.id)).toBe(node);
    expect(artifactGraphNode([updated], node.id)).toBe(updated);
    expect(artifactGraphNode([updated], 'missing')).toBeUndefined();
  });
});
