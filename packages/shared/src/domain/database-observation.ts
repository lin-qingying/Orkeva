import { z } from 'zod';

const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
export const DatabaseObservationSchema = z.object({
  id: z.string().uuid(), taskId: z.string().min(1), graphId: z.string().min(1),
  graphCreatedAt: z.number().finite(), nodeId: z.string().min(1),
  target: Fingerprint, query: Fingerprint,
}).strict();
export type DatabaseObservation = z.infer<typeof DatabaseObservationSchema>;
export type DatabaseObservationOwner = Pick<DatabaseObservation, 'taskId' | 'graphId' | 'graphCreatedAt' | 'nodeId'>;

export const DatabaseExecutionExpectationSchema = z.object({
  graphId: z.string().min(1), graphCreatedAt: z.number().finite(),
  target: Fingerprint, observationId: z.string().uuid().optional(),
}).strict();
export type DatabaseExecutionExpectation = z.infer<typeof DatabaseExecutionExpectationSchema>;

/** Hash only the inputs already present in the graph/config, never the resolved
 * filesystem path or raw SQL in a persisted observation. Keep normalization in
 * lockstep with executeDatabaseToolNode, which trims both submitted strings. */
async function fingerprint(parts: readonly string[]): Promise<string> {
  // Shared tsconfig is environment-neutral; both supported Node and Chromium
  // expose this Web Crypto/TextEncoder surface without importing Node APIs.
  const runtime = globalThis as unknown as {
    TextEncoder: new () => { encode(text: string): Uint8Array };
    crypto: { subtle: { digest(algorithm: string, bytes: Uint8Array): Promise<ArrayBuffer> } };
  };
  const bytes = new runtime.TextEncoder().encode(JSON.stringify(parts));
  const digest = await runtime.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function databaseTargetFingerprint(dbPath: string | undefined, repoPath: string, worktreePath?: string, forkRootId?: string) {
  return fingerprint(['sqlite-target-v1', dbPath?.trim() ?? '', repoPath, worktreePath ?? '', forkRootId ?? '']);
}
export function databaseQueryFingerprint(sql: string | undefined) {
  return fingerprint(['sqlite-query-v1', sql?.trim() ?? '']);
}

type ObservedSnapshot = { databaseObservation?: DatabaseObservation; status?: string; tables?: readonly { name: string }[] };

export function ownedDatabaseObservation(snapshot: ObservedSnapshot | undefined, owner: DatabaseObservationOwner) {
  const result = DatabaseObservationSchema.safeParse(snapshot?.databaseObservation);
  if (!result.success) return;
  const o = result.data;
  if (o.taskId === owner.taskId && o.graphId === owner.graphId &&
      o.graphCreatedAt === owner.graphCreatedAt && o.nodeId === owner.nodeId) return o;
}

/** Only an acknowledged successful schema inspection authorizes table actions.
 * Query-specific rows are independently labelled against the submitted SQL. */
export function databaseObservationState(snapshot: ObservedSnapshot | undefined, owner: DatabaseObservationOwner | undefined,
  target: string | undefined, query: string | undefined) {
  const observation = owner && ownedDatabaseObservation(snapshot, owner);
  const sameTarget = !!observation && !!target && observation.target === target;
  const sameQuery = sameTarget && !!query && observation.query === query;
  return { observation, sameTarget, sameQuery,
    canPreviewTable: sameTarget && snapshot?.status === 'ok' && Array.isArray(snapshot.tables) };
}
