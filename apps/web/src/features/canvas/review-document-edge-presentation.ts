import { isContextEdge, type Graph, type GraphEdge, type GraphNode } from '@orkeva/shared';

export type ReviewDocumentEdgePresentation = {
  version: number;
  status: 'saved' | 'connection-unavailable' | 'revision-unavailable';
};

/** Project only the saved locator and obvious metadata conflicts on this live edge.
 * Runtime, not the view, verifies the document material and whether Review can start. */
export function reviewDocumentEdgePresentation(
  graph: Graph, edge: GraphEdge, target: GraphNode | undefined, activeTaskId: string | null,
): ReviewDocumentEdgePresentation | undefined {
  const fixed = target?.reviewDocumentInput;
  if (!fixed || !target || graph.taskId !== activeTaskId || target.id !== edge.target ||
    fixed.contract !== 'review-document-revision-v1' || fixed.port !== 'required-document' ||
    fixed.edgeId !== edge.id || fixed.sourceNodeId !== edge.source ||
    !edge.id.trim() || !edge.source.trim() || !edge.target.trim() ||
    !fixed.revisionId.trim() || !Number.isSafeInteger(fixed.revisionVersion) || fixed.revisionVersion < 1 ||
    !graph.nodes.includes(target) || !graph.edges.includes(edge)) return undefined;

  const version = fixed.revisionVersion;
  if (graph.nodes.some((other) => other !== target && other.id === target.id) ||
    target.type !== 'review' || (target.nodeKind != null && target.nodeKind !== 'process') ||
    target.toolConfig || target.decisionState || target.artifactEntity ||
    target.config.lifecycleMode === 'morph' || target.config.lifecycleMode === 'dissolve' ||
    edge.enabled === false || (edge.edgeKind ?? 'context') !== 'context' || edge.payloadMode !== 'full' ||
    graph.edges.some((other) => other !== edge && (
      other.id === edge.id || (other.source === edge.source && other.target === edge.target && isContextEdge(other))
    ))) {
    return { version, status: 'connection-unavailable' };
  }

  const sources = graph.nodes.filter((source) => source.id === edge.source);
  const source = sources[0];
  const document = source?.artifactEntity;
  if (sources.length !== 1 || source?.type !== 'artifact' ||
    (source.nodeKind != null && source.nodeKind !== 'artifact') || document?.kind !== 'document') {
    return { version, status: 'revision-unavailable' };
  }
  // Inspect only revision identity. Do not read body, active version, material
  // hash, URLs, paths, provider status or any historical Run.
  const revisions = document.revisions.filter((candidate) =>
    candidate.id === fixed.revisionId || candidate.version === version);
  return {
    version,
    status: revisions.length === 1 && revisions[0]?.id === fixed.revisionId && revisions[0].version === version
      ? 'saved' : 'revision-unavailable',
  };
}

export function reviewDocumentEdgeLabels(presentation: ReviewDocumentEdgePresentation, isZh: boolean) {
  const { version, status } = presentation;
  const badge = isZh ? `固定 V${version}` : `Fixed V${version}`;
  const summary = status === 'connection-unavailable'
    ? (isZh ? '当前连线不符合固定输入条件' : 'This connection cannot supply the fixed input')
    : status === 'revision-unavailable'
      ? (isZh ? '找不到所选的文档修订' : 'The selected document revision is unavailable')
      : (isZh ? '已保存，运行前核验' : 'Saved; checked before Review starts');
  const here = isZh ? '到审查卡的上下文页管理。' : 'Manage this in Review Context.';
  return {
    badge: status === 'saved' ? badge : `${badge} · ${isZh ? '不可用' : 'Unavailable'}`,
    description: `${badge} · ${summary}`,
    notice: `${badge} · ${summary}${isZh ? '。' : '. '}${here}`,
  };
}
