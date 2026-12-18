import { describe, expect, it } from 'vitest';
import { compileNodeContext } from '@orkeva/core';
import { GraphSchema, NodeInputManifestSchema } from '@orkeva/shared';
import { createInputManifest, imageTextCoverage, recordInputObservation } from '../engine/input-manifest.js';

const material = 'Existing document body that must not be copied to the manifest.';
function fixture() {
  return GraphSchema.parse({
    id: 'fixture', taskId: 'task', title: 'Read document', rootGoal: 'Fixture goal', repoPath: '/',
    createdAt: 1, updatedAt: 1,
    nodes: [
      { id: 'document', type: 'artifact', nodeKind: 'artifact', status: 'completed', title: 'Menu', prompt: 'Original menu',
        position: { x: 0, y: 0 }, artifactEntity: {
          kind: 'document', activeVersion: 2, revisions: [
            { id: 'revision-1', version: 1, content: 'Earlier text', createdAt: 1 },
            { id: 'revision-2', version: 2, content: material, createdAt: 2 },
          ],
        },
      },
      { id: 'consumer', type: 'review', title: 'Inspect', prompt: 'Review menu', position: { x: 1, y: 0 } },
    ],
    edges: [
      { id: 'declared', source: 'document', target: 'consumer', payloadMode: 'error' },
      { id: 'lineage', source: 'document', target: 'consumer', edgeKind: 'derives', payloadMode: 'files' },
      { id: 'disabled', source: 'document', target: 'consumer', enabled: false, payloadMode: 'full' },
    ],
  });
}

describe('node input manifest', () => {
  it('records effective projection and version without copying compiled material', () => {
    const graph = fixture();
    const m = createInputManifest(graph, graph.nodes[1]!);
    const plain = compileNodeContext(graph, 'consumer');
    const inspected = compileNodeContext(graph, 'consumer', {}, (resolution) => m.resolved.push(resolution));
    expect({ ...inspected, compiledAt: 0 }).toEqual({ ...plain, compiledAt: 0 });
    expect(inspected.slices[0]?.content).toContain(material);
    expect(m.declared.edges.map(({ edgeId, consideredByCompiler }) => [edgeId, consideredByCompiler])).toEqual([
      ['declared', true], ['lineage', false], ['disabled', false],
    ]);
    expect(m.resolved).toEqual([{
      edgeId: 'declared', projection: 'entity-detail', compiler: 'included',
      entityRevisionId: 'revision-2', entityRevisionVersion: 2, entityUsesUnversionedValue: false,
    }]);
    graph.nodes[0]!.artifactEntity!.activeVersion = 1;
    expect(compileNodeContext(graph, 'consumer').slices[0]?.content).toContain('Earlier text');
    expect(m.resolved[0]?.entityRevisionId).toBe('revision-2');
    expect(JSON.stringify(NodeInputManifestSchema.parse(m))).not.toContain(material);
  });

  it('records an omitted slice and an explicit summary fallback separately', () => {
    const graph = fixture();
    graph.nodes[0]!.artifactEntity = undefined;
    graph.nodes[0]!.artifact = {
      summary: material, decisions: [], openQuestions: [], files: [], filesChanged: 0, insertions: 0, deletions: 0,
    };
    graph.nodes[1]!.config.budgetTokens = 1;
    const m = createInputManifest(graph, graph.nodes[1]!);
    expect(compileNodeContext(graph, 'consumer', {}, (resolution) => m.resolved.push(resolution)).slices).toEqual([]);
    expect(m.resolved).toEqual([{ edgeId: 'declared', projection: 'summary-fallback', compiler: 'budget-omitted' }]);
  });

  it('uses the exact image prompt prefix, including separators', () => {
    const contents = ['a'.repeat(1198), 'bc', 'd'];
    const slices = contents.map((content, i) => ({
      edgeId: String(i), sourceNodeId: 'source', sourceTitle: 'Source', content,
      mode: 'full' as const, tokens: 1, truncated: false,
    }));
    expect(imageTextCoverage(slices)).toEqual([
      { edgeId: '0', coverage: 'complete' },
      { edgeId: '1', coverage: 'prefix' },
      { edgeId: '2', coverage: 'omitted' },
    ]);
  });

  it('bounds the observation list without reporting that unlisted items were absent', () => {
    const graph = fixture();
    const m = createInputManifest(graph, graph.nodes[1]!);
    for (let i = 0; i < 130; i++) recordInputObservation(m, {
      stepId: String(i), stepIndex: i, recordedAfterTurn: 1, result: 'ok', truncatedBeforeAppend: false,
    });
    expect(m.observations).toHaveLength(128);
    expect(m.unlistedObservationCount).toBe(2);
  });
});
