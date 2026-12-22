import { NodeSchema, type Artifact, type ArtifactEntity, type ArtifactRevision, type GraphNode } from '@orkeva/shared';
import { getNodeDisplayRole } from '../node-display-role';

const AcknowledgedNodeSchema = NodeSchema.pick({ id: true, artifactEntity: true, artifact: true });
const emptyHistory: readonly ArtifactRevision[] = [];
const graphNodeIndexes = new WeakMap<readonly GraphNode[], ReadonlyMap<string, GraphNode>>();

/** Canvas renderers share one immutable node index; prop delivery can lag a store acknowledgement. */
export function artifactGraphNode(nodes: readonly GraphNode[] | undefined, id: string): GraphNode | undefined {
  if (!nodes) return;
  let index = graphNodeIndexes.get(nodes);
  if (!index) {
    index = new Map(nodes.map(node => [node.id, node]));
    graphNodeIndexes.set(nodes, index);
  }
  return index.get(id);
}

type AcceptedRevision = Readonly<{
  entity: ArtifactEntity;
  article: Artifact | undefined;
  revision: ArtifactRevision;
}>;

function history(entity: ArtifactEntity | undefined): readonly ArtifactRevision[] {
  return entity?.revisions ?? emptyHistory;
}

function revisionPrefix(prefix: readonly ArtifactRevision[], complete: readonly ArtifactRevision[]): boolean {
  return prefix.length <= complete.length && prefix.every((revision, index) => {
    const corresponding = complete[index]!;
    return revision.id === corresponding.id && revision.version === corresponding.version &&
      revision.createdAt === corresponding.createdAt;
  });
}

function uniqueVersions(revisions: readonly ArtifactRevision[]): boolean {
  return new Set(revisions.map(revision => revision.version)).size === revisions.length;
}

/** PATCH appends and returns a user revision, not merely a transport acknowledgement. */
export function readArtifactSaveAcknowledgement(
  response: unknown,
  nodeId: string,
  opening: ArtifactEntity | undefined,
  submittedText: string,
): AcceptedRevision | null {
  const parsed = AcknowledgedNodeSchema.safeParse(
    response && typeof response === 'object' && 'node' in response ? response.node : undefined,
  );
  if (!parsed.success || parsed.data.id !== nodeId) return null;
  const { artifactEntity: entity, artifact: article } = parsed.data;
  const revision = entity?.revisions.at(-1);
  const before = history(opening);
  if (!entity || entity.kind !== (opening?.kind ?? 'document') || !revision ||
      revision.editedBy !== 'user' || revision.version !== entity.activeVersion ||
      revision.content !== submittedText || entity.content !== submittedText ||
      before.length >= entity.revisions.length || !revisionPrefix(before, entity.revisions) ||
      !uniqueVersions(entity.revisions) ||
      entity.revisions.some(entry => entry !== revision && entry.version >= revision.version)) return null;
  return { entity, article, revision };
}

function replaceArtifactView(
  node: GraphNode, entity: ArtifactEntity, article: Artifact | undefined,
): GraphNode {
  return {
    ...node,
    artifactEntity: entity,
    artifact: article && node.artifact ? { ...node.artifact, summary: article.summary } : article ?? node.artifact,
  };
}

/** Never make a late HTTP result current over an equal or newer authoritative view. */
export function applyArtifactSaveAcknowledgement(current: GraphNode, accepted: AcceptedRevision): GraphNode | null {
  if (getNodeDisplayRole(current) !== 'artifact') return null;
  const entity = current.artifactEntity;
  const currentHistory = history(entity);
  const acceptedHistory = accepted.entity.revisions;
  if ((entity && entity.kind !== accepted.entity.kind) || !revisionPrefix(currentHistory, acceptedHistory)) return null;

  if (currentHistory.length < acceptedHistory.length) return replaceArtifactView(current, accepted.entity, accepted.article);

  // An identical websocket update is already enough. Equal history with another
  // active revision can be a later, valid navigation and must not be reset.
  return entity?.activeVersion === accepted.revision.version &&
    currentHistory.at(-1)?.content === accepted.revision.content ? current : null;
}

/** Older websocket node snapshots can carry useful fields but must not erase an appended revision. */
export function reconcileArtifactGraphNode(current: GraphNode, incoming: GraphNode): GraphNode {
  const currentEntity = current.artifactEntity;
  const incomingEntity = incoming.artifactEntity;
  if (!currentEntity || getNodeDisplayRole(incoming) !== 'artifact' ||
      (incomingEntity && incomingEntity.kind !== currentEntity.kind)) return incoming;
  const currentHistory = currentEntity.revisions;
  const incomingHistory = history(incomingEntity);
  if (incomingHistory.length < currentHistory.length && revisionPrefix(incomingHistory, currentHistory)) {
    return replaceArtifactView(incoming, currentEntity, current.artifact);
  }
  return incoming;
}
