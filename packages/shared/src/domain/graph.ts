import { z } from 'zod';

export const NodeTypeSchema = z.enum([
  'goal',
  'explore',
  'plan',
  'code',
  'verify',
  'fix',
  'merge',
]);
export type NodeType = z.infer<typeof NodeTypeSchema>;

export const NodeStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'stale',
  'waiting_guard',
]);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const EdgePayloadModeSchema = z.enum([
  'summary',
  'diff',
  'files',
  'error',
  'full',
]);
export type EdgePayloadMode = z.infer<typeof EdgePayloadModeSchema>;

export const GraphStatusSchema = z.enum([
  'idle',
  'running',
  'paused',
  'completed',
  'failed',
]);
export type GraphStatus = z.infer<typeof GraphStatusSchema>;

export const PositionSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type Position = z.infer<typeof PositionSchema>;

export const ContextSliceSchema = z.object({
  edgeId: z.string(),
  sourceNodeId: z.string(),
  sourceTitle: z.string(),
  mode: EdgePayloadModeSchema,
  content: z.string(),
  tokens: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ContextSlice = z.infer<typeof ContextSliceSchema>;

export const CompiledContextSchema = z.object({
  nodeId: z.string(),
  rootGoal: z.string(),
  slices: z.array(ContextSliceSchema),
  totalTokens: z.number().int().nonnegative(),
  budgetTokens: z.number().int().positive(),
  compiledAt: z.number(),
});
export type CompiledContext = z.infer<typeof CompiledContextSchema>;

export const ArtifactFileSchema = z.object({
  path: z.string(),
  lineRange: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  snippet: z.string().optional(),
  role: z.enum(['read', 'modified', 'created', 'deleted']).optional(),
});
export type ArtifactFile = z.infer<typeof ArtifactFileSchema>;

export const TestResultSchema = z.object({
  command: z.string(),
  exitCode: z.number().int(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().optional(),
  output: z.string(),
  errorSummary: z.string().optional(),
});
export type TestResult = z.infer<typeof TestResultSchema>;

export const ArtifactSchema = z.object({
  summary: z.string(),
  decisions: z.array(z.string()).default([]),
  openQuestions: z.array(z.string()).default([]),
  diff: z.string().optional(),
  files: z.array(ArtifactFileSchema).default([]),
  filesChanged: z.number().int().nonnegative().default(0),
  insertions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  testResult: TestResultSchema.optional(),
  gitCheckpoint: z.string().optional(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const RunStepSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string(),
    kind: z.literal('thinking'),
    content: z.string(),
    timestamp: z.number(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('text'),
    content: z.string(),
    timestamp: z.number(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('tool'),
    callId: z.string(),
    tool: z.string(),
    argsSummary: z.string(),
    status: z.enum(['running', 'ok', 'error']),
    durationMs: z.number().int().nonnegative().optional(),
    preview: z.string().optional(),
    timestamp: z.number(),
  }),
]);
export type RunStep = z.infer<typeof RunStepSchema>;

export const TokenUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const RunSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  status: NodeStatusSchema,
  compiledContext: CompiledContextSchema,
  steps: z.array(RunStepSchema),
  output: z.string(),
  artifact: ArtifactSchema.optional(),
  usage: TokenUsageSchema,
  startedAt: z.number(),
  endedAt: z.number().optional(),
});
export type Run = z.infer<typeof RunSchema>;

export const EdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  payloadMode: EdgePayloadModeSchema.default('summary'),
  tokenEstimate: z.number().int().nonnegative().default(0),
  preview: z.string().optional(),
  enabled: z.boolean().default(true),
});
export type GraphEdge = z.infer<typeof EdgeSchema>;

export const NodeConfigSchema = z.object({
  model: z.string().default(''),
  inheritGoal: z.boolean().default(true),
  toolPermissions: z.enum(['read-only', 'workspace-write', 'full']).default('workspace-write'),
  budgetTokens: z.number().int().positive().default(16000),
});
export type NodeConfig = z.infer<typeof NodeConfigSchema>;

export const ActiveToolSchema = z.object({
  callId: z.string(),
  tool: z.string(),
  argsSummary: z.string(),
  startedAt: z.number(),
});
export type ActiveTool = z.infer<typeof ActiveToolSchema>;

export const CompletedToolSchema = z.object({
  callId: z.string(),
  tool: z.string(),
  argsSummary: z.string(),
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  preview: z.string().optional(),
});
export type CompletedTool = z.infer<typeof CompletedToolSchema>;

export const GuardRequestSchema = z.object({
  action: z.string(),
  reason: z.string(),
  requestedAt: z.number(),
});
export type GuardRequest = z.infer<typeof GuardRequestSchema>;

export const NodeSchema = z.object({
  id: z.string(),
  type: NodeTypeSchema,
  title: z.string(),
  prompt: z.string(),
  status: NodeStatusSchema.default('pending'),
  position: PositionSchema,
  userPositioned: z.boolean().optional(),
  config: NodeConfigSchema.default({}),
  latestRunId: z.string().optional(),
  artifact: ArtifactSchema.optional(),
  activeTools: z.array(ActiveToolSchema).default([]),
  completedTools: z.array(CompletedToolSchema).default([]),
  streamPreview: z.string().optional(),
  streamKind: z.enum(['thinking', 'text']).optional(),
  tokensUsed: z.number().int().nonnegative().default(0),
  durationMs: z.number().int().nonnegative().optional(),
  guardRequest: GuardRequestSchema.optional(),
  meta: z
    .object({
      triggerErrorFrom: z.string().optional(),
      branchLabel: z.string().optional(),
      keyFileCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type GraphNode = z.infer<typeof NodeSchema>;

export const GraphSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  title: z.string(),
  repoPath: z.string(),
  rootGoal: z.string(),
  status: GraphStatusSchema.default('idle'),
  nodes: z.array(NodeSchema),
  edges: z.array(EdgeSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Graph = z.infer<typeof GraphSchema>;
