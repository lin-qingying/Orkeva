import type { GraphSubscriptionFrame, TaskGraphSnapshotResponse, WsClientFrame } from '@orkeva/shared';

type Version = Pick<TaskGraphSnapshotResponse, 'revision' | 'generation'>;
type Stage = 'connection' | 'subscription' | 'snapshot';
type RetryReason = 'timeout' | 'subscribe-failed' | 'read-failed' | 'read-limit' | 'stale-snapshot' | 'task-not-found';
type Visit = Readonly<{ taskId: string; visit: number }>;
type Snapshot = Readonly<TaskGraphSnapshotResponse>;

export type GraphBootstrapState =
  | { phase: 'idle' }
  | (Visit & { phase: 'pending'; stage: Stage; lastTrusted: Snapshot | null })
  | (Visit & { phase: 'retry'; reason: RetryReason; lastTrusted: Snapshot | null })
  | (Visit & { phase: 'trusted'; snapshot: Snapshot });

export interface GraphBootstrapClock {
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(timer: number): void;
}

type GraphSubscribe = WsClientFrame & { taskId: string; requestId: string };
let nextBootstrapId = 0;
export type GraphBootstrapRead<Socket extends object> = Visit & {
  socket: Socket;
  requestId: string;
  signal: AbortSignal;
};

export interface GraphBootstrapPorts<Socket extends object> {
  clock: GraphBootstrapClock;
  subscribe(socket: Socket, frame: GraphSubscribe): void;
  /** Null represents task not found; an extant task with no graph has a versioned DTO. */
  read(input: GraphBootstrapRead<Socket>): Promise<TaskGraphSnapshotResponse | null>;
  onState?(state: GraphBootstrapState): void;
}

interface Session extends Visit {
  observed: Version | null;
  trusted: Snapshot | null;
  missingAt: number | null;
}

interface Read {
  controller: AbortController;
  observedAtStart: Version | null;
}

interface Attempt<Socket> {
  session: Session;
  socket: Socket | null;
  requestId: string;
  ready: boolean;
  backoff?: number;
  read?: Read;
}

interface PendingWindow {
  session: Session;
  reads: number;
  timer?: number;
}

function validVersion(token: Version): boolean {
  return Number.isSafeInteger(token.revision) && token.revision >= 0 &&
    Number.isSafeInteger(token.generation) && token.generation >= 0 && token.generation <= token.revision + 1;
}

function sameVersion(a: Version, b: Version): boolean {
  return a.revision === b.revision && a.generation === b.generation;
}

/** In one persisted SQLite history a generation only advances alongside a revision. */
function newerVersion(next: Version, prior: Version): boolean {
  const revisions = next.revision - prior.revision;
  const generations = next.generation - prior.generation;
  return revisions > 0 && generations >= 0 && generations <= revisions;
}

/**
 * Coordinates only the durable graph. A deliberately unwired controller:
 * the UI must not edit from the read-only lastTrusted value or legacy frames.
 * Snapshots and values emitted to consumers are treated as immutable.
 */
export class GraphBootstrap<Socket extends object> {
  private state: GraphBootstrapState = { phase: 'idle' };
  private socket: Socket | null = null;
  private session: Session | null = null;
  private attempt: Attempt<Socket> | null = null;
  private window: PendingWindow | null = null;
  private readonly bootstrapId = ++nextBootstrapId;
  private nextVisit = 0;
  private nextRequest = 0;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly maxReads: number;

