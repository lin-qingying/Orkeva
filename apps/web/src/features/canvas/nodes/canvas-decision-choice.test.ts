import { GraphSchema, NodeSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  canChooseDecision, customDecisionChoice, matchingDecisionAcknowledgement,
  reconcileDecisionAcknowledgement, reconcileDecisionGraphNode,
} from './canvas-decision-choice';
import { createCanvasNodeActions } from './use-canvas-node-action';

const opening = NodeSchema.parse({
  id: 'decision-fixture', type: 'decision', nodeKind: 'decision', title: 'Fixture decision', prompt: '',
  position: { x: 0, y: 0 }, decisionState: { question: 'Choose', options: [{ id: 'one', label: 'First' },
    { id: 'two', label: 'Second' }] },
});
const graph = GraphSchema.parse({
  id: 'graph-a', taskId: 'task-a', title: 'Fixture', repoPath: '', rootGoal: '',
  createdAt: 10, updatedAt: 11, nodes: [opening], edges: [],
});
const shown = { activeTaskId: graph.taskId, graph, loadingTask: false, getTaskVisit: () => 1 };
const first = { selectedOptionId: 'one' } as const;
const second = { selectedOptionId: 'two' } as const;
const chosen = (choice: typeof first | typeof second, decidedAt: number) =>
  ({ ...opening, decisionState: { ...opening.decisionState!, ...choice, decidedAt } });

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function mockApi() {
  return {
    forkNode: vi.fn(),
    stopToolNode: vi.fn(),
    runToolNode: vi.fn(),
    resolveDecision: vi.fn(),
  };
}

describe('canvas Decision acknowledgements', () => {
  it('suppresses repeated effective choices but allows deliberate different eligible choices', () => {
    const preset = chosen(first, 20).decisionState;
    expect(canChooseDecision(preset, first)).toBe(false);
    expect(canChooseDecision(preset, second)).toBe(true);
    expect(canChooseDecision(preset, { selectedOptionId: 'missing' })).toBe(false);
    expect(customDecisionChoice('    ')).toBeUndefined();
    const custom = { ...preset, selectedOptionId: undefined, customAnswer: 'Ready' };
    expect(canChooseDecision(custom, customDecisionChoice('  Ready ')!)).toBe(false);
    expect(canChooseDecision(custom, customDecisionChoice('  Revise ')!)).toBe(true);
    expect(canChooseDecision({ ...custom, allowCustom: false }, customDecisionChoice('Revise')!)).toBe(false);
  });

  it('requires a matching node and finalized choice in a real acknowledgement', () => {
    const response = chosen(first, 20);
    expect(matchingDecisionAcknowledgement(response, opening.id, first)).toBe(response.decisionState);
    expect(matchingDecisionAcknowledgement(response, opening.id, second)).toBeUndefined();
    expect(matchingDecisionAcknowledgement(response, 'other-id', first)).toBeUndefined();
    expect(matchingDecisionAcknowledgement(opening, opening.id, first)).toBeUndefined();
  });

  it('preserves latest decision and unrelated node fields, without guessing at equal server timestamps', () => {
    const firstView = chosen(first, 20);
    const secondView = chosen(second, 21);
    expect(reconcileDecisionAcknowledgement(firstView.decisionState, opening.decisionState!,
      firstView.decisionState, first)).toEqual({ current: true });
    expect(reconcileDecisionAcknowledgement(secondView.decisionState, opening.decisionState!,
      firstView.decisionState, first)).toEqual({ current: false });
    const laterOptions = { ...opening.decisionState!, question: 'Live question' };
    expect(reconcileDecisionAcknowledgement(laterOptions, opening.decisionState!, firstView.decisionState, first))
      .toEqual({ current: true, patch: { ...firstView.decisionState, customAnswer: undefined, question: 'Live question' } });

    const oldStream = { ...firstView, title: 'Updated by stream' };
    expect(reconcileDecisionGraphNode(secondView, oldStream)).toEqual({
      ...oldStream, decisionState: { ...secondView.decisionState, customAnswer: undefined },
    });
    const equallyTimed = chosen(first, 21);
    expect(reconcileDecisionGraphNode(secondView, equallyTimed)).toBe(equallyTimed);
  });

  it('records one HTTP-first choice, blocks no-op repetition, and accepts a changed choice with WS first', async () => {
    const one = chosen(first, 20), two = chosen(second, 21);
    const firstResponse = deferred<{ node: typeof one }>();
    const secondResponse = deferred<{ node: typeof two }>();
    let state = shown;
    const api = mockApi();
    const publish = vi.fn();
    api.resolveDecision.mockReturnValueOnce(firstResponse.promise).mockReturnValueOnce(secondResponse.promise);
    const record = vi.fn<NonNullable<Parameters<typeof createCanvasNodeActions>[3]>>((_, result) => {
      if (result.kind === 'decision') {
        state = { ...shown, graph: { ...graph, nodes: [{ ...opening, decisionState: result.accepted }] } };
      }
    });
    const actions = createCanvasNodeActions(() => state, publish, api, record);
    const initiated = actions.run(opening.id, 'decision', opening.title, false, undefined, first);
    await actions.run(opening.id, 'decision', opening.title, false, undefined, second);
    expect(api.resolveDecision).toHaveBeenCalledExactlyOnceWith(graph.taskId, opening.id, first);
    expect(publish).not.toHaveBeenCalled();
    firstResponse.resolve({ node: one });
    await initiated;
    expect(publish).toHaveBeenCalledExactlyOnceWith('Decision recorded: Fixture decision', { kind: 'success', announce: true });
    expect(record).toHaveBeenCalledOnce();
    await actions.run(opening.id, 'decision', opening.title, false, undefined, first);
    expect(api.resolveDecision).toHaveBeenCalledTimes(1);

    const changed = actions.run(opening.id, 'decision', opening.title, false, undefined, second);
    state = { ...shown, graph: { ...graph, nodes: [two] } };
    secondResponse.resolve({ node: two });
    await changed;
    expect(api.resolveDecision).toHaveBeenLastCalledWith(graph.taskId, opening.id, second);
    expect(record).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('suppresses late acknowledgement on a resumed task, and hides raw failures on the live visit', async () => {
    const response = deferred<{ node: typeof opening }>();
    let state = shown;
    const api = mockApi();
    const publish = vi.fn();
    const record = vi.fn();
    api.resolveDecision.mockReturnValueOnce(response.promise).mockRejectedValueOnce(new Error('sensitive draft'));
    const actions = createCanvasNodeActions(() => state, publish, api, record);
    const old = actions.run(opening.id, 'decision', opening.title, false, undefined, first);
    state = { ...shown, getTaskVisit: () => 3 };
    response.resolve({ node: chosen(first, 20) });
    await old;
    expect(publish).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    await actions.run(opening.id, 'decision', opening.title, false, undefined, first);
    expect(publish).toHaveBeenCalledExactlyOnceWith('Could not record decision: Fixture decision', { kind: 'error', announce: true });
  });
});
