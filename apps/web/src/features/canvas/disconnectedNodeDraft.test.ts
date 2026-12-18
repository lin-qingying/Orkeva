import { describe, expect, it } from 'vitest';
import { GraphSchema, type Graph } from '@orkeva/shared';
import type { GraphBootstrapState } from '../../stores/graphBootstrap';
import type { NodeComposerRequest } from '../../stores/graphStore';
import { detachNodeDraft, retainDetachedDraft } from './disconnectedNodeDraft';

const text = { title: 'A title', prompt: 'line one\nline two' };
const append: NodeComposerRequest = { mode: 'append', parentNodeId: 'n', defaultType: 'code', defaultPayloadMode: 'summary' };
const standalone: NodeComposerRequest = { mode: 'standalone', position: { x: 3, y: 4 }, defaultType: 'code' };
const graph = (id = 'g', members = true) => GraphSchema.parse({
  id, taskId: 'a', title: 'A', rootGoal: '', repoPath: '', createdAt: 1, updatedAt: 1,
  nodes: members ? [{ id: 'n', type: 'code', title: 'parent', prompt: '', position: { x: 10, y: 15 } }] : [], edges: [],
});
const trusted = (revision: number, durable: Graph | null = graph(), generation = 1, visit = 2): GraphBootstrapState & {phase: 'trusted'} => ({
  phase: 'trusted', taskId: 'a', visit, snapshot: { revision, generation, graph: durable },
});
const disconnect = (state = trusted(2)): GraphBootstrapState => ({
  phase: 'pending', stage: 'connection', visit: state.visit, taskId: state.taskId, lastTrusted: state.snapshot,
});
const park = () => detachNodeDraft(disconnect(),append,text);

describe('detached in-memory node text during verified canvas disconnect', () => {
  it('keeps text verbatim and scope solely for invalidation, not the submitted inputs', () => {
    expect(park()).toEqual({ ...text, taskId: 'a', visit: 2, generation: 1, graphId: 'g', parent: { id: 'n', type: 'code' } });
    const draft = detachNodeDraft(disconnect(), standalone, text)!;
    expect(draft).not.toHaveProperty('position');
    expect(draft).not.toHaveProperty('defaultType');
    expect(draft).not.toHaveProperty('mode');
  });

  it('does not capture from an ordinary refresh, cold start, missing parent or blank input', () => {
    const pending = disconnect();
    expect(pending.phase).toBe('pending');
    if (pending.phase !== 'pending') throw new Error('unexpected test setup');
    expect(detachNodeDraft({ ...pending, stage: 'snapshot' }, append, text)).toBe(null);
    expect(detachNodeDraft({ ...pending, lastTrusted: null }, standalone, text)).toBe(null);
    expect(detachNodeDraft(disconnect(trusted(2, graph('g',false))), append, text)).toBe(null);
    expect(detachNodeDraft(pending, standalone, { title: ' ', prompt: '' })).toBe(null);
  });

  it('retains detached text during explicit Retry and on matching trusted recovery at old or newer revision', () => {
    const draft = park();
    const retry: GraphBootstrapState = { phase: 'retry', reason: 'timeout', visit: 2, taskId: 'a', lastTrusted: trusted(2).snapshot };
    expect(retainDetachedDraft(draft, retry)).toBe(draft);
    expect(retainDetachedDraft(draft, trusted(2))).toBe(draft);
    const moved = graph();
    moved.nodes[0]!.position.x = 30;
    expect(retainDetachedDraft(draft, trusted(3,moved))).toBe(draft);
  });

  it('allows an unchanged confirmed empty canvas but discards if it was since created', () => {
    const empty = trusted(0,null,0);
    const draft = detachNodeDraft(disconnect(empty),standalone,text);
    expect(draft).not.toBeNull();
    expect(retainDetachedDraft(draft, empty)).toBe(draft);
    expect(retainDetachedDraft(draft, trusted(1))).toBe(null);
  });

  it('retires stale task visit, graph identity or generation', () => {
    const draft = park();
    expect(retainDetachedDraft(draft, { phase: 'idle' })).toBe(null);
    expect(retainDetachedDraft(draft, { ...trusted(3), taskId: 'b' })).toBe(null);
    expect(retainDetachedDraft(draft, trusted(3,graph(),1,3))).toBe(null);
    expect(retainDetachedDraft(draft, trusted(3,graph('new')))).toBe(null);
    expect(retainDetachedDraft(draft, trusted(3,graph(),2))).toBe(null);
  });

  it('revokes an absent upstream permanently even if its ID later reappears', () => {
    const discarded = retainDetachedDraft(park(), trusted(3, graph('g',false)));
    expect(discarded).toBe(null);
    expect(retainDetachedDraft(discarded, trusted(4))).toBe(null);
    const changed = graph(); changed.nodes[0]!.type = 'tool';
    expect(retainDetachedDraft(park(), trusted(3,changed))).toBe(null);
  });
});
