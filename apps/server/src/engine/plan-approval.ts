import { createHash } from 'node:crypto';
import { graphPlanInput, type AppSettings, type Graph } from '@orkeva/shared';

export function needsPlanReview(graph: Graph | null, settings: AppSettings): boolean {
  return settings.canvas.executionMode === 'plan_first' ||
    !!graph?.nodes.some((node) => node.meta?.planReviewRequired || node.reviewDocumentInput?.proof || node.reviewDocumentInput?.waitFor);
}

export function reviewedRevision(graph: Graph): string {
  return createHash('sha256').update(graphPlanInput(graph)).digest('hex');
}

/**
 * A local, single-wave grant. No approval is stored in application settings or
 * accepted from model arguments. The UI supplies the revision the user reviewed.
 */
export class ReviewedWave {
  readonly revision: string;
  private readonly ids: ReadonlySet<string>;
  private readonly input: string;
  private readonly reviewedArtifacts: ReadonlySet<string>;
  private readonly pending: Set<string>;
  private consumed = false;

  private constructor(graph: Graph) {
    this.revision = reviewedRevision(graph);
    this.ids = new Set(graph.nodes.map((node) => node.id));
    this.pending = new Set(graph.nodes
      .filter((n) => n.status === 'pending' || n.status === 'stale')
      .map((n) => n.id));
    this.reviewedArtifacts = new Set(graph.nodes
      .filter((n) => n.artifactEntity && (n.nodeKind === 'artifact' || n.type === 'artifact'))
      .map((n) => n.id));
    this.input = graphPlanInput(graph, this.ids, this.reviewedArtifacts);
  }

  static request(graph: Graph, settings: AppSettings, revision?: string): ReviewedWave | null | undefined {
    if (!needsPlanReview(graph, settings)) return undefined;
    return revision === reviewedRevision(graph) ? new ReviewedWave(graph) : null;
  }

  consume(graph: Graph): boolean {
    if (this.consumed || !this.current(graph)) return false;
    this.consumed = true;
    return true;
  }

  available(nodeId: string): boolean {
    return this.pending.has(nodeId);
  }

  take(nodeId: string): boolean {
    return this.consumed && this.pending.delete(nodeId);
  }

  current(graph: Graph): boolean {
    return this.input === graphPlanInput(graph, this.ids, this.reviewedArtifacts);
  }
}
