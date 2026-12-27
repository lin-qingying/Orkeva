import { NodeSchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import {
  isCurrentArtifactEditor,
  artifactSaveResultOwner,
  type ArtifactSaveAttempt,
} from './artifact-edit-attempt';

const doc = NodeSchema.parse({ id: 'node-one', type: 'artifact', title: 'Shared label', prompt: '', position: { x: 0, y: 0 } });
const other = NodeSchema.parse({ id: 'node-two', type: 'artifact', title: doc.title, prompt: '', position: { x: 0, y: 0 } });
const attempt: ArtifactSaveAttempt = {
  visit: { taskId: 'task-one', graphId: 'graph-one', graphCreatedAt: 9, visit: 4 },
  nodeId: doc.id,
  draft: { generation: Symbol(), text: 'Original submission' },
};

const state = {
  activeTaskId: 'task-one',
  loadingTask: false,
  getTaskVisit: () => 4,
  graph: { taskId: 'task-one', id: 'graph-one', createdAt: 9, nodes: [doc, other] },
};

describe('artifact editor save ownership', () => {
  it('accepts the actual current draft on the same visit and retains ownership across an ordinary graph patch', () => {
    expect(artifactSaveResultOwner(attempt, attempt.draft, state)).toBe('submitted-draft');
    expect(artifactSaveResultOwner(attempt, attempt.draft, {
      ...state, graph: { ...state.graph, nodes: [{ ...doc, title: 'Updated public label' }, other] },
    })).toBe('submitted-draft');
  });

  it('distinguishes newer typing within the same generation from reopening, even if the text matches', () => {
    expect(artifactSaveResultOwner(attempt, { ...attempt.draft, text: 'More recent authored text' }, state)).toBe('newer-draft');
    expect(artifactSaveResultOwner(attempt, { ...attempt.draft }, state)).toBe('newer-draft');
    expect(artifactSaveResultOwner(attempt, { generation: Symbol(), text: attempt.draft.text }, state)).toBe('stale');
    expect(artifactSaveResultOwner(attempt, null, state)).toBe('stale');
  });

  it('does not touch a loading or switched task, replaced graph, or reentered prior task', () => {
    for (const stale of [
      { ...state, loadingTask: true },
      { ...state, activeTaskId: 'task-two' },
      { ...state, getTaskVisit: () => 6 },
      { ...state, graph: { ...state.graph, id: 'graph-restored' } },
      { ...state, graph: { ...state.graph, createdAt: 11 } },
      { ...state, graph: null },
    ]) {
      expect(artifactSaveResultOwner(attempt, attempt.draft, stale)).toBe('stale');
    }
  });

  it('cannot authorize a vanished Artifact, an equal display title, or the same id now representing another card', () => {
    expect(isCurrentArtifactEditor(attempt, {
      ...state, graph: { ...state.graph, nodes: [other] },
    })).toBe(false);
    expect(isCurrentArtifactEditor(attempt, {
      ...state, graph: { ...state.graph, nodes: [{ ...doc, type: 'decision' }, other] },
    })).toBe(false);
  });
});
