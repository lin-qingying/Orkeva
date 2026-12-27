import { describe, it, expect } from 'vitest';
import type { OrdinaryRetry } from './ordinary-send';
import { createComposerDrafts, draftForTask, payloadAttachments, taskComposerOwner } from './composer-draft';

describe('composer draft ownership', () => {
  const a = taskComposerOwner({ id: 'same', createdAt: 1 });
  const b = taskComposerOwner({ id: 'different', createdAt: 2 });
  it('retains a task draft across remounts but separates different task instances', () => {
    const store = createComposerDrafts();
    store.set(a, 'value', 'draft A');
    store.set(a, 'reasoningEffort', 'high');
    expect(store.get(b).value).toBe('');
    expect(store.get(taskComposerOwner({ id: 'same', createdAt: 9 })).value).toBe('');
    expect(store.get(taskComposerOwner({ id: 'same', createdAt: 1 }))).toMatchObject({ value: 'draft A', reasoningEffort: 'high' });
  });
  it('does not clear a refused submission or a newer edit with the same spelling', () => {
    const store = createComposerDrafts();
    store.set(a, 'value', 'draft A');
    const original = store.begin(a)!;
    expect(store.begin(a)).toBeUndefined();
    expect(store.begin(b)).toBeDefined();
    store.finish(a, original, false);
    expect(store.get(a)).toMatchObject({ value: 'draft A', pending: false });
    const submitted = store.begin(a)!;
    store.set(a, 'value', 'changed');
    store.set(a, 'value', 'draft A');
    store.finish(a, submitted, true);
    expect(store.get(a).value).toBe('draft A');
    const next = store.begin(a)!;
    store.finish(a, next, true);
    expect(store.get(a).value).toBe('');
  });
  it('clears only accepted attachment identities, never a newly attached equivalent', () => {
    const store = createComposerDrafts();
    const first = { kind: 'file' as const, label: 'test.txt', value: 'test.txt', mimeType: 'text/plain', content: 'inert' };
    store.set(a, 'attachments', [first]);
    const submitted = store.begin(a)!;
    const later = { ...first };
    store.set(a, 'attachments', [first, later]);
    store.finish(a, submitted, true);
    expect(store.get(a).attachments).toEqual([later]);
    expect(store.get(a).attachments[0]).toBe(later);
  });
  it('a project move preserves ordinary text, model, effort and local/task bytes but retires old relative paths', () => {
    const store = createComposerDrafts();
    const relative = { kind: 'file' as const, label: 'a.txt', value: 'a.txt', source: {kind: 'project-file' as const, projectId: 'project-a', projectCreatedAt: 2} };
    const local = { kind: 'file' as const, label: 'import.txt', value: 'import.txt', mimeType: 'text/plain', content: 'local' };
    const asset = { kind: 'image' as const, label: 'image', value: 'asset', assetUrl: '/api/assets/same/image' };
    store.set(a, 'value', 'Keep text');
    store.set(a, 'pickedModel', { scope: 'task:same', value: 'fixture/explicit' });
    store.set(a, 'reasoningEffort', 'high');
    store.set(a, 'attachments', [relative, local, asset]);
    expect(store.reconcileProject(a, 'project-b')).toBe(true);
    expect(store.reconcileProject(a, 'project-b')).toBe(false);
    expect(store.get(a)).toMatchObject({ value: 'Keep text', pickedModel: { value: 'fixture/explicit' }, reasoningEffort: 'high', attachments: [local, asset] });
    expect(payloadAttachments([relative])).toEqual([relative]);
  });
  it('deliberately hands a welcome draft to one exact new task and holds later edits across the initial request', () => {
    const welcome = createComposerDrafts(), tasks = createComposerDrafts();
    welcome.set('welcome','value','Original submitted');
    welcome.set('welcome','pickedModel',{scope:'project:alpha',value:'fixture/model'});
    const originalFile = {kind:'file' as const,label:'original',value:'original',mimeType:'text/plain',content:'old'};
    welcome.set('welcome','attachments',[originalFile]);
    const first = welcome.begin('welcome')!;
    const laterFile = {kind:'file' as const,label:'later',value:'later',mimeType:'text/plain',content:'new'};
    welcome.set('welcome','value','Newer draft');
    welcome.set('welcome','attachments',[originalFile,laterFile]);
    expect(tasks.adopt(a,welcome.get('welcome'),'same',true)).toBe(true);
    expect(tasks.adopt(a,first,'same',true)).toBe(false);
    expect(tasks.get(a)).toMatchObject({value:'Newer draft',pending:true,pickedModel:{scope:'task:same',value:'fixture/model'}});
    expect(tasks.begin(a)).toBeUndefined();
    const original = draftForTask(first,'same');
    tasks.finish(a,original,false,'unconfirmed');
    const state = tasks.get(a);
    expect(state).toMatchObject({value:'Newer draft',pending:false,retained:[{kind:'unconfirmed',value:'Original submitted',attachments:[originalFile]}]});
    expect(tasks.restore(a,state.retained[0]!.id)).toBe(true);
    expect(tasks.get(a)).toMatchObject({value:'Original submitted',retained:[{kind:'retained',value:'Newer draft'}]});
    const retry = tasks.begin(a)!;
    tasks.finish(a,retry,true);
    expect(tasks.get(a)).toMatchObject({value:'',retained:[{kind:'retained',value:'Newer draft',attachments:[laterFile]}]});
    tasks.restore(a,tasks.get(a).retained[0]!.id);
    expect(tasks.get(a)).toMatchObject({value:'Newer draft',attachments:[laterFile],retained:[]});
  });
  it('stale created task keeps its submitted snapshot, but pending local files of deliberate transfer follow the owner', () => {
    const welcome = createComposerDrafts(), tasks = createComposerDrafts();
    welcome.set('welcome','value','Before');
    const submitted = welcome.begin('welcome')!;
    welcome.set('welcome','value','Later');
    tasks.adopt(a,submitted,'same',false);
    expect(tasks.get(a)).toMatchObject({value:'Before',pending:false});
    tasks.adopt(b,welcome.get('welcome'),'different',true);
    welcome.forwardAttachments('welcome',update => tasks.set(b,'attachments',update), tasks.attachmentCapacity(b));
    const file = {kind:'file' as const,label:'late',value:'late',mimeType:'text/plain'};
    welcome.set('welcome','attachments',prev => [...prev,file]);
    expect(tasks.get(a).attachments).toEqual([]);
    expect(tasks.get(b).attachments).toEqual([file]);
  });

});

