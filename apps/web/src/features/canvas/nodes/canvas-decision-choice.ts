import type { DecisionState, GraphNode } from '@orkeva/shared';

export type CanvasDecisionChoice =
  | { selectedOptionId: string; customAnswer?: never }
  | { customAnswer: string; selectedOptionId?: never };

export function customDecisionChoice(raw: string): CanvasDecisionChoice | undefined {
  const customAnswer = raw.trim();
  return customAnswer ? { customAnswer } : undefined;
}

function hasRevision(state: DecisionState | undefined): state is DecisionState & { decidedAt: number } {
  return typeof state?.decidedAt === 'number' && Number.isFinite(state.decidedAt);
}

export function isRecordedDecision(state: DecisionState | undefined, choice: CanvasDecisionChoice): boolean {
  return hasRevision(state) &&
    (choice.selectedOptionId !== undefined
      ? state.selectedOptionId === choice.selectedOptionId
      : !state.selectedOptionId && state.customAnswer?.trim() === choice.customAnswer);
}

export function canChooseDecision(state: DecisionState | undefined, choice: CanvasDecisionChoice): boolean {
  if (!state || isRecordedDecision(state, choice)) return false;
  return choice.selectedOptionId !== undefined
    ? state.options.some(option => option.id === choice.selectedOptionId)
    : state.allowCustom && choice.customAnswer.length > 0 && choice.customAnswer === choice.customAnswer.trim();
}

export function sameDecisionRevision(a: DecisionState | undefined, b: DecisionState | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.decidedAt === b.decidedAt &&
    a.selectedOptionId === b.selectedOptionId && a.customAnswer === b.customAnswer);
}

export function matchingDecisionAcknowledgement(
  node: Pick<GraphNode, 'id' | 'decisionState'> | undefined,
  nodeId: string,
  choice: CanvasDecisionChoice,
): DecisionState | undefined {
  if (node?.id !== nodeId || !isRecordedDecision(node.decisionState, choice)) return;
  if (choice.selectedOptionId !== undefined && node.decisionState?.customAnswer?.trim()) return;
  return node.decisionState;
}

/** Keep authoritative options and other concurrent graph/node updates. Only adopt the confirmed answer. */
export function reconcileDecisionAcknowledgement(
  live: DecisionState | undefined, opening: DecisionState, accepted: DecisionState, choice: CanvasDecisionChoice,
): { current: boolean; patch?: DecisionState } {
  if (!live) return { current: false };
  if (isRecordedDecision(live, choice)) return { current: true };
  if (!sameDecisionRevision(live, opening) || !canChooseDecision(live, choice)) return { current: false };
  return { current: true, patch: {
    ...live, selectedOptionId: accepted.selectedOptionId, customAnswer: accepted.customAnswer, decidedAt: accepted.decidedAt,
  } };
}

/** A delayed older decision event must not undo a confirmed choice. Other fields stay stream-owned. */
export function reconcileDecisionGraphNode(current: GraphNode, incoming: GraphNode): GraphNode {
  const before = current.decisionState;
  const after = incoming.decisionState;
  if (current.type !== incoming.type || current.nodeKind !== incoming.nodeKind ||
      !hasRevision(before) || !hasRevision(after) || after.decidedAt >= before.decidedAt) return incoming;
  return { ...incoming, decisionState: {
    ...after, decidedAt: before.decidedAt, selectedOptionId: before.selectedOptionId, customAnswer: before.customAnswer,
  } };
}
