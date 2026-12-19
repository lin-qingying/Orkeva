import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GraphSchema } from '@orkeva/shared';
import { reviewDocumentMaterialKey } from '@orkeva/core';
import { describe, expect, it } from 'vitest';
import { observeReviewDocumentConfirmation, previewOtherReviewInputs, ReviewDocumentInput, ReviewDocumentStartNotice,
  reviewDocumentChoices, reviewDocumentConfirmationCurrent, reviewDocumentIdentity } from './ReviewDocumentInput';

const doc = { id: 'doc', type: 'artifact', nodeKind: 'artifact', title: 'Fixture doc', prompt: '',
  position: { x: 0, y: 0 }, artifactEntity: { kind: 'document', activeVersion: 2, revisions: [
    { id: 'r1', version: 1, createdAt: 1, content: '' },
    { id: 'r2', version: 2, createdAt: 2, content: 'Synthetic active doc' },
    { id: 'r3', version: 3, createdAt: 3 },
  ] } };
function graph() {
  return GraphSchema.parse({ taskId: 'task', id: 'graph', createdAt: 1, updatedAt: 1,
    title: 'Fixture', repoPath: 'fixture', rootGoal: '',
    nodes: [doc, { id: 'r', type: 'review', title: 'Review', prompt: '', position: { x: 0, y: 0 } }],
    edges: [{ id: 'edge', source: 'doc', target: 'r', edgeKind: 'context', payloadMode: 'full' }] });
}

describe('fixed Review document controls', () => {
  it('includes a real empty revision, no default active selection or unrecorded body, and labels explicit locking', () => {
    const g = graph();
    const node = g.nodes[1]!;
    expect(reviewDocumentChoices(g, node).map((choice) => [choice.revisionId, choice.body])).toEqual([
      ['r1', ''], ['r2', 'Synthetic active doc'],
    ]);
    const html = renderToStaticMarkup(createElement(ReviewDocumentInput, { graph: g, node, isZh: false }));
    expect(html).toContain('<option value="" selected="">Choose a saved version</option>');
    expect(html).toContain('Fixture doc · V1 (empty document)');
    expect(html).toContain('Lock this version');
    expect(html).toContain('data-canvas-read-only-preview');
    expect(html).toContain('class="nokey ');
    expect(html).not.toContain('Synthetic active doc');
    const zh = renderToStaticMarkup(createElement(ReviewDocumentInput, { graph: g, node, isZh: true }));
    expect(zh).toContain('锁定此版本');
    expect(zh).not.toContain('Synthetic active doc');
  });

  it('accepts only active full-context document edges and signs the same content identity as the server', async () => {
    const g = graph();
    const node = g.nodes[1]!;
    const choice = reviewDocumentChoices(g, node)[0]!;
    const expected = createHash('sha256').update(reviewDocumentMaterialKey(g,node,choice,choice.body)).digest('hex');
    expect(await reviewDocumentIdentity(g,node,choice,choice.body)).toBe(expected);
    expect(await reviewDocumentIdentity(g,node,choice,'Altered')).not.toBe(expected);
    g.edges[0]!.enabled = false;
    expect(reviewDocumentChoices(g,node)).toEqual([]);
  });


  it('does not reuse a captured selection or removal confirmation after another normal lock change', () => {
    const g = graph();
    const node = g.nodes[1]!;
    const observe = observeReviewDocumentConfirmation(g, node);
    expect(observe.bindingRevision).toBe(0);
    expect(reviewDocumentConfirmationCurrent(observe, g, node)).toBe(true);
    const v1 = { ...node, reviewDocumentBindingRevision: 1, reviewDocumentInput: {
      contract: 'review-document-revision-v1' as const, port: 'required-document' as const,
      edgeId: 'edge', sourceNodeId: 'doc', revisionId: 'r1', revisionVersion: 1, materialIdentity: '1'.repeat(64),
    } };
    expect(reviewDocumentConfirmationCurrent(observe, g, v1)).toBe(false);
    const removal = observeReviewDocumentConfirmation(g, v1);
    const v2 = { ...v1, reviewDocumentBindingRevision: 2, reviewDocumentInput: {
      ...v1.reviewDocumentInput, revisionId: 'r2', revisionVersion: 2, materialIdentity: '2'.repeat(64),
    } };
    expect(removal.lockedVersion).toBe(1);
    expect(reviewDocumentConfirmationCurrent(removal, g, v2)).toBe(false);
    expect(reviewDocumentConfirmationCurrent(removal, g, {...v1, reviewDocumentBindingRevision: 3})).toBe(false);
  });

  it('offers the optional fresh proof on the compatible pair, but never previews its prior result', () => {
    const g = graph(), target = g.nodes[1]!;
    const fixed = { contract: 'review-document-revision-v1' as const, port: 'required-document' as const,
      edgeId:'edge', sourceNodeId:'doc', revisionId:'r1', revisionVersion:1, materialIdentity:'1'.repeat(64) };
    target.reviewDocumentInput = fixed;
    g.nodes.push({...target, id:'verify1', type:'verify', title:'Verify', reviewDocumentInput:undefined, prompt:'STALE RESULT'});
    g.edges.push({...g.edges[0]!, id:'verify1-review', source:'verify1', payloadMode:'summary'});
    const render = (isZh: boolean) => renderToStaticMarkup(createElement(ReviewDocumentInput,{graph:g,node:target,isZh}));
    expect(render(false)).toContain('Require same-batch result');
    expect(render(true)).toContain('要求本批结果');
    target.reviewDocumentInput = {...fixed, proof:{ edgeId:'verify1-review',sourceNodeId:'verify1',output:'verification',port:'proof' }};
    expect(render(false)).toContain('verification → proof');
    expect(previewOtherReviewInputs(g,target,{}).slices).toEqual([]);
    g.edges[1]!.enabled=false;
    expect(render(false)).toContain('Connection unavailable');
  });

  it('keeps other incoming previews and keeps a Review start notice separate from planning', () => {
    const g = graph();
    const r = g.nodes[1]!;
    r.reviewDocumentInput = { contract: 'review-document-revision-v1', port: 'required-document',
      edgeId: 'edge', sourceNodeId: 'doc', revisionId: 'r1', revisionVersion: 1, materialIdentity: '1'.repeat(64) };
    r.reviewDocumentStartBlock = 'connection-changed';
    g.nodes.push({ ...g.nodes[0]!, id: 'other', artifactEntity: undefined, type: 'explore', nodeKind: 'process',
      prompt: 'Other ordinary preview' });
    g.edges.push({ ...g.edges[0]!, id: 'other-edge', source: 'other' });
    const preview = previewOtherReviewInputs(g,r,{});
    expect(preview.slices.map((s) => s.edgeId)).toEqual(['other-edge']);
    expect(preview.slices[0]?.content).toContain('Other ordinary preview');
    expect(JSON.stringify(preview)).not.toContain('Synthetic active doc');
    const html = renderToStaticMarkup(createElement(ReviewDocumentStartNotice, { node: r, isZh: false }));
    expect(html).toContain('Review did not start');
    expect(html).not.toMatch(/button|planning|chat/iu);
  });
});
