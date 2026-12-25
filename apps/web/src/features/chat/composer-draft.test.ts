import { describe, it, expect } from 'vitest';
import { createComposerDrafts, payloadAttachments, taskComposerOwner } from './composer-draft';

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
    const relative = { kind: 'file' as const, label: 'a.txt', value: 'a.txt', draftProjectId: 'project-a' };
    const local = { kind: 'file' as const, label: 'import.txt', value: 'import.txt', mimeType: 'text/plain', content: 'local' };
    const asset = { kind: 'image' as const, label: 'image', value: 'asset', assetUrl: '/api/assets/same/image' };
    store.set(a, 'value', 'Keep text');
    store.set(a, 'pickedModel', { scope: 'task:same', value: 'fixture/explicit' });
    store.set(a, 'reasoningEffort', 'high');
    store.set(a, 'attachments', [relative, local, asset]);
    expect(store.reconcileProject(a, 'project-b')).toBe(true);
    expect(store.reconcileProject(a, 'project-b')).toBe(false);
    expect(store.get(a)).toMatchObject({ value: 'Keep text', pickedModel: { value: 'fixture/explicit' }, reasoningEffort: 'high', attachments: [local, asset] });
    expect(payloadAttachments([relative])).toEqual([{kind:'file', label:'a.txt',value:'a.txt'}]);
  });
});
