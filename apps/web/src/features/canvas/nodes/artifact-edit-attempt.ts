import type { GraphNode } from '@orkeva/shared';
import { isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';
import { getNodeDisplayRole } from '../node-display-role';

type ArtifactEditGraph = Parameters<typeof isCurrentCanvasTaskVisit>[1];
type ArtifactEditState = Omit<ArtifactEditGraph, 'graph'> & {
  graph: (NonNullable<ArtifactEditGraph['graph']> & { nodes: readonly GraphNode[] }) | null;
};

/** Object identity marks an authored revision; a generation marks the explicit editor opening. */
export type ArtifactTextDraft = Readonly<{ generation: symbol; text: string }>;

export type ArtifactSaveAttempt = Readonly<{
  visit: CanvasTaskVisit;
  nodeId: string;
  draft: ArtifactTextDraft;
}>;

export function isCurrentArtifactEditor(
  origin: Pick<ArtifactSaveAttempt, 'visit' | 'nodeId'>,
  state: ArtifactEditState,
): boolean {
  if (!isCurrentCanvasTaskVisit(origin.visit, state)) return false;
  const node = state.graph?.nodes.find(({ id }) => id === origin.nodeId);
  return !!node && getNodeDisplayRole(node) === 'artifact';
}

/** An earlier failure may only be shown in the same still-open editor. */
export function artifactSaveResultOwner(
  attempt: ArtifactSaveAttempt,
  draft: ArtifactTextDraft | null,
  state: ArtifactEditState,
): 'submitted-draft' | 'newer-draft' | 'stale' {
  if (!draft || draft.generation !== attempt.draft.generation || !isCurrentArtifactEditor(attempt, state)) return 'stale';
  return draft === attempt.draft ? 'submitted-draft' : 'newer-draft';
}
