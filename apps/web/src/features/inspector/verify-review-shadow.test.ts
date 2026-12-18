import { describe, expect, it } from 'vitest';
import { GraphSchema } from '@orkeva/shared';
import { createVerifyReviewShadow, shadowDocuments } from './verify-review-shadow';

const selection = { documentId: 'doc', revisionId: 'revision-1', condition: 'success' as const };
function graphFixture() {
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', title: 'Existing graph', repoPath: '/', rootGoal: 'Synthetic fixture',
    createdAt: 1, updatedAt: 1,
    nodes: [
      { id: 'doc', type: 'artifact', nodeKind: 'artifact', title: 'Recipe document', prompt: '', position: { x: 0, y: 0 },
        artifactEntity: {
          kind: 'document', activeVersion: 2, revisions: [
            { id: 'revision-1', version: 1, createdAt: 1, content: 'Existing historical text' },
            { id: 'revision-2', version: 2, createdAt: 2, content: 'Existing current text' },
          ],
        },
      },
      { id: 'check', type: 'verify', title: 'Verify', prompt: 'Check recipe', position: { x: 200, y: 0 },
        status: 'completed', latestRunId: 'past-run-not-this-recipe',
        artifact: { summary: 'Old result is not a future result' },
      },
      { id: 'review', type: 'review', title: 'Review', prompt: 'Inspect recipe', position: { x: 400, y: 0 } },
    ],
    edges: [{ id: 'old-edge', source: 'check', target: 'review', edgeKind: 'feedback', payloadMode: 'error' }],
  });
}

describe('versioned read-only Verify → Review shadow', () => {
  it('pins an explicitly chosen document revision, leaves a planned slot unresolved, and separates ordering', () => {
    const graph = graphFixture();
    const unchanged = structuredClone(graph);
    const result = createVerifyReviewShadow(graph, 'old-edge', selection);
    expect(result).toEqual({
      state: 'draft',
      contract: {
        schemaVersion: 2,
        kind: 'readonly-shadow',
        basis: { graphId: 'graph', generation: 1, canvasEdgeId: 'old-edge' },
        target: { nodeId: 'review' },
        inputs: [
          { port: 'draft', source: { kind: 'artifact-revision', nodeId: 'doc', revisionId: 'revision-1', version: 1 }, state: 'fixed-reference' },
          { port: 'proof', source: { kind: 'future-producer-slot', nodeId: 'check', output: 'verification' }, state: 'awaiting-planned-output' },
        ],
        waitingCondition: { sourceNodeId: 'check', condition: 'success', transfersMaterial: false },
      },
    });
    expect(graph).toEqual(unchanged);
    expect(JSON.stringify(result)).not.toMatch(/Existing historical text|past-run-not-this-recipe|Old result/);
  });

  it('does not silently follow active version or replace a removed revision', () => {
    const graph = graphFixture();
    const expected = createVerifyReviewShadow(graph, 'old-edge', selection);
    graph.nodes[0]!.artifactEntity!.activeVersion = 1;
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual(expected);
    graph.nodes[0]!.artifactEntity!.activeVersion = 2;
    graph.nodes[0]!.artifactEntity!.revisions.shift();
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual({ state: 'revision-unavailable' });
  });

  it('accepts the ordinary empty v1 from the document composer without confusing it with a missing body', () => {
    const graph = graphFixture();
    const entity = graph.nodes[0]!.artifactEntity!;
    entity.content = '';
    entity.activeVersion = 1;
    entity.revisions = [{
      id: 'revision-1', version: 1, createdAt: 1, editedBy: 'user', content: '',
    }];
    expect(shadowDocuments(graph)[0]?.revisions).toEqual([{ id: 'revision-1', version: 1, body: 'empty' }]);
    const empty = createVerifyReviewShadow(graph, 'old-edge', selection);
    expect(empty.state === 'draft' ? empty.contract.inputs[0].source : empty.state)
      .toMatchObject({ revisionId: 'revision-1', version: 1 });

    delete entity.revisions[0]!.content;
    expect(shadowDocuments(graph)[0]?.revisions).toEqual([{ id: 'revision-1', version: 1, body: 'unrecorded' }]);
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual({ state: 'body-unrecorded' });
    entity.revisions = [];
    expect(createVerifyReviewShadow(graph, 'old-edge', { ...selection, revisionId: '' })).toEqual({ state: 'no-revisions' });
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual({ state: 'revision-unavailable' });
    graph.nodes.shift();
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual({ state: 'document-unavailable' });
  });

  it('does not translate legacy edge semantics or expose document content', () => {
    const graph = graphFixture();
    const expected = createVerifyReviewShadow(graph, 'old-edge', selection);
    Object.assign(graph.edges[0]!, { edgeKind: 'derives', enabled: false, payloadMode: 'full' });
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual(expected);
    expect(shadowDocuments(graph)).toEqual([{ id: 'doc', title: 'Recipe document', revisions: [
      { id: 'revision-1', version: 1, body: 'recorded' }, { id: 'revision-2', version: 2, body: 'recorded' },
    ] }]);
  });

  it('requires deliberate choices and cannot turn unrelated node kinds into worker endpoints', () => {
    const graph = graphFixture();
    expect(createVerifyReviewShadow(graph, 'old-edge', { ...selection, documentId: '' }))
      .toEqual({ state: 'choose-document' });
    expect(createVerifyReviewShadow(graph, 'old-edge', { ...selection, revisionId: '' }))
      .toEqual({ state: 'choose-revision' });
    expect(createVerifyReviewShadow(graph, 'old-edge', { ...selection, condition: undefined }))
      .toEqual({ state: 'choose-condition' });
    graph.nodes[1]!.nodeKind = 'artifact';
    expect(createVerifyReviewShadow(graph, 'old-edge', selection)).toEqual({ state: 'unsupported-pair' });
  });
});
