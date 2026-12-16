import { logger } from '../infrastructure/logging/logger.js';
import type { WaveFrontierEvent } from '../engine/wave-scheduler.js';

export interface DecisionWakeup {
  taskId: string;
  nodeId: string;
  summary: string;
  isCurrent: () => boolean;
}

interface QueuedWave {
  event: WaveFrontierEvent;
  runIds: Map<string, string | undefined>;
}

interface Pending {
  waves: QueuedWave[];
  decision?: DecisionWakeup;
  done: Array<() => void>;
}

interface Inbox {
  users: number;
  busy: boolean;
  pending: Pending[];
}

/** A queued graph is live, so only report results from runs that still own their nodes. */
function combine(waves: QueuedWave[]): WaveFrontierEvent | undefined {
  const current = waves.filter(({ event }) => event.isCurrent?.() !== false);
  const latest = current.at(-1)?.event;
  if (!latest) return;
  const nodes = new Map(latest.graph.nodes.map((node) => [node.id, node]));
  const completed = new Set<string>();
  const failed = new Set<string>();
  const questions = new Map<string, WaveFrontierEvent['openQuestions'][number]>();
  const proposals = new Set<string>();
  for (const { event, runIds } of current) {
    if (event.graph.id !== latest.graph.id) continue;
    const matches = (id: string, status: 'completed' | 'failed') => {
      const node = nodes.get(id);
      return node?.status === status && node.latestRunId === runIds.get(id);
    };
    const ok = event.completedIds.filter((id) => matches(id, 'completed'));
    const errors = event.failedIds.filter((id) => matches(id, 'failed'));
    if (!ok.length && !errors.length) continue;
    for (const id of ok) completed.add(id);
    for (const id of errors) failed.add(id);
    for (const q of event.openQuestions) if (ok.includes(q.nodeId)) questions.set(q.nodeId, q);
    for (const id of event.pendingProposals) {
      if (nodes.get(id)?.status === 'pending') proposals.add(id);
    }
  }
  if (!completed.size && !failed.size) return;
  return {
    ...latest, completedIds: [...completed], failedIds: [...failed],
    openQuestions: [...questions.values()], pendingProposals: [...proposals],
  };
}

/** Serialize background turns per task without making a user wait behind a model call. */
export class ChatWakeups {
  private readonly inboxes = new Map<string, Inbox>();

  constructor(
    private readonly wave: (event: WaveFrontierEvent) => Promise<void>,
    private readonly decision: (event: DecisionWakeup) => Promise<void>,
  ) {}

  private inbox(taskId: string): Inbox {
    let inbox = this.inboxes.get(taskId);
    if (!inbox) {
      inbox = { users: 0, busy: false, pending: [] };
      this.inboxes.set(taskId, inbox);
    }
    return inbox;
  }

  async user<T>(taskId: string, run: (accept: () => void) => Promise<T>, interrupt: () => void): Promise<T> {
    const inbox = this.inbox(taskId);
    // Reserve the turn now; interrupt a live background reply only after synchronous validation.
    const accept = inbox.busy && !inbox.users ? interrupt : () => {};
    inbox.users++;
    try {
      return await run(accept);
    } finally {
      inbox.users--;
      void this.drain(taskId, inbox);
    }
  }

  enqueue(event: WaveFrontierEvent | DecisionWakeup): Promise<void> {
    const inbox = this.inbox(event.taskId);
    const pending = inbox.pending.at(-1);
    const item: Pending = 'graph' in event && pending && !pending.decision
      ? pending : { waves: [], done: [] };
    if ('graph' in event) {
      const runIds = new Map(event.graph.nodes.map((node) => [node.id, node.latestRunId]));
      item.waves.push({ event, runIds });
    } else {
      item.decision = event;
    }
    if (item !== pending) inbox.pending.push(item);
    const done = new Promise<void>((resolve) => item.done.push(resolve));
    void this.drain(event.taskId, inbox);
    return done;
  }

  discard(taskId: string): void {
    const inbox = this.inboxes.get(taskId);
    this.inboxes.delete(taskId);
    for (const item of inbox?.pending.splice(0) ?? []) {
      for (const resolve of item.done) resolve();
    }
  }

  private async drain(taskId: string, inbox: Inbox): Promise<void> {
    if (inbox.users || inbox.busy || this.inboxes.get(taskId) !== inbox) return;
    inbox.busy = true;
    try {
      while (!inbox.users && inbox.pending.length) {
        const item = inbox.pending.shift()!;
        try {
          if (item.decision) {
            if (item.decision.isCurrent()) await this.decision(item.decision);
          } else {
            const wave = combine(item.waves);
            if (wave) await this.wave(wave);
          }
        } catch (error) {
          // Event listeners run detached from HTTP requests; never strand a later turn.
          logger.error('orchestrator', 'Could not deliver queued graph event', {
            taskId, kind: error instanceof Error ? error.name : 'unknown',
          });
        } finally {
          for (const resolve of item.done) resolve();
        }
      }
    } finally {
      inbox.busy = false;
      if (!inbox.users && !inbox.pending.length && this.inboxes.get(taskId) === inbox) {
        this.inboxes.delete(taskId);
      }
    }
  }
}
