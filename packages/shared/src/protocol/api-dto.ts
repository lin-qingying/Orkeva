import { DatabaseExecutionExpectationSchema } from '../domain/database-observation.js';
import { z } from 'zod';
import {
  AppSettingsPatchSchema,
  ArtifactEntitySchema,
  ChatSubmitAttachmentsSchema,
  ChatMessageSchema,
  ChatActivitySchema, ChatTurnIdSchema,
  DecisionStateSchema,
  EdgeKindSchema,
  EdgePayloadModeSchema,
  GraphSchema,
  NodeKindSchema,
  NodeTypeSchema,
  PlacementHintSchema,
  PositionSchema,
  ProjectSchema,
  RunSchema,
  ReviewProofPortSchema, ReviewSuccessGateSchema,
  TaskSummarySchema,
  ToolNodeConfigSchema,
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

/** Registration may discover an existing directory, not create or update a project.
 * The resolved path preserves the selected registration spelling. Physical
 * directory identities remain private to the server. */
export const ProjectRegistrationResponseSchema = z.object({
  disposition: z.enum(['created', 'existing']),
  requestedPath: z.string().min(1),
  resolvedPath: z.string().min(1),
  project: ProjectSchema,
});
export type ProjectRegistrationResponse = z.infer<typeof ProjectRegistrationResponseSchema>;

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
  chatRevision: z.number().int().nonnegative(),
  graph: GraphSchema.nullable(),
  runs: z.record(z.string(), RunSchema),
  /** Older local fixtures/hosts may omit activity, which is unknown, not idle. */
  chatActivity: ChatActivitySchema.optional(),
});
export type TaskDetailResponse = z.infer<typeof TaskDetailResponseSchema>;

// Conversational Orchestrator
export const CHAT_TASK_INSTANCE_CHANGED = 'task_instance_changed' as const;
export const CHAT_TURN_CANCELLED = 'chat_turn_cancelled' as const;
export const AbortChatMessageRequestSchema = z.object({
  expectedTaskCreatedAt: z.number().finite(),
  chatTurnId: ChatTurnIdSchema,
}).strict();
export type AbortChatMessageRequest = z.infer<typeof AbortChatMessageRequestSchema>;
/** A request was accepted by this exact active turn, not a claim that generation ended. */
export const AbortChatMessageReceiptSchema = z.object({
  ok: z.literal(true), status: z.literal('requested'), taskId: z.string().min(1),
  taskCreatedAt: z.number().finite(), chatTurnId: ChatTurnIdSchema,
});
export type AbortChatMessageReceipt = z.infer<typeof AbortChatMessageReceiptSchema>;
export const SendChatMessageRequestSchema = z.object({
  content: z.string().trim().min(1),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  executionMode: z.enum(['autopilot', 'plan_first']).optional(),
  modeHint: z.enum(['explore', 'image_gen', 'write', 'review']).optional(),
  attachments: ChatSubmitAttachmentsSchema.default([]),
  selectedNodeId: z.string().nullable().optional(),
  /** Prepare a replacement from this user message without removing earlier versions. */
  replaceFromMessageId: z.string().optional(),
  /** The history revision the user saw. Required for edits and regeneration. */
  expectedChatRevision: z.number().int().nonnegative().optional(),
  /** The task instance whose draft/history authorized this request; legacy clients may omit it. */
  expectedTaskCreatedAt: z.number().finite().optional(),
  /** Opaque random 128-bit identity for one ordinary send; edits use their own revision contract. */
  submissionId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  /** One transport attempt; unlike submissionId, a deliberate retry gets a new turn ID. */
  chatTurnId: ChatTurnIdSchema.optional(),
});
export type SendChatMessageRequest = z.infer<typeof SendChatMessageRequestSchema>;

export const RegenerateChatMessageRequestSchema = SendChatMessageRequestSchema.pick({
  model: true,
  reasoningEffort: true,
  executionMode: true,
  expectedChatRevision: true,
  expectedTaskCreatedAt: true,
  chatTurnId: true,
}).required({ expectedChatRevision: true });
export type RegenerateChatMessageRequest = z.infer<typeof RegenerateChatMessageRequestSchema>;

// Graph & Edges & Nodes
export const SetReviewDocumentInputRequestSchema = z.object({
  graphId: z.string().min(1),
  graphCreatedAt: z.number(),
  expectedBindingRevision: z.number().int().nonnegative(),
  proof: ReviewProofPortSchema.nullable().optional(),
  waitFor: ReviewSuccessGateSchema.nullable().optional(),
  binding: z.object({
    edgeId: z.string().min(1),
    sourceNodeId: z.string().min(1),
    revisionId: z.string().min(1),
    revisionVersion: z.number().int().positive(),
    materialIdentity: z.string().regex(/^[0-9a-f]{64}$/u),
  }).strict().nullable(),
}).strict();
export type SetReviewDocumentInputRequest = z.infer<typeof SetReviewDocumentInputRequestSchema>;

