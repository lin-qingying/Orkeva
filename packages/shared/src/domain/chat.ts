import { z } from 'zod';
import { isWorkspacePickerRelativePath } from '../protocol/workspace-picker.js';
import { EdgePayloadModeSchema } from './graph.js';

export const ChatTurnIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
/** Server activity is scoped to a task incarnation and ordered within a
 * server epoch. A null turn explicitly confirms no currently active turn. */
export const ChatActivitySchema = z.object({
  taskId: z.string().min(1), taskCreatedAt: z.number().finite(),
  epoch: ChatTurnIdSchema, revision: z.number().int().nonnegative(),
  turn: z.object({ chatTurnId: ChatTurnIdSchema, phase: z.enum(['running', 'stop-requested']) }).nullable(),
  endedTurnId: ChatTurnIdSchema.nullable(),
});
export type ChatActivity = z.infer<typeof ChatActivitySchema>;

export const CHAT_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const CHAT_FILE_PREVIEW_CHARS = 16000;
export const CHAT_FILE_CONTEXT_CHARS = 8000;

export function boundedChatText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit;
  return text.slice(0, end);
}

export const ChatFileSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('browser-text'), sizeBytes: z.number().int().min(0).max(CHAT_FILE_MAX_BYTES),
    previewTruncated: z.boolean(), contextTruncated: z.boolean() }).strict(),
  z.object({ kind: z.literal('browser-file'), sizeBytes: z.number().int().min(0).max(CHAT_FILE_MAX_BYTES) }).strict(),
  z.object({ kind: z.literal('project-file'), projectId: z.string().min(1), projectCreatedAt: z.number().finite() }).strict(),
]);
export type ChatFileSource = z.infer<typeof ChatFileSourceSchema>;
export function attachmentSourceKey(source?: ChatFileSource) {
  if (!source) return undefined;
  return source.kind === 'browser-text'
    ? JSON.stringify([source.kind, source.sizeBytes, source.previewTruncated, source.contextTruncated])
    : source.kind === 'browser-file' ? JSON.stringify([source.kind, source.sizeBytes])
    : JSON.stringify([source.kind, source.projectId, source.projectCreatedAt]);
}
export const isChatProjectPath = (value: string) =>
  isWorkspacePickerRelativePath(value) && !/^[a-z]:/i.test(value);

export const ChatAttachmentSchema = z.object({
  kind: z.enum(['file', 'node', 'image']),
  label: z.string(),
  value: z.string(),
  assetUrl: z.string().optional(),
  mimeType: z.string().optional(),
  content: z.string().optional(),
  source: ChatFileSourceSchema.optional(),
}).superRefine((item, ctx) => {
  const source = item.source;
  if (!source) return; // Historical inline data remains valid, a name alone grants nothing.
  if (item.kind !== 'file' || (source.kind === 'project-file'
    ? (!isChatProjectPath(item.value) || item.content !== undefined)
    : source.kind === 'browser-file' ? item.content !== undefined
    : (item.content === undefined || item.content.length > CHAT_FILE_PREVIEW_CHARS ||
      source.contextTruncated !== (source.previewTruncated || item.content.length > CHAT_FILE_CONTEXT_CHARS)))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid chat file source.' });
  }
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

export const CHAT_ATTACHMENT_LIMITS = { file: 6, image: 4, node: 4 } as const;
export type ChatAttachmentKind = ChatAttachment['kind'];
export function attachmentCounts(items: readonly Pick<ChatAttachment, 'kind'>[]) {
  const counts = { file: 0, image: 0, node: 0 };
  for (const item of items) counts[item.kind]++;
  return counts;
}
export function attachmentLimitViolation(items: readonly Pick<ChatAttachment, 'kind'>[]): ChatAttachmentKind | undefined {
  const counts = attachmentCounts(items);
  return (Object.keys(CHAT_ATTACHMENT_LIMITS) as ChatAttachmentKind[]).find(kind => counts[kind] > CHAT_ATTACHMENT_LIMITS[kind]);
}
export const ChatSubmitAttachmentsSchema = z.array(ChatAttachmentSchema).superRefine((items, ctx) => {
  const kind = attachmentLimitViolation(items);
  if (kind) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `At most ${CHAT_ATTACHMENT_LIMITS[kind]} ${kind} attachments per message.` });
});

/** A client-chosen, opaque submission identity is scoped to the ordinary
 * user/assistant turn, not to a history replacement or edit. */
export function ordinaryChatMessageId(submissionId: string, role: 'user' | 'assistant'): string {
  return 'msg_send_' + submissionId + '_' + role;
}

export function equalChatAttachments(a: readonly ChatAttachment[], b: readonly ChatAttachment[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index];
    return !!other && item.kind === other.kind && item.label === other.label && item.value === other.value &&
      item.assetUrl === other.assetUrl && item.mimeType === other.mimeType && item.content === other.content &&
      attachmentSourceKey(item.source) === attachmentSourceKey(other.source);
  });
}

export const ChatToolStepSchema = z.object({
  callId: z.string(),
  tool: z.string(),
  argsSummary: z.string(),
  status: z.enum(['running', 'ok', 'error']),
  durationMs: z.number().int().nonnegative().optional(),
  preview: z.string().optional(),
  timestamp: z.number(),
});
export type ChatToolStep = z.infer<typeof ChatToolStepSchema>;

export const ChatActionCardSchema = z.object({
  id: z.string(),
  kind: z.enum([
    'graph_planned',
    'edge_updated',
    'edge_deleted',
    'node_forked',
    'node_added',
    'node_rerun',
    'graph_paused',
    'graph_resumed',
    'analysis',
  ]),
  title: z.string(),
  detail: z.string(),
  targetNodeIds: z.array(z.string()).default([]),
  targetEdgeIds: z.array(z.string()).default([]),
  payloadMode: EdgePayloadModeSchema.optional(),
});
export type ChatActionCard = z.infer<typeof ChatActionCardSchema>;

export const ChatMessageUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
});
export type ChatMessageUsage = z.infer<typeof ChatMessageUsageSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  thinking: z.string().optional(),
  thinkingDurationMs: z.number().int().nonnegative().optional(),
  toolSteps: z.array(ChatToolStepSchema).default([]),
  durationMs: z.number().int().nonnegative().optional(),
  usage: ChatMessageUsageSchema.optional(),
  eventKind: z.enum(['message', 'orchestration']).optional(),
  /** A genuine partial assistant reply retained after explicit cancellation. */
  completion: z.literal('cancelled').optional(),
  attachments: z.array(ChatAttachmentSchema).default([]),
  actionCards: z.array(ChatActionCardSchema).default([]),
  model: z.string().optional(),
  /** Durable request fingerprint on ordinary user messages with a client submission ID. */
  submissionFingerprint: z.string().optional(),
  createdAt: z.number(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatHistorySnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  messages: z.array(ChatMessageSchema),
});
export type ChatHistorySnapshot = z.infer<typeof ChatHistorySnapshotSchema>;