describe('ordinary unconfirmed submission recovery', () => {
  const owner = taskComposerOwner({ id: 'same', createdAt: 1 });
  const retry: OrdinaryRetry = { taskId: 'same', createdAt: 1, projectId: 'project',
    wire: { submissionId: 'a'.repeat(32), expectedTaskCreatedAt: 1, content: 'Same text', attachments: [] } };
  it('keeps recovery only with its actual unchanged draft, not another same-spelling edit', () => {
    const store = createComposerDrafts();
    store.set(owner,'value','Same text');
    const first = store.begin(owner)!;
    store.finish(owner,first,false,'unconfirmed',retry);
    expect(store.get(owner).retry).toBe(retry);
    store.set(owner,'value','Changed');
    store.set(owner,'value','Same text');
    expect(store.get(owner).retry).toBeUndefined();
    expect(store.get(owner).retained[0]?.retry).toBe(retry);
    const newIntent=store.begin(owner)!;
    store.finish(owner,newIntent,true);
    expect(store.get(owner).retained[0]?.retry).toBe(retry);
    store.restore(owner,store.get(owner).retained[0]!.id);
    expect(store.get(owner).retry).toBe(retry);
    const explicitRecovery=store.begin(owner)!;
    store.finish(owner,explicitRecovery,true);
    expect(store.get(owner).retry).toBeUndefined();
    expect(store.get(owner).retained).toHaveLength(0);
  });
  it('an edit and revert while pending is a newer independent intent', () => {
    const store = createComposerDrafts();
    store.set(owner,'value','Same text');const first=store.begin(owner)!;
    store.set(owner,'value','Changed');store.set(owner,'value','Same text');
    store.finish(owner,first,false,'unconfirmed',retry);
    expect(store.get(owner).retry).toBeUndefined();
    expect(store.get(owner).retained[0]?.retry).toBe(retry);
  });
});
