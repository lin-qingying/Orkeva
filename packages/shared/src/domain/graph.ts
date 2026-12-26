import { z } from 'zod';
import { BrowserObservationSchema } from './browser-observation.js';
import { DatabaseObservationSchema } from './database-observation.js';
import { BrowserViewportSchema } from './browser-viewport.js';
import { AutoFileReadOriginsSchema, NodeInputManifestSchema, VerifySuccessReceiptSchema } from './input-manifest.js';

export const NodeTypeSchema = z.enum([
  'goal',
  'explore',
  'plan',
  'decision',
  'code',
  'test',
  'shell',
  'docs',
  'verify',
  'review',
  'fix',
  'merge',
  'external',
  // Universal full-workflow & live tool types
  'write',
  'image_gen',
  'video_gen',
  'audio_gen',
  'artifact',
  'tool',
  'group',
]);
export type NodeType = z.infer<typeof NodeTypeSchema>;

export const NodeKindSchema = z.enum(['process', 'artifact', 'tool', 'decision', 'group']);
export type NodeKind = z.infer<typeof NodeKindSchema>;

export const ArtifactEntityKindSchema = z.enum([
  'document',
  'image',
  'video',
  'audio',
  'code_diff',
  'structured',
  'file',
]);
export type ArtifactEntityKind = z.infer<typeof ArtifactEntityKindSchema>;

export const ToolNodeKindSchema = z.enum([
  'terminal',
  'browser',
  'http_client',
  'database',
  'live_preview',
]);
export type ToolNodeKind = z.infer<typeof ToolNodeKindSchema>;

export const EdgeKindSchema = z.enum(['context', 'produces', 'derives', 'feedback']);
export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const PlacementHintSchema = z.enum([
  'flow',
  'satellite',
  'parallel',
  'converge',
  'sidecar',
]);
export type PlacementHint = z.infer<typeof PlacementHintSchema>;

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
  'planning',
  'running',
  'paused',
  'blocked',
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

export const ReviewProofPortSchema = z.object({
  edgeId: z.string().min(1), sourceNodeId: z.string().min(1),
  output: z.literal('verification'), port: z.literal('proof'),
}).strict();
export type ReviewProofPort = z.infer<typeof ReviewProofPortSchema>;

export const ReviewSuccessGateSchema = z.object({
  edgeId: z.string().min(1), sourceNodeId: z.string().min(1), condition: z.literal('success'),
}).strict();
export type ReviewSuccessGate = z.infer<typeof ReviewSuccessGateSchema>;
export const ReviewDocumentInputSchema = z.object({
  contract: z.literal('review-document-revision-v1'),
  port: z.literal('required-document'),
  proof: ReviewProofPortSchema.optional(),
  waitFor: ReviewSuccessGateSchema.optional(),
  edgeId: z.string().min(1),
  sourceNodeId: z.string().min(1),
  revisionId: z.string().min(1),
  revisionVersion: z.number().int().positive(),
  // Server-derived from the exact revision body and scoped locator, not the active document.
  materialIdentity: z.string().regex(/^[0-9a-f]{64}$/u),
}).strict();
export type ReviewDocumentInput = z.infer<typeof ReviewDocumentInputSchema>;

export const reviewVerifyDependency = (input?: ReviewDocumentInput) => input?.proof ?? input?.waitFor;

export const ReviewDocumentIssueSchema = z.enum([
  'unsupported-target', 'connection-changed', 'source-unavailable', 'revision-unavailable',
  'proof-connection-changed', 'proof-not-produced', 'proof-budget-insufficient', 'wait-not-released', 'wait-connection-changed',
  'body-unrecorded', 'material-changed', 'verification-unavailable', 'budget-insufficient', 'adapter-input-overridden', 'model-unavailable',
]);
export type ReviewDocumentIssue = z.infer<typeof ReviewDocumentIssueSchema>;

