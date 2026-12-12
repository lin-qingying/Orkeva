import { z } from 'zod';
import { EdgePayloadModeSchema } from './graph.js';

export const ChatAttachmentSchema = z.object({
  kind: z.enum(['file', 'node']),
  label: z.string(),
  value: z.string(),
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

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

export const ChatMessageSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  attachments: z.array(ChatAttachmentSchema).default([]),
  actionCards: z.array(ChatActionCardSchema).default([]),
  model: z.string().optional(),
  createdAt: z.number(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
