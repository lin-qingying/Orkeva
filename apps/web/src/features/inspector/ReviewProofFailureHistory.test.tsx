import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GraphSchema, RunSchema, type Graph, type Run } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { ReviewProofFailureHistory } from './ReviewProofFailureHistory';

const graph = GraphSchema.parse({ taskId: 'task', id: 'graph', createdAt: 1, updatedAt: 5,
  repoPath: 'fixture', title: '', rootGoal: '', edges: [], nodes: ['waiting','other'].map(id =>
    ({id,type:'review',title:'Same title',position:{x:0,y:0},prompt:''})) });
function archived() {
  return RunSchema.parse({ id:'attempt-17', nodeId:'source-3', status:'failed', endedAt:5, startedAt:1,
    output:'PRIVATE OUTPUT', steps:[], usage:{promptTokens:0,completionTokens:0,totalTokens:0}, compiledContext:{nodeId:'source-3',rootGoal:'',slices:[],
      totalTokens:0,budgetTokens:5,compiledAt:2}, reviewProofFailure:{ taskId:'task',graphId:'graph',graphCreatedAt:1,
        batchId:'batch-65',approvedRevision:'approval-8',sourceNodeId:'source-3',sourceRunId:'attempt-17',
        reason:'no-command-result',waiting:[{reviewNodeId:'waiting',edgeId:'old-link',bindingRevision:1}] } });
}
const render = (run: Run, g: Graph = graph, idx = 0, isZh = false, key = run.id) =>
  renderToStaticMarkup(createElement(ReviewProofFailureHistory,{graph:g,node:g.nodes[idx]!,runs:{[key]:run},isZh}));

describe('historical missing Verify proof', () => {
  it('presents only archived identities and failure class even after the original edge disappears', () => {
    const run = archived();
    const html = render(run);
    for (const token of ['batch-65','attempt-17','source-3','old-link','verification → proof','not current status or Review runs'])
      expect(html).toContain(token);
    expect(html).not.toMatch(/PRIVATE|<button|<a | open=""/);
    expect(render(run,graph,0,true)).toContain('此次验证未记录验证命令结果');
    expect(render(run,graph,1)).toBe('');
  });
  it('omits an unknown or contradictory attribution rather than using a current pointer, name or another task', () => {
    const run = archived(), r = run.reviewProofFailure!;
    expect(render({...run,reviewProofFailure:undefined})).toBe('');
    expect(render({...run,status:'completed'})).toBe('');
    for (const damaged of [{...r,waiting:null}, {...r,reason:'unknown'}, {...r,unrelated:'private'}, {...r,waiting:[null]}])
      expect(render({...run,reviewProofFailure:damaged as typeof r})).toBe('');
    expect(render({...run,endedAt:Infinity})).toBe('');
    expect(render({...run,verificationPublication:{batchId:r.batchId,approvedRevision:r.approvedRevision,output:'verification'}})).toBe('');
    expect(render({...run,nodeId:'different Verify'})).toBe('');
    expect(render({...run,id:'different run'})).toBe('');
    expect(render(run,graph,0,false,'wrong archive key')).toBe('');
    expect(render(run,{...graph,taskId:'fork'})).toBe('');
    expect(render(run,{...graph,createdAt:90})).toBe('');
    expect(render({...run,reviewProofFailure:{...r,waiting:[...r.waiting,...r.waiting]}})).toBe('');
    expect(render(run,{...graph,nodes:[...graph.nodes,graph.nodes[0]!]})).toBe('');
  });
});