export const CompiledContextSchema = z.object({
  nodeId: z.string(),
  rootGoal: z.string(),
  slices: z.array(ContextSliceSchema),
  totalTokens: z.number().int().nonnegative(),
  budgetTokens: z.number().int().positive(),
  compiledAt: z.number(),
  reviewDocumentIssue: ReviewDocumentIssueSchema.optional(),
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

// ============================================================================
// First-Class Artifact Entity, Decision & Live Tool Node Payloads
// ============================================================================

export const ArtifactRevisionSchema = z.object({
  id: z.string(),
  version: z.number().int().positive(),
  createdAt: z.number(),
  editedBy: z.enum(['ai', 'user']).default('ai'),
  summary: z.string().optional(),
  content: z.string().optional(),
  assetUrl: z.string().optional(),
  mimeType: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSec: z.number().nonnegative().optional(),
  prompt: z.string().optional(),
  modelUsed: z.string().optional(),
});
export type ArtifactRevision = z.infer<typeof ArtifactRevisionSchema>;

export const NodeProvenanceSchema = z.object({
  sourceNodeId: z.string().optional(),
  prompt: z.string().optional(),
  modelUsed: z.string().optional(),
  reasoningEffort: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  tokensUsed: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  createdAt: z.number().optional(),
});
export type NodeProvenance = z.infer<typeof NodeProvenanceSchema>;

export const ArtifactEntitySchema = z.object({
  kind: ArtifactEntityKindSchema,
  content: z.string().optional(),
  assetUrl: z.string().optional(),
  mimeType: z.string().optional(),
  fileName: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSec: z.number().nonnegative().optional(),
  revisions: z.array(ArtifactRevisionSchema).default([]),
  activeVersion: z.number().int().positive().default(1),
  provenance: NodeProvenanceSchema.optional(),
});
export type ArtifactEntity = z.infer<typeof ArtifactEntitySchema>;

export const DecisionOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  recommended: z.boolean().optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const DecisionStateSchema = z.object({
  question: z.string(),
  options: z.array(DecisionOptionSchema).default([]),
  allowCustom: z.boolean().default(true),
  selectedOptionId: z.string().optional(),
  customAnswer: z.string().optional(),
  decidedAt: z.number().optional(),
});
export type DecisionState = z.infer<typeof DecisionStateSchema>;

export const ToolNodeConfigSchema = z.object({
  toolKind: ToolNodeKindSchema,
  // terminal
  command: z.string().optional(),
  cwd: z.string().optional(),
  // browser
  url: z.string().optional(),
  viewport: BrowserViewportSchema.optional(),
  // http_client
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
  // database
  dbPath: z.string().optional(),
  sql: z.string().optional(),
  // live_preview
  previewCode: z.string().optional(),
  previewFormat: z.enum(['html', 'svg', 'mermaid']).optional(),
});
export type ToolNodeConfig = z.infer<typeof ToolNodeConfigSchema>;

export const ToolNodeSnapshotSchema = z.object({
  status: z.enum(['idle', 'running', 'ok', 'error']).default('idle'),
  sessionId: z.string().optional(),
  exitCode: z.number().int().optional(),
  ports: z.array(z.number().int().positive()).default([]),
  logTail: z.array(z.string()).default([]),
  browserObservation: BrowserObservationSchema.optional(),
  databaseObservation: DatabaseObservationSchema.optional(),
  screenshotUrl: z.string().optional(),
  pageTitle: z.string().optional(),
  consoleErrors: z.array(z.string()).default([]),
  networkErrors: z.array(z.string()).default([]),
  httpStatus: z.number().int().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  responseHeaders: z.record(z.string(), z.string()).optional(),
  responsePreview: z.string().optional(),
  columns: z.array(z.string()).optional(),
  rows: z.array(z.array(z.unknown())).optional(),
  rowCount: z.number().int().nonnegative().optional(),
  rowsTruncated: z.boolean().optional(),
  tables: z
    .array(
      z.object({
        name: z.string(),
        columns: z.array(z.string()),
      }),
    )
    .optional(),
  error: z.string().optional(),
  updatedAt: z.number().optional(),
});
export type ToolNodeSnapshot = z.infer<typeof ToolNodeSnapshotSchema>;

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
  costUsd: z.number().nonnegative().optional(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const ReviewProofFailureSchema = z.object({
  taskId: z.string().min(1), graphId: z.string().min(1), graphCreatedAt: z.number(),
  batchId: z.string().min(1), approvedRevision: z.string().min(1),
  sourceNodeId: z.string().min(1), sourceRunId: z.string().min(1),
  reason: z.enum(['no-command-result', 'command-unsuccessful', 'execution-failed']),
  waiting: z.array(z.object({ reviewNodeId: z.string().min(1), edgeId: z.string().min(1),
    bindingRevision: z.number().int().nonnegative() }).strict()).min(1),
}).strict();
export type ReviewProofFailure = z.infer<typeof ReviewProofFailureSchema>;

export const RunSchema = z.object({
  id: z.string(),
  interruptionReason: z.literal('approved-plan-changed').optional(),
  nodeId: z.string(),
  status: NodeStatusSchema,
  modelUsed: z.string().optional(),
  compiledContext: CompiledContextSchema,
  inputManifest: NodeInputManifestSchema.optional(),
  // First recorded built-in read that added each automatic artifact file, when known.
  autoFileReadOrigins: AutoFileReadOriginsSchema.optional(),
  // A receipt on the real failed producer attempt, never an input or a synthetic Review run.
  reviewProofFailure: ReviewProofFailureSchema.optional(),
  // This Verify succeeded in a batch with a success-only dependency. Not a data publication or proof of consumption.
  verificationOrderSuccess: VerifySuccessReceiptSchema.optional(),
  verificationPublication: z.object({
    batchId: z.string().min(1), approvedRevision: z.string().min(1), output: z.literal('verification'),
  }).optional(),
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
  edgeKind: EdgeKindSchema.default('context'),
  payloadMode: EdgePayloadModeSchema.default('summary'),
  label: z.string().optional(),
  tokenEstimate: z.number().int().nonnegative().default(0),
  preview: z.string().optional(),
  enabled: z.boolean().default(true),
});
export type GraphEdge = z.infer<typeof EdgeSchema>;

/** Lineage is for display only. Legacy records without enabled are enabled. */
export function isContextEdge(edge: Pick<GraphEdge, 'edgeKind'> & { enabled?: boolean }): boolean {
  return edge.enabled !== false && edge.edgeKind !== 'derives';
}

export const NodeConfigSchema = z.object({
  model: z.string().default(''),
  reasoningEffort: z.string().default(''),
  modelLockedByUser: z.boolean().optional(),
  /** Exact model ref assigned by the server's automatic model chooser, never a user input field. */
  automaticModelRef: z.string().optional(),
  inheritGoal: z.boolean().default(true),
  toolPermissions: z.enum(['read-only', 'workspace-write', 'full']).default('workspace-write'),
  budgetTokens: z.number().int().positive().default(16000),
  lifecycleMode: z.enum(['keep', 'morph', 'dissolve']).optional(),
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
  requestId: z.string().min(1),
  action: z.string(),
  reason: z.string(),
  requestedAt: z.number(),
});
export type GuardRequest = z.infer<typeof GuardRequestSchema>;

export const NodeSchema = z.object({
  id: z.string(),
  type: NodeTypeSchema,
  nodeKind: NodeKindSchema.optional(),
  title: z.string(),
  prompt: z.string(),
  status: NodeStatusSchema.default('pending'),
  position: PositionSchema,
  userPositioned: z.boolean().optional(),
  placementHint: PlacementHintSchema.optional(),
  collapsed: z.boolean().optional(),
  spawnDepth: z.number().int().nonnegative().optional(),
  spawnedBy: z.string().optional(),
  config: NodeConfigSchema.default({}),
  latestRunId: z.string().optional(),
  artifact: ArtifactSchema.optional(),
  artifactEntity: ArtifactEntitySchema.optional(),
  // On the target, not the edge: losing the edge/source never removes a required input.
  reviewDocumentInput: ReviewDocumentInputSchema.optional(),
  reviewDocumentBindingRevision: z.number().int().nonnegative().optional(),
  reviewDocumentStartBlock: ReviewDocumentIssueSchema.optional(),
  toolConfig: ToolNodeConfigSchema.optional(),
  toolSnapshot: ToolNodeSnapshotSchema.optional(),
  decisionState: DecisionStateSchema.optional(),
  groupSize: z.object({ width: z.number(), height: z.number() }).optional(),
  activeTools: z.array(ActiveToolSchema).default([]),
  completedTools: z.array(CompletedToolSchema).default([]),
  streamPreview: z.string().optional(),
  streamKind: z.enum(['thinking', 'text']).optional(),
  tokensUsed: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  guardRequest: GuardRequestSchema.optional(),
  meta: z
    .object({
      triggerErrorFrom: z.string().optional(),
      branchLabel: z.string().optional(),
      keyFileCount: z.number().int().nonnegative().optional(),
      forkRootId: z.string().optional(),
      worktreePath: z.string().optional(),
      worktreeApplied: z.boolean().optional(),
      lastModelUsed: z.string().optional(),
      revisionTargetNodeId: z.string().optional(),
      /** A pending plan stays review-only across settings changes and restarts. */
      planReviewRequired: z.boolean().optional(),
    })
    .optional(),
});
export type GraphNode = z.infer<typeof NodeSchema>;

const PASSIVE_WORKFLOW_NODE_TYPES = new Set<NodeType>(['goal', 'decision', 'artifact', 'tool', 'group']);

/** A node eligible for automatic scheduling (its status and dependencies still matter). */
export function isWorkflowProcess(node: Pick<GraphNode, 'type' | 'nodeKind'>): boolean {
  return !PASSIVE_WORKFLOW_NODE_TYPES.has(node.type) &&
    node.nodeKind !== 'artifact' && node.nodeKind !== 'tool' &&
    node.nodeKind !== 'decision' && node.nodeKind !== 'group';
}

export const GraphSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  title: z.string(),
  repoPath: z.string(),
  rootGoal: z.string(),
  status: GraphStatusSchema.default('idle'),
  planningError: z.string().optional(),
  planningErrorCode: z.string().optional(),
  nodes: z.array(NodeSchema),
  edges: z.array(EdgeSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Graph = z.infer<typeof GraphSchema>;

/**
 * Stable review input shared by the canvas and the scheduler. Ignore layout,
 * edge display labels, streaming and telemetry. During a wave the approved set is fixed; newly
 * proposed children are not covered by that approval.
 */
export function graphPlanInput(
  graph: Graph, activeIds?: ReadonlySet<string>, reviewedArtifacts?: ReadonlySet<string>,
): string {
  const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const reviewInputs = graph.nodes.filter((n) => (n.reviewDocumentInput || n.reviewDocumentBindingRevision != null) &&
    (!activeIds || activeIds.has(n.id))).sort(byId).map((n) => {
      const input = n.reviewDocumentInput;
      return [n.id, n.reviewDocumentBindingRevision ?? 0,
        ...(input ? [input.contract, input.port, input.edgeId, input.sourceNodeId, input.revisionId,
          input.revisionVersion, input.materialIdentity, ...(input.proof ? [input.proof.edgeId, input.proof.sourceNodeId, input.proof.output, input.proof.port] : []),
          ...(input.waitFor ? ['wait-only', input.waitFor.edgeId, input.waitFor.sourceNodeId, input.waitFor.condition] : [])] : [])];
    });
  return JSON.stringify([
    graph.taskId, graph.id, graph.repoPath, graph.rootGoal,
    graph.nodes.filter((n) => !activeIds || activeIds.has(n.id)).sort(byId).map((n) => [
      n.id, n.type, n.title, n.prompt, n.spawnedBy, n.spawnDepth, n.meta?.worktreePath,
      n.config.model, n.config.modelLockedByUser, n.config.automaticModelRef,
      n.config.reasoningEffort, n.config.toolPermissions, n.config.inheritGoal,
      n.config.budgetTokens, n.config.lifecycleMode, n.toolConfig, n.decisionState,
      // A context preview is not execution and need not be present on the canvas.
      activeIds ? null : [n.nodeKind, n.status, n.latestRunId?.startsWith('run_preview_') ? null : n.latestRunId],
      // Pin inputs already reviewed, but allow a running process to produce its own new document.
      n.artifactEntity && (!activeIds || reviewedArtifacts?.has(n.id)) ? [
        n.artifactEntity.activeVersion,
        n.artifactEntity.revisions.find((r) => r.version === n.artifactEntity!.activeVersion)?.id,
        n.artifactEntity.content, n.artifactEntity.assetUrl,
      ] : null,
    ]),
    graph.edges.filter((e) => isContextEdge(e) && (!activeIds || activeIds.has(e.target))).sort(byId).map((e) => [
      e.id, e.source, e.target, e.edgeKind ?? 'context', e.payloadMode,
    ]),
    // Keep the old digest byte-for-byte for tasks with no explicit revision input.
    ...(reviewInputs.length ? [['review-document-inputs-v1', graph.createdAt, reviewInputs]] : []),
  ]);
}
