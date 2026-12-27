import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { duplicateFileBadge } from './attachment-display';
import type { DraftAttachment } from './composer-draft';
import { DraftAttachmentChip, draftAttachmentPreview } from './DraftAttachmentChip';

const file: DraftAttachment = { kind: 'file', value: 'notes/readme.txt', label: 'readme.txt' };
describe('draft attachment actions', () => {
  it('previews only the current repository reference or already-granted text bytes, including empty text', () => {
    const scoped = { ...file, source: {kind:'project-file' as const, projectId:'project-a', projectCreatedAt: 6} };
    expect(draftAttachmentPreview(scoped, 'project-a', 6)).toEqual({ projectId: 'project-a', projectCreatedAt: 6, path: file.value });
    expect(draftAttachmentPreview(scoped, 'project-b')).toBeNull();
    expect(draftAttachmentPreview(scoped, undefined)).toBeNull();
    expect(draftAttachmentPreview({ ...scoped, content: 'irrelevant' }, 'project-b')).toBeNull();
    expect(draftAttachmentPreview(file, 'project-a')).toBeNull();
    expect(draftAttachmentPreview({ ...file, content: '' }, undefined)).toEqual({ projectId: '', path: file.label, content: '' });
    expect(draftAttachmentPreview({ ...file, content: 'available' }, 'project-a')).toEqual({
      projectId: 'project-a', path: file.label, content: 'available',
    });
    expect(draftAttachmentPreview({ ...file, kind: 'node', content: 'available' }, 'project-a')).toBeNull();
  });

  it('uses one-based attachment slots, independent of file order and non-file entries', () => {
    const project: DraftAttachment = { ...file, source: {kind:'project-file', projectId:'source-private', projectCreatedAt:9} };
    const local: DraftAttachment = { ...file, content:'private payload', source: {kind:'browser-text',sizeBytes:15,previewTruncated:false,contextTruncated:false} };
    const group: DraftAttachment[] = [{kind:'node',value:'n1',label:'node'}, project, local];
    expect(duplicateFileBadge(project, group, 1, false)).toBe('#2 Project file');
    expect(duplicateFileBadge(local, group, 2, true)).toBe('#3 本地文件');
    expect(duplicateFileBadge(project, [project], 0, true)).toBeNull();
    const html = renderToStaticMarkup(<DraftAttachmentChip attachment={local} siblings={group} index={2}
      removeLabel="Remove attachment: readme.txt" onRemove={vi.fn()} onPreview={vi.fn()} />);
    expect(html).toContain('aria-label="readme.txt · #3 Local file"');
    expect(html).toContain('data-tooltip-content="Remove attachment: readme.txt · #3 Local file"');
    expect(html).not.toContain('source-private');
    expect(html).not.toContain('private payload');
  });
  it.each([true, false])('exposes a removable chip with truthful preview action (%s)', available => {
    const markup = renderToStaticMarkup(<DraftAttachmentChip
      attachment={available ? { ...file, content: 'already granted' } : file} projectId="project-a"
      removeLabel="Remove file" onRemove={vi.fn()} onPreview={vi.fn()} />);
    expect((markup.match(/<button/g) ?? [])).toHaveLength(available ? 2 : 1);
    expect(markup).toContain('data-tooltip-content="Remove file"');
    expect(markup.includes('data-tooltip-content="readme.txt"')).toBe(available);
    expect(markup.includes('aria-haspopup="dialog"')).toBe(available);
    expect(markup).not.toContain('already granted'); // do not expose inline payload in the chip DOM
  });
});
