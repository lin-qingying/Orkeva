import type { ArtifactEntity, ArtifactRevision } from '@orkeva/shared';

export type RevisionDirection = 'previous' | 'next';
type RevisionIdentity = Pick<ArtifactRevision, 'id' | 'version'>;

function uniqueVersion(entity: ArtifactEntity, version: number): ArtifactRevision | undefined {
  const matches = entity.revisions.filter(revision => revision.version === version);
  return matches.length === 1 ? matches[0] : undefined;
}

export function artifactRevisionNeighbors(entity: ArtifactEntity | undefined) {
  if (!entity || !uniqueVersion(entity, entity.activeVersion)) return {};
  let previous: number | undefined;
  let next: number | undefined;
  for (const { version } of entity.revisions) {
    if (version < entity.activeVersion && (previous === undefined || version > previous)) previous = version;
    if (version > entity.activeVersion && (next === undefined || version < next)) next = version;
  }
  return {
    previous: previous === undefined ? undefined : uniqueVersion(entity, previous),
    next: next === undefined ? undefined : uniqueVersion(entity, next),
  };
}

export type ArtifactRevisionMove = Readonly<{
  kind: ArtifactEntity['kind'];
  from: RevisionIdentity;
  target: RevisionIdentity;
}>;

export function captureArtifactRevisionMove(entity: ArtifactEntity | undefined, direction: RevisionDirection): ArtifactRevisionMove | null {
  if (!entity) return null;
  const from = uniqueVersion(entity, entity.activeVersion);
  const target = artifactRevisionNeighbors(entity)[direction];
  return from && target ? {
    kind: entity.kind, from: { id: from.id, version: from.version }, target: { id: target.id, version: target.version },
  } : null;
}

/** A later version or a different pair of revision identities is not this action's view. */
export function artifactRevisionMoveView(entity: ArtifactEntity | undefined, move: ArtifactRevisionMove): 'opening' | 'target' | undefined {
  if (!entity || entity.kind !== move.kind ||
      uniqueVersion(entity, move.from.version)?.id !== move.from.id ||
      uniqueVersion(entity, move.target.version)?.id !== move.target.id) return;
  if (entity.activeVersion === move.from.version) return 'opening';
  if (entity.activeVersion === move.target.version) return 'target';
}
