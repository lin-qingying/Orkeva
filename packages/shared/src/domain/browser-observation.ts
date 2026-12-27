import { z } from 'zod';
import { networkDiagnosticOrigin } from '../network-diagnostics.js';
import { BrowserViewportSchema } from './browser-viewport.js';

const Origin = z.string().refine(value => /^https?:\/\//.test(value) && networkDiagnosticOrigin(value) === value);
export const BrowserObservationSchema = z.object({
  id: z.string().uuid(), taskId: z.string().min(1), graphId: z.string().min(1),
  graphCreatedAt: z.number().finite(), nodeId: z.string().min(1),
  requestedOrigin: Origin, documentOrigin: Origin.optional(),
  viewport: BrowserViewportSchema, capturedAt: z.number().int().nonnegative(),
}).strict();
export type BrowserObservation = z.infer<typeof BrowserObservationSchema>;
export type BrowserObservationOwner = Pick<BrowserObservation, 'taskId' | 'graphId' | 'graphCreatedAt' | 'nodeId'>;
type ObservedSnapshot = { browserObservation?: BrowserObservation; httpStatus?: number; consoleErrors?: string[]; networkErrors?: string[] };

// Only closed diagnostic categories and HTTP status classes leave the local UI.
function diagnosticKinds(consoleErrors: readonly string[], networkErrors: readonly string[]) {
  const counts = new Map<string, number>();
  const add = (safe: string) => counts.set(safe, (counts.get(safe) ?? 0) + 1);
  for (const raw of consoleErrors.slice(0, 20)) {
    const known = /^(?:Uncaught (?:\(in promise\) )?)?(TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError)(?:$|:)/.exec(raw);
    if (known) add(known[1]!);
  }
  for (const raw of networkErrors.slice(0, 20)) {
    const known = /^HTTP ([45]\d\d)(?: |$)/.exec(raw);
    if (known) add('HTTP ' + known[1]);
    else if (raw === 'Browser network load failed') add('Network load failed');
  }
  return [...counts].map(([kind, count]) => kind + ' ×' + count);
}

/** Unknown/legacy observations do not acquire provenance from current configuration. */
export function ownedBrowserObservation(snapshot: ObservedSnapshot | undefined, owner: BrowserObservationOwner): BrowserObservation | undefined {
  const parsed = BrowserObservationSchema.safeParse(snapshot?.browserObservation);
  if (!parsed.success) return;
  const o = parsed.data;
  if (o.taskId !== owner.taskId || o.graphId !== owner.graphId || o.graphCreatedAt !== owner.graphCreatedAt || o.nodeId !== owner.nodeId) return;
  return o;
}

export function capturedBrowserFix(snapshot: ObservedSnapshot | undefined, owner: BrowserObservationOwner) {
  const o = ownedBrowserObservation(snapshot, owner);
  if (!o) return;
  const consoleCount = snapshot?.consoleErrors?.length ?? 0, networkCount = snapshot?.networkErrors?.length ?? 0;
  const status = snapshot?.httpStatus;
  if (!consoleCount && !networkCount && !(status && status >= 400)) return;
  // Freeze a closed, model-safe projection. Never copy titles, raw URLs, console output or response bodies.
  const prompt = [
    'Diagnose and fix the errors from this browser capture.',
    'Capture: ' + o.id, 'Requested origin: ' + o.requestedOrigin,
    ...(o.documentOrigin ? ['Document origin: ' + o.documentOrigin] : []),
    'Viewport: ' + o.viewport, 'Captured at (Unix ms): ' + o.capturedAt,
    ...(status != null && Number.isInteger(status) && status >= 100 && status <= 599 ? ['HTTP ' + status] : []),
    consoleCount + ' console error(s); ' + networkCount + ' network error(s).',
    ...diagnosticKinds(snapshot?.consoleErrors ?? [], snapshot?.networkErrors ?? []),
  ].join('\n');
  return { observation: o, prompt };
}
