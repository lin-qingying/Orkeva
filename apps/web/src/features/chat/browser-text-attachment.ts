import { boundedChatText, CHAT_FILE_CONTEXT_CHARS, CHAT_FILE_MAX_BYTES, CHAT_FILE_PREVIEW_CHARS, type ChatAttachment } from '@orkeva/shared';

const TEXT_LIKE_EXT =
  /\.(txt|md|markdown|json|yaml|yml|toml|ini|env|xml|csv|tsv|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|sql|html|css|scss|less|vue|svelte|cj)$/i;

/** Decode only the prefix that can become user-visible text. Streaming decode avoids
 * manufacturing an invalid character when the bounded byte window ends mid-sequence. */
export async function readBrowserTextAttachment(file: File): Promise<ChatAttachment> {
  const mimeType = file.type || 'application/octet-stream';
  if (file.size > CHAT_FILE_MAX_BYTES) throw new Error('File exceeds 25 MiB.');
  const metadata: ChatAttachment = { kind: 'file', label: file.name || 'attachment', value: file.name || 'attachment',
    mimeType, source: { kind: 'browser-file', sizeBytes: file.size } };
  if (!(mimeType.startsWith('text/') || /json|xml/.test(mimeType) || TEXT_LIKE_EXT.test(file.name))) return metadata;
  const blob = file.slice(0, 4 * (CHAT_FILE_PREVIEW_CHARS + 1) + 3);
  const bytes = await blob.arrayBuffer();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: blob.size < file.size }); }
  catch { return metadata; }
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) return metadata;
  const content = boundedChatText(text, CHAT_FILE_PREVIEW_CHARS);
  const previewTruncated = blob.size < file.size || content.length < text.length;
  return { kind: 'file', label: file.name || 'attachment', value: file.name || 'attachment', mimeType, content,
    source: { kind: 'browser-text', sizeBytes: file.size, previewTruncated,
      contextTruncated: previewTruncated || content.length > CHAT_FILE_CONTEXT_CHARS } };
}
