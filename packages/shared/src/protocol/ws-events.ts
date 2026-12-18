import { z } from 'zod';
import {
  ArtifactSchema,
  ChatMessageSchema,
  ChatToolStepSchema,
  EdgePayloadModeSchema,
  EdgeSchema,
  GraphStatusSchema,
  NodeSchema,
  NodeStatusSchema,
  RunSchema,
  TaskSummarySchema,
} from '../domain/index.js';

// ============================================================================
// 8 Core Canvas Realtime WebSocket Events (docs/04 §4)
// ============================================================================

export const GraphPatchedEventSchema = z.object({
  type: z.literal('graph.patched'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  reset: z.boolean().optional(),
  graphMeta: z
    .object({
      title: z.string().optional(),
      repoPath: z.string().optional(),
      rootGoal: z.string().optional(),
      status: GraphStatusSchema.optional(),
      planningError: z.string().nullable().optional(),
      planningErrorCode: z.string().nullable().optional(),
    })
    .optional(),
  upsertNodes: z.array(NodeSchema).optional(),
  upsertEdges: z.array(EdgeSchema).optional(),
  removeNodeIds: z.array(z.string()).optional(),
  removeEdgeIds: z.array(z.string()).optional(),
  upsertRuns: z.array(RunSchema).optional(),
  staleEdgeIds: z.array(z.string()).optional(),
});
export type GraphPatchedEvent = z.infer<typeof GraphPatchedEventSchema>;

export const NodeStateEventSchema = z.object({
  type: z.literal('node.state'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  status: NodeStatusSchema,
  runId: z.string().optional(),
  run: RunSchema.optional(),
  durationMs: z.number().int().nonnegative().optional(),
  tokensUsed: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
});
export type NodeStateEvent = z.infer<typeof NodeStateEventSchema>;

export const EdgePulseEventSchema = z.object({
  type: z.literal('edge.pulse'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  edgeId: z.string(),
  tokens: z.number().int().nonnegative(),
  mode: EdgePayloadModeSchema,
});
export type EdgePulseEvent = z.infer<typeof EdgePulseEventSchema>;

export const NodeStreamEventSchema = z.object({
  type: z.literal('node.stream'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  runId: z.string().optional(),
  kind: z.enum(['thinking', 'text']),
  delta: z.string(),
});
export type NodeStreamEvent = z.infer<typeof NodeStreamEventSchema>;

export const ToolCallEventSchema = z.object({
  type: z.literal('tool.call'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  runId: z.string().optional(),
  callId: z.string(),
  tool: z.string(),
  argsSummary: z.string(),
});
export type ToolCallEvent = z.infer<typeof ToolCallEventSchema>;

export const ToolResultEventSchema = z.object({
  type: z.literal('tool.result'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  runId: z.string().optional(),
  callId: z.string(),
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  preview: z.string(),
});
export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;

export const ArtifactReadyEventSchema = z.object({
  type: z.literal('artifact.ready'),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  runId: z.string().optional(),
  summary: z.string(),
  filesChanged: z.number().int().nonnegative(),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  artifact: ArtifactSchema,
});
export type ArtifactReadyEvent = z.infer<typeof ArtifactReadyEventSchema>;

export const GuardAskEventSchema = z.object({
  type: z.literal('guard.ask'),
  requestId: z.string().min(1),
  taskId: z.string(),
  graphId: z.string(),
  timestamp: z.number(),
  nodeId: z.string(),
  action: z.string(),
  reason: z.string(),
});
export type GuardAskEvent = z.infer<typeof GuardAskEventSchema>;

// ============================================================================
// Conversational Assistant & Task Sync Events
// ============================================================================

export const ChatMessageEventSchema = z.object({
  type: z.literal('chat.message'),
  taskId: z.string(),
  timestamp: z.number(),
  revision: z.number().int().nonnegative().optional(),
  message: ChatMessageSchema,
});
export type ChatMessageEvent = z.infer<typeof ChatMessageEventSchema>;

// Send a versioned invalidation instead of broadcasting the entire history.
export const ChatHistoryChangedEventSchema = z.object({
  type: z.literal('chat.history.changed'),
  taskId: z.string(),
  timestamp: z.number(),
  revision: z.number().int().nonnegative(),
});
export type ChatHistoryChangedEvent = z.infer<typeof ChatHistoryChangedEventSchema>;

export const ChatDeltaEventSchema = z.object({
  type: z.literal('chat.delta'),
  taskId: z.string(),
  messageId: z.string(),
  timestamp: z.number(),
  kind: z.enum(['text', 'thinking']).optional(),
  delta: z.string(),
  toolStep: ChatToolStepSchema.optional(),
  done: z.boolean().optional(),
});
export type ChatDeltaEvent = z.infer<typeof ChatDeltaEventSchema>;

export const TerminalOutputEventSchema = z.object({
  type: z.literal('terminal.output'),
  taskId: z.string(),
  nodeId: z.string(),
  sessionId: z.string(),
  timestamp: z.number(),
  chunk: z.string(),
  status: z.enum(['running', 'ok', 'error']).optional(),
  exitCode: z.number().int().optional(),
  ports: z.array(z.number().int().positive()).optional(),
});
export type TerminalOutputEvent = z.infer<typeof TerminalOutputEventSchema>;

export const TaskUpdatedEventSchema = z.object({
  type: z.literal('task.updated'),
  timestamp: z.number(),
  task: TaskSummarySchema,
});
export type TaskUpdatedEvent = z.infer<typeof TaskUpdatedEventSchema>;

export const WsServerEventSchema = z.discriminatedUnion('type', [
  GraphPatchedEventSchema,
  NodeStateEventSchema,
  EdgePulseEventSchema,
  NodeStreamEventSchema,
  ToolCallEventSchema,
  ToolResultEventSchema,
  ArtifactReadyEventSchema,
  GuardAskEventSchema,
  ChatMessageEventSchema,
  ChatHistoryChangedEventSchema,
  ChatDeltaEventSchema,
  TerminalOutputEventSchema,
  TaskUpdatedEventSchema,
]);
export type WsServerEvent = z.infer<typeof WsServerEventSchema>;

export const WsClientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    taskId: z.string().nullable(),
    // Supplying a correlation ID opts this subscription into graph-version frames.
    requestId: z.string().min(1).max(128).optional(),
  }),
]);
export type WsClientFrame = z.infer<typeof WsClientFrameSchema>;


export const GraphSubscriptionFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('task.subscription.ready'),
    taskId: z.string(),
    requestId: z.string(),
  }),
  z.object({
    type: z.literal('graph.version.changed'),
    taskId: z.string(),
    revision: z.number().int().nonnegative(),
    generation: z.number().int().nonnegative(),
  }),
]);
export type GraphSubscriptionFrame = z.infer<typeof GraphSubscriptionFrameSchema>;
