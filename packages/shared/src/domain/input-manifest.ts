import { z } from 'zod';

const projection = z.enum([
  'tool-snapshot', 'decision', 'entity-summary', 'entity-detail', 'goal',
  'verification-result-v1', 'awaiting-artifact', 'summary', 'diff', 'files', 'error', 'full', 'summary-fallback',
]);

// Ordinals only: never a repeated path, tool payload, or resource version.
const AutoFileReadOriginSchema = z.object({
  file: z.number().int().min(1).max(12),
  stepIndex: z.number().int().nonnegative(),
  item: z.number().int().min(1).max(12),
}).strict();
export type AutoFileReadOrigin = z.infer<typeof AutoFileReadOriginSchema>;

export const AutoFileReadOriginsSchema = z.array(AutoFileReadOriginSchema).min(1).max(12)
  .refine((entries) => entries.every((entry, i) => i === 0 || entry.file > entries[i - 1]!.file) &&
    new Set(entries.map(({ stepIndex, item }) => `${stepIndex}:${item}`)).size === entries.length);
export const ResolvedAutoFileReadsSchema = z.object({
  producerRunId: z.string().min(1),
  entries: AutoFileReadOriginsSchema,
}).strict();

const sourceResolution = z.object({
  edgeId: z.string(),
  projection,
  // Only use a run ID when the projection actually includes steps from that run.
  traceRunId: z.string().optional(),
  autoFileReads: ResolvedAutoFileReadsSchema.optional(),
  entityRevisionId: z.string().optional(),
  entityRevisionVersion: z.number().int().positive().optional(),
  // An entity can also have unversioned values. The revision ID is not proof
  // that every projected field came from that revision.
  entityUsesUnversionedValue: z.boolean().optional(),
  entityProjectionClipped: z.boolean().optional(),
  fixedDocumentPort: z.literal('required-document').optional(),
  proof: z.object({ sourceRunId: z.string().min(1), batchId: z.string().min(1), approvedRevision: z.string().min(1), output: z.literal('verification'), port: z.literal('proof') }).optional(),
  compiler: z.enum(['included', 'budget-truncated', 'budget-omitted']),
});

const includedCharacters = z.object({
  edgeId: z.string(),
  coverage: z.enum(['complete', 'prefix', 'omitted']),
});

const readFileReceipt = z.object({
  // Position is the response order in this tool call, never a copied path.
  outcome: z.enum(['returned-items', 'no-confirmed-result']),
  resourceVersion: z.literal('not-recorded'),
  items: z.array(z.object({
    item: z.number().int().positive(),
    outcome: z.enum(['text', 'binary-omitted', 'error', 'empty-range', 'unknown']),
    range: z.object({
      startLine: z.number().int().positive(),
      endLine: z.number().int().positive(),
      partial: z.boolean(),
    }).optional(),
  })).max(12),
});

export type ReadFileReceipt = z.infer<typeof readFileReceipt>;

// A release is a scheduling receipt, never material to send to a model.
export const VerifySuccessReceiptSchema = z.object({
  condition: z.literal('success'), sourceNodeId: z.string().min(1), sourceRunId: z.string().min(1),
  approvedRevision: z.string().min(1), batchId: z.string().min(1),
}).strict();
export type VerifySuccessReceipt = z.infer<typeof VerifySuccessReceiptSchema>;

export const LocalChatAssemblySchema = z.enum(['retained', 'replaced', 'unverifiable']);
export type LocalChatAssembly = z.infer<typeof LocalChatAssemblySchema>;
export const LocalResponsesAssemblySchema = z.enum(['retained', 'replaced', 'unverifiable']);
export type LocalResponsesAssembly = z.infer<typeof LocalResponsesAssemblySchema>;

export const NodeInputManifestSchema = z.object({
  version: z.literal(1),
  declared: z.object({
    nodeInstruction: z.literal(true),
    inheritGoal: z.boolean(),
    edges: z.array(z.object({
      edgeId: z.string(),
      sourceNodeId: z.string(),
      requestedMode: z.enum(['summary', 'diff', 'files', 'error', 'full']),
      kind: z.enum(['context', 'produces', 'derives', 'feedback']),
      enabled: z.boolean(),
      consideredByCompiler: z.boolean(),
      orderRelease: VerifySuccessReceiptSchema.optional(),
    })),
  }),
  resolved: z.array(sourceResolution),
  // This is the boundary the runner observes. Adapters can transform, queue,
  // override or retry a request. This record does not attest a provider payload.
  handoffs: z.array(z.object({
    turn: z.number().int().positive(),
    adapter: z.enum(['text', 'image']),
    adapterReturned: z.boolean(),
    // The first observed body passed to the local Chat Completions fetch entry
    // for this turn. Not a statement about later retries or transport delivery.
    firstChatRequest: LocalChatAssemblySchema.optional(),
    // Only the first actual local Responses request of the turn, and only
    // when the plain text input builder was in scope. No continuation proof.
    firstResponsesRequest: LocalResponsesAssemblySchema.optional(),
    roleInstruction: z.boolean(),
    projectInstructions: z.boolean(),
    taskGoal: z.boolean(),
    edgeFormat: z.enum(['xml', '1200-character-prefix']),
    imageTextCoverage: z.array(includedCharacters).optional(),
  })),
  sent: z.literal('not-instrumented'),
  observations: z.array(z.object({
    stepId: z.string(),
    stepIndex: z.number().int().nonnegative(),
    recordedAfterTurn: z.number().int().positive(),
    result: z.enum(['ok', 'error']),
    truncatedBeforeAppend: z.boolean(),
    readFile: readFileReceipt.optional(),
  })),
  unlistedObservationCount: z.number().int().nonnegative(),
});

export type NodeInputManifest = z.infer<typeof NodeInputManifestSchema>;
export type InputEdgeResolution = z.infer<typeof sourceResolution>;
