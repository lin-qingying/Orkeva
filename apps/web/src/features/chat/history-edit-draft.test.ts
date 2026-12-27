import { describe, expect, it } from 'vitest';
import { createHistoryEditDrafts } from './history-edit-draft';
import { historyLeaseKey } from './chat-history-action';
import { chatCardTarget } from './chat-card-target';
import { ChatActionCardSchema, EdgeSchema, NodeSchema } from '@orkeva/shared';

const first = { taskId: 'A', createdAt: 1, projectId: 'Alpha', revision: 3, messageId: 'u1' };
const owner = historyLeaseKey(first);
const backward = { start: 2, end: 5, direction: 'backward' } as const;

describe('historical edit drafts', () => {
  it('retains exact text and selection per stable task while views unmount or navigation changes', () => {
    const drafts = createHistoryEditDrafts();
    expect(drafts.start(owner, first, 'before')).toBe(true);
    drafts.change(owner, first, 'later unsent', backward);
    expect(drafts.get(owner)).toEqual({ session: first, text: 'later unsent', selection: backward });
    expect(drafts.get(historyLeaseKey({...first, taskId: 'B'}))).toBeUndefined();
    expect(drafts.get(historyLeaseKey({...first, createdAt: 2}))).toBeUndefined();
    expect(drafts.start(owner, {...first, messageId: 'u2'}, 'second')).toBe(false);
    expect(drafts.get(owner)?.text).toBe('later unsent');
  });
  it('cannot replace a newer edit with an older session callback', () => {
    const drafts = createHistoryEditDrafts();
    drafts.start(owner, first, '')
    drafts.clear(owner, first);
    const second = {...first, revision: 4};
    drafts.start(owner, second, 'new');
    drafts.change(owner, first, 'old', backward);
    drafts.clear(owner, first);
    expect(drafts.get(owner)?.session).toBe(second);
    expect(drafts.get(owner)?.text).toBe('new');
  });
});

describe('chat card targets', () => {
  const graph = { nodes: [NodeSchema.parse({id:'destination',title:'Destination',type:'code',prompt:'synthetic',position:{x:1,y:1}})],
    edges: [EdgeSchema.parse({id:'edge',source:'source',target:'destination'})] };
  const card = ChatActionCardSchema.parse({ id:'card',kind:'edge_updated',title:'Created edge',detail:'source→destination',
    targetNodeIds:['destination'],targetEdgeIds:['edge'] });
  it('selects the actual edge even when the server also provides the destination node', () => {
    expect(chatCardTarget(card, graph)).toEqual({ kind: 'edge', id: 'edge' });
    expect(chatCardTarget(card, {...graph, edges:[]})).toBeUndefined();
    expect(chatCardTarget({...card, kind:'node_added'}, graph)).toEqual({ kind:'node',id:'destination' });
  });
});
