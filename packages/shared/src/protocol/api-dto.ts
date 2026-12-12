import { z } from 'zod';
import {
  AppSettingsSchema,
  ChatAttachmentSchema,
  ChatMessageSchema,
  EdgePayloadModeSchema,
  GraphSchema,
  NodeTypeSchema,
  ProjectSchema,
  RunSchema,
  TaskSummarySchema,
} from '../domain/index.js';

// Projects
export const CreateProjectRequestSchema = z.object({
  name: z.string().min(1).optional(),
  repoPath: z.string().min(1),
  description: z.string().optional(),
  instructions: z.string().optional(),
  defaultModel: z.string().optional(),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;

export const UpdateProjectRequestSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  instructions: z.string().optional(),
  pinnedFiles: z.array(z.string()).optional(),
  defaultModel: z.string().optional(),
});
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

// Tasks
export const CreateTaskRequestSchema = z.object({
  projectId: z.string().nullable().optional(),
  title: z.string().optional(),
  model: z.string().optional(),
});
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const UpdateTaskRequestSchema = z.object({
  title: z.string().min(1).optional(),
  projectId: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  model: z.string().optional(),
});
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

export const TaskDetailResponseSchema = z.object({
  task: TaskSummarySchema,
  project: ProjectSchema.nullable(),
  messages: z.array(ChatMessageSchema),
  graph: GraphSchema.nullable(),
  runs: z.record(z.string(), RunSchema),
});
export type TaskDetailResponse = z.infer<typeof TaskDetailResponseSchema>;

// Conversational Orchestrator
export const SendChatMessageRequestSchema = z.object({
  content: z.string().min(1),
  model: z.string().optional(),
  attachments: z.array(ChatAttachmentSchema).default([]),
  selectedNodeId: z.string().nullable().optional(),
});
export type SendChatMessageRequest = z.infer<typeof SendChatMessageRequestSchema>;

// Graph & Edges & Nodes
export const UpdateEdgeRequestSchema = z.object({
  payloadMode: EdgePayloadModeSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateEdgeRequest = z.infer<typeof UpdateEdgeRequestSchema>;

export const CreateEdgeRequestSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  payloadMode: EdgePayloadModeSchema.default('summary'),
});
export type CreateEdgeRequest = z.infer<typeof CreateEdgeRequestSchema>;

export const AppendNodeRequestSchema = z.object({
  title: z.string().min(1),
  prompt: z.string().min(1),
  type: NodeTypeSchema.default('code'),
  payloadMode: EdgePayloadModeSchema.default('summary'),
});
export type AppendNodeRequest = z.infer<typeof AppendNodeRequestSchema>;

export const UpdateNodeRequestSchema = z.object({
  title: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  model: z.string().optional(),
});
export type UpdateNodeRequest = z.infer<typeof UpdateNodeRequestSchema>;

export const GuardResponseRequestSchema = z.object({
  approved: z.boolean(),
});
export type GuardResponseRequest = z.infer<typeof GuardResponseRequestSchema>;

// Settings
export const UpdateSettingsRequestSchema = AppSettingsSchema.partial();
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;
