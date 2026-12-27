import { describe, expect, it } from 'vitest';
import { createComposerDrafts } from './composer-draft';
import type { ChatAttachmentKind } from '@orkeva/shared';
const items = (kind: ChatAttachmentKind, n: number) => Array.from({ length: n }, (_, i) => ({ kind, label: kind + i, value: kind + i }));
describe('message attachment capacity', () => {
  it('reserves whole batches across unrelated asynchronous grants and owners, with no partial commits', () => {
    const drafts = createComposerDrafts(), a = drafts.attachmentCapacity('a'), b = drafts.attachmentCapacity('b');
    const first = a.reserve(['file','file','file','file','file'])!;
    expect(a.remaining()).toEqual({ file: 1, image: 4, node: 4 });
    expect(a.reserve(['file','file'])).toBeUndefined();
    expect(b.remaining().file).toBe(6);
    expect(drafts.begin('a')).toBeUndefined();
    const last = a.reserve(['file'])!;
    last.finish(items('file',1));
    first.finish(items('file',5));
    expect(a.pending()).toBe(0);
    expect(drafts.get('a').attachments).toHaveLength(6);
    expect(a.reserve(['file'])).toBeUndefined();
    a.reserve(['image','image','image','image'])!.finish(items('image',4));
    expect(a.reserve(['image'])).toBeUndefined();
    expect(drafts.get('a').attachments).toHaveLength(10);
  });

  it('failed/mismatching batches release capacity without changing earlier accepted items; allows retry', () => {
    const store = createComposerDrafts(), capacity = store.attachmentCapacity('owner');
    capacity.reserve(['file'])!.finish(items('file',1));
    capacity.reserve(['file','file'])!.finish(items('file',1));
    expect(store.get('owner').attachments).toHaveLength(1);
    const failed = capacity.reserve(['image','image','image','image'])!;
    failed.finish();
    expect(capacity.pending()).toBe(0);
    capacity.reserve(['image','image','image','image'])!.finish(items('image',4));
    expect(store.get('owner').attachments).toHaveLength(5);
  });

  it('moves granted but unread attachments with a submitted welcome draft to the exact task capacity', () => {
    const welcome = createComposerDrafts(), task = createComposerDrafts(), a = welcome.attachmentCapacity('welcome');
    welcome.set('welcome','value','draft');
    const submitted = welcome.begin('welcome')!;
    const pending = a.reserve(['file','file','file','file','file','file'])!;
    expect(task.adopt('new', welcome.get('welcome'), 'new', true)).toBe(true);
    welcome.forwardAttachments('welcome', update=>task.set('new','attachments',update), task.attachmentCapacity('new'));
    task.finish('new', submitted, true);
    expect(task.begin('new')).toBeUndefined();
    expect(task.attachmentCapacity('new').reserve(['file'])).toBeUndefined();
    pending.finish(items('file',6));
    expect(task.get('new').attachments).toHaveLength(6);
    expect(welcome.get('welcome').attachments).toHaveLength(0);
    expect(task.begin('new')).toBeDefined();
  });
});