  constructor(private readonly ports: GraphBootstrapPorts<Socket>, limits: {
    timeoutMs?: number;
    retryDelayMs?: number;
    maxReads?: number;
  } = {}) {
    this.timeoutMs = limits.timeoutMs ?? 5_000;
    this.retryDelayMs = limits.retryDelayMs ?? 150;
    this.maxReads = limits.maxReads ?? 3;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 ||
        !Number.isSafeInteger(this.retryDelayMs) || this.retryDelayMs < 0 ||
        !Number.isSafeInteger(this.maxReads) || this.maxReads <= 0) {
      throw new RangeError('Invalid graph bootstrap limits');
    }
  }

  getState(): GraphBootstrapState { return this.state; }

  /** The adapter identifies the currently connected socket; old close/frame callbacks stay scoped. */
  attachSocket(socket: Socket): void {
    if (this.socket === socket) return;
    this.socket = socket;
    if (this.session && this.state.phase !== 'retry') this.start();
  }

  detachSocket(socket: Socket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    if (this.session && this.state.phase !== 'retry') this.start();
  }

  /** A cleared task stops local work; the socket owner is responsible for unsubscribing. */
  openTask(taskId: string | null): void {
    this.stopAttempt();
    this.clearWindow();
    this.session = taskId === null ? null : {
      taskId, visit: ++this.nextVisit, observed: null, trusted: null, missingAt: null,
    };
    if (this.session) this.start();
    else this.publish({ phase: 'idle' });
  }

  retry(): boolean {
    if (this.state.phase !== 'retry') return false;
    this.start();
    return true;
  }

  receive(socket: Socket, frame: GraphSubscriptionFrame): void {
    const attempt = this.attempt;
    if (!attempt || attempt.socket !== socket || frame.taskId !== attempt.session.taskId) return;
    if (frame.type === 'task.subscription.ready') {
      if (attempt.ready || frame.requestId !== attempt.requestId) return;
      attempt.ready = true;
      this.pending(attempt, 'snapshot');
      this.read(attempt);
      return;
    }

    if (!attempt.ready || !validVersion(frame)) return;
    const session = attempt.session;
    if (session.observed && !newerVersion(frame, session.observed)) return;
    session.observed = { revision: frame.revision, generation: frame.generation };
    if (this.state.phase === 'trusted') {
      this.beginWindow(session);
      this.pending(attempt, 'snapshot');
    }
    this.read(attempt);
  }

  private publish(state: GraphBootstrapState): void {
    this.state = state;
    this.ports.onState?.(state);
  }

  private pending(attempt: Attempt<Socket>, stage: Stage): void {
    const { taskId, visit, trusted } = attempt.session;
    this.publish({ phase: 'pending', stage, taskId, visit, lastTrusted: trusted });
  }

  private start(): void {
    this.stopAttempt();
    const session = this.session;
    if (!session) return;
    const attempt: Attempt<Socket> = {
      session, socket: this.socket, requestId: 'graph-' + this.bootstrapId + '-' + ++this.nextRequest, ready: false,
    };
    this.attempt = attempt;
    this.beginWindow(session);
    this.pending(attempt, attempt.socket ? 'subscription' : 'connection');
    if (!attempt.socket || this.attempt !== attempt) return;
    try {
      this.ports.subscribe(attempt.socket, { type: 'subscribe', taskId: session.taskId, requestId: attempt.requestId });
    } catch {
      this.fail(attempt, 'subscribe-failed');
    }
  }

  // One window for initial hydration, a refresh of trusted state or user Retry.
  // Replacing a socket in the middle of the window resets neither deadline nor read budget.
  private beginWindow(session: Session): void {
    if (this.window?.session === session) return;
    const window: PendingWindow = { session, reads: 0 };
    this.window = window;
    window.timer = this.ports.clock.setTimeout(() => {
      const attempt = this.attempt;
      if (this.window === window && attempt?.session === session) this.fail(attempt, 'timeout');
    }, this.timeoutMs);
  }

  private clearWindow(): void {
    const timer = this.window?.timer;
    this.window = null;
    if (timer !== undefined) this.ports.clock.clearTimeout(timer);
  }

  private stopAttempt(): void {
    const attempt = this.attempt;
    this.attempt = null;
    if (!attempt) return;
    if (attempt.backoff !== undefined) this.ports.clock.clearTimeout(attempt.backoff);
    attempt.read?.controller.abort();
  }

  private fail(attempt: Attempt<Socket>, reason: RetryReason): void {
    if (this.attempt !== attempt) return;
    const { taskId, visit, trusted } = attempt.session;
    this.stopAttempt();
    this.clearWindow();
    this.publish({ phase: 'retry', reason, taskId, visit, lastTrusted: trusted });
  }

  private read(attempt: Attempt<Socket>): void {
    const window = this.window;
    if (this.attempt !== attempt || !attempt.socket || !attempt.ready || attempt.read ||
        attempt.backoff !== undefined || window?.session !== attempt.session) return;
    if (window.reads >= this.maxReads) {
      this.fail(attempt, 'read-limit');
      return;
    }
    const read: Read = { controller: new AbortController(), observedAtStart: attempt.session.observed };
    attempt.read = read;
    window.reads++;
    const { taskId, visit } = attempt.session;
    try {
      void this.ports.read({ taskId, visit, socket: attempt.socket, requestId: attempt.requestId, signal: read.controller.signal })
        .then(value => this.complete(attempt, read, value), () => this.complete(attempt, read, undefined));
    } catch {
      this.complete(attempt, read, undefined);
    }
  }

  private retryRead(attempt: Attempt<Socket>, reason: 'stale-snapshot' | 'read-failed'): void {
    if (this.attempt !== attempt || this.window?.session !== attempt.session) return;
    if (this.window.reads >= this.maxReads) {
      this.fail(attempt, reason);
    } else {
      attempt.backoff = this.ports.clock.setTimeout(() => {
        attempt.backoff = undefined;
        this.read(attempt);
      }, this.retryDelayMs);
    }
  }

  private complete(attempt: Attempt<Socket>, read: Read, snapshot: TaskGraphSnapshotResponse | null | undefined): void {
    if (this.attempt !== attempt || attempt.read !== read) return;
    attempt.read = undefined;
    const session = attempt.session;
    if (snapshot === null) {
      // A 404 does not carry a watermark. If a newer version was announced in
      // flight, reread instead of marking that newer projection as absent.
      if (session.observed && (!read.observedAtStart || newerVersion(session.observed, read.observedAtStart))) {
        this.retryRead(attempt, 'stale-snapshot');
        return;
      }
      session.missingAt = read.observedAtStart?.revision ?? -1;
      session.trusted = null;
      this.fail(attempt, 'task-not-found');
      return;
    }
    if (!snapshot || !this.usable(session, snapshot)) {
      this.retryRead(attempt, snapshot ? 'stale-snapshot' : 'read-failed');
      return;
    }

    this.clearWindow();
    session.observed = { revision: snapshot.revision, generation: snapshot.generation };
    session.missingAt = null;
    // At equal versions keep the accepted projection instead of applying a duplicate payload.
    const chosen = session.trusted && sameVersion(snapshot, session.trusted) ? session.trusted : snapshot;
    session.trusted = chosen;
    this.publish({ phase: 'trusted', taskId: session.taskId, visit: session.visit, snapshot: chosen });
  }

  private usable(session: Session, next: TaskGraphSnapshotResponse): boolean {
    if (!validVersion(next) || (next.graph !== null && (
      !next.graph || next.graph.taskId !== session.taskId || !next.graph.id || next.generation === 0
    ))) return false;
    if (next.graph && session.missingAt !== null && next.revision <= session.missingAt) return false;
    const observed = session.observed;
    if (observed && !sameVersion(next, observed) && !newerVersion(next, observed)) return false;

    const prior = session.trusted;
    if (prior && next.generation === prior.generation) {
      const beforeId = prior.graph?.id;
      const afterId = next.graph?.id;
      if (beforeId !== afterId && (afterId !== undefined || sameVersion(next, prior))) return false;
    }
    return true;
  }
}
