import { describe, expect, it } from 'vitest';
import { boundedChatText, ChatAttachmentSchema, equalChatAttachments } from '@orkeva/shared';
import { readBrowserTextAttachment } from './browser-text-attachment';

describe('browser-granted attachments', () => {
  it('retains only the decoded prefix, its source and meaningful truncation for a large UTF-8 file', async () => {
    const text = '界'.repeat(15999) + '🌱' + 'x'.repeat(140000);
    const file = new File([text], 'note.txt', {type:'text/plain'});
    const item = await readBrowserTextAttachment(file);
    expect(ChatAttachmentSchema.parse(item)).toEqual(item);
    expect(item.content).toBe('界'.repeat(15999));
    expect(item.source).toEqual({kind:'browser-text', sizeBytes:file.size, previewTruncated:true, contextTruncated:true});
    expect(boundedChatText('a'.repeat(7999) + '🌱x', 8000)).toBe('a'.repeat(7999));
  });
  it('keeps empty/whitespace text, distinguishes context-only truncation, and names unreadable files without turning them into paths', async () => {
    for (const text of ['', '  ', 'a'.repeat(8001)]) {
      const item = await readBrowserTextAttachment(new File([text], 'readme.txt'));
      expect(item).toMatchObject({content:text, source:{kind:'browser-text', previewTruncated:false, contextTruncated:text.length > 8000}});
    }
    for (const file of [new File([Uint8Array.of(0,1,2)], 'data.bin'), new File([Uint8Array.of(0xff)], 'note.txt')]) {
      const item = await readBrowserTextAttachment(file);
      expect(item).toMatchObject({source:{kind:'browser-file', sizeBytes:file.size}});
      expect(item.content).toBeUndefined();
    }
  });
  it('never treats different project registrations as the same submission, and rejects contradictory sources', () => {
    const a = ChatAttachmentSchema.parse({kind:'file',label:'a.md',value:'a.md',source:{kind:'project-file',projectId:'a',projectCreatedAt:1}});
    const b = ChatAttachmentSchema.parse({...a,source:{...a.source,projectCreatedAt:2}});
    expect(equalChatAttachments([a],[b])).toBe(false);
    for (const bad of [{...a, content:''},{...a,kind:'node'},{...a,value:'/unscoped'},
      {...a,source:{kind:'browser-text',sizeBytes:0,previewTruncated:false,contextTruncated:false}}])
      expect(ChatAttachmentSchema.safeParse(bad).success).toBe(false);
  });
});
