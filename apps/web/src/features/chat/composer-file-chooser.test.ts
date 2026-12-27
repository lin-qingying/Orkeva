import { describe, expect, it, vi } from 'vitest';
import { chooseComposerAttachments, chooseComposerProjectFile } from './RichComposer';

const chooser = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock('../../subsystems/file-chooser', () => ({ chooseFile: chooser.choose }));

describe('composer file chooser calls', () => {
  it('preserves image and general file filters, multi-selection, cap, and provider file bytes', async () => {
    const signal = new AbortController().signal;
    const images = Array.from({ length: 6 }, (_, index) => new File(['fixture'], `image-${index}.png`, { type: 'image/png' }));
    chooser.choose.mockResolvedValueOnce({ status: 'selected', files: images.slice(0, 4) });
    expect(await chooseComposerAttachments(true, null, signal)).toEqual({ status: 'selected', files: images.slice(0, 4) });
    expect(chooser.choose).toHaveBeenLastCalledWith({
      kind: 'open-files', accept: ['image/*'], multiple: true, maxFiles: 4, maxFileBytes: 25 * 1024 * 1024, returnFocus: null,
    }, { signal });
    chooser.choose.mockResolvedValueOnce({ status: 'selected', files: images });
    expect(await chooseComposerAttachments(false, null, signal)).toEqual({ status: 'selected', files: images.slice(0, 6) });
    expect(chooser.choose).toHaveBeenLastCalledWith({
      kind: 'open-files', accept: undefined, multiple: true, maxFiles: 6, maxFileBytes: 25 * 1024 * 1024, returnFocus: null,
    }, { signal });
  });

  it('constrains the system and internal picker to currently available slots', async () => {
    const signal=new AbortController().signal;
    chooser.choose.mockResolvedValueOnce({status:'cancelled'});
    await chooseComposerAttachments(true,null,signal,{image:2,file:0,node:4});
    expect(chooser.choose.mock.lastCall?.[0].maxFiles).toBe(2);
    chooser.choose.mockResolvedValueOnce({status:'cancelled'});
    await chooseComposerAttachments(false,null,signal,{image:1,file:1,node:4});
    expect(chooser.choose.mock.lastCall?.[0].maxFiles).toBe(2);
    const count=chooser.choose.mock.calls.length;
    expect(await chooseComposerAttachments(true,null,signal,{image:0,file:5,node:4})).toEqual({status:'error',reason:'too-many'});
    expect(chooser.choose.mock.calls.length).toBe(count);
  });

  it('returns a count failure instead of silently attaching only some files', async () => {
    chooser.choose.mockResolvedValueOnce({ status: 'error', reason: 'too-many' });
    expect(await chooseComposerAttachments(true, null, new AbortController().signal)).toEqual({
      status: 'error', reason: 'too-many',
    });
  });

  it('comes back cancelled without producing new attachments', async () => {
    const signal = new AbortController().signal;
    chooser.choose.mockResolvedValueOnce({ status: 'cancelled' });
    expect(await chooseComposerAttachments(false, null, signal)).toEqual({ status: 'cancelled' });
  });

  it('routes both a quick @ result and full Browse through project-scoped selection', async () => {
    const signal = new AbortController().signal;
    chooser.choose.mockResolvedValueOnce({ status: 'selected', relativePath: 'verified/reference.md' });
    expect(await chooseComposerProjectFile('registered', null, signal, 'quick/reference.md')).toEqual({
      status: 'selected', relativePath: 'verified/reference.md',
    });
    expect(chooser.choose).toHaveBeenLastCalledWith({
      kind: 'project-file', projectId: 'registered', suggestedRelativePath: 'quick/reference.md', returnFocus: null,
    }, { signal });
    chooser.choose.mockResolvedValueOnce({ status: 'cancelled' });
    expect(await chooseComposerProjectFile('registered', null, signal)).toEqual({ status: 'cancelled' });
    expect(chooser.choose).toHaveBeenLastCalledWith({
      kind: 'project-file', projectId: 'registered', suggestedRelativePath: undefined, returnFocus: null,
    }, { signal });
  });
});