export const UpdateEdgeRequestSchema = z.object({
  edgeKind: EdgeKindSchema.optional(),
  payloadMode: EdgePayloadModeSchema.optional(),
  label: z.string().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateEdgeRequest = z.infer<typeof UpdateEdgeRequestSchema>;

export const CreateEdgeRequestSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  edgeKind: EdgeKindSchema.default('context'),
  payloadMode: EdgePayloadModeSchema.default('summary'),
  label: z.string().optional(),
  enabled: z.boolean().optional(),
  expectedGraph: z.object({ graphId: z.string().min(1), graphCreatedAt: z.number().finite() }).optional(),
});
export type CreateEdgeRequest = z.infer<typeof CreateEdgeRequestSchema>;

export const LockedReviewEdgeUndoRequestSchema = z.object({ token: z.string().uuid() }).strict();

export const AppendNodeRequestSchema = z.object({
  expectedBrowserObservationId: z.string().uuid().optional(),
  title: z.string().min(1),
  prompt: z.string().default(''),
  type: NodeTypeSchema.default('code'),
  nodeKind: NodeKindSchema.optional(),
  edgeKind: EdgeKindSchema.default('context'),
  payloadMode: EdgePayloadModeSchema.default('summary'),
  placementHint: PlacementHintSchema.optional(),
  artifactEntity: ArtifactEntitySchema.optional(),
  toolConfig: ToolNodeConfigSchema.optional(),
  decisionState: DecisionStateSchema.optional(),
  autoRun: z.boolean().default(true),
});
export type AppendNodeRequest = z.infer<typeof AppendNodeRequestSchema>;

export const CreateNodeRequestSchema = z.object({
  title: z.string().min(1),
  prompt: z.string().default(''),
  type: NodeTypeSchema.default('code'),
  nodeKind: NodeKindSchema.optional(),
  position: PositionSchema.optional(),
  placementHint: PlacementHintSchema.optional(),
  artifactEntity: ArtifactEntitySchema.optional(),
  toolConfig: ToolNodeConfigSchema.optional(),
  decisionState: DecisionStateSchema.optional(),
  groupSize: z.object({ width: z.number(), height: z.number() }).optional(),
  autoRun: z.boolean().default(false),
});
export type CreateNodeRequest = z.infer<typeof CreateNodeRequestSchema>;

export const UpdateNodePositionsRequestSchema = z.object({
  positions: z.array(
    z.object({
      nodeId: z.string().min(1),
      x: z.number(),
      y: z.number(),
      userPositioned: z.boolean().optional(),
    }),
  ),
});
export type UpdateNodePositionsRequest = z.infer<typeof UpdateNodePositionsRequestSchema>;

export const UpdateNodeRequestSchema = z.object({
  title: z.string().min(1).optional(),
  prompt: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  modelLockedByUser: z.boolean().optional(),
  budgetTokens: z.number().int().min(2000).max(200000).optional(),
  toolPermissions: z.enum(['read-only', 'workspace-write', 'full']).optional(),
  inheritGoal: z.boolean().optional(),
  position: PositionSchema.optional(),
  userPositioned: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  artifactEntity: ArtifactEntitySchema.optional(),
  toolConfig: ToolNodeConfigSchema.optional(),
  expectedDatabase: DatabaseExecutionExpectationSchema.optional(),
  decisionState: DecisionStateSchema.optional(),
  groupSize: z.object({ width: z.number(), height: z.number() }).optional(),
});
export type UpdateNodeRequest = z.infer<typeof UpdateNodeRequestSchema>;

export const EditArtifactContentRequestSchema = z.object({
  content: z.string(),
  summary: z.string().optional(),
});
export type EditArtifactContentRequest = z.infer<typeof EditArtifactContentRequestSchema>;

export const SwitchArtifactRevisionRequestSchema = z.object({
  version: z.number().int().positive(),
});
export type SwitchArtifactRevisionRequest = z.infer<typeof SwitchArtifactRevisionRequestSchema>;

export const ResolveDecisionRequestSchema = z.object({
  selectedOptionId: z.string().optional(),
  customAnswer: z.string().optional(),
});
export type ResolveDecisionRequest = z.infer<typeof ResolveDecisionRequestSchema>;

export const GuardResponseRequestSchema = z.object({
  requestId: z.string().min(1),
  approved: z.boolean(),
});
export type GuardResponseRequest = z.infer<typeof GuardResponseRequestSchema>;

// Settings
export const UpdateSettingsRequestSchema = AppSettingsPatchSchema;
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;
