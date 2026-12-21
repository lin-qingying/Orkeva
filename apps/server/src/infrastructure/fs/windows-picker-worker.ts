import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

type Child = ChildProcessByStdio<Writable, Readable, null>;
type Work<T> = {
  id: number;
  wire: string;
  resolve: (body: T) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
};
type Session = {
  child: Child;
  ready: Promise<number | undefined>;
  resolveReady: (pid: number | undefined) => void;
  rejectReady: (error: Error) => void;
  startupTimer: NodeJS.Timeout;
  established: boolean;
  frame: Buffer[];
  bytes: number;
};

type Limits = { timeoutMs?: number; maxPending?: number; maxResponseBytes?: number };
const unavailable = () => new Error('Windows workspace metadata worker unavailable');

function setRef(child: Child, enabled: boolean) {
  const handle = enabled ? 'ref' : 'unref';
  child[handle]();
  // Child stdio pipes on Node are sockets. They must not keep tests or a
  // naturally exiting parent alive merely because the worker is sitting idle.
  for (const pipe of [child.stdin, child.stdout]) {
    (pipe as typeof pipe & { ref?: () => void; unref?: () => void })[handle]?.();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A private, strictly framed, serial channel to the fixed metadata program. */
export class WindowsPickerWorker<T> {
  private session?: Session;
  private active?: Work<T>;
  private queue: Work<T>[] = [];
  private nextId = 1;
  private readonly timeoutMs: number;
  private readonly maxPending: number;
  private readonly maxResponseBytes: number;

  constructor(
    private readonly launch: () => Child,
    private readonly isReply: (body: unknown) => body is T,
    limits: Limits = {},
  ) {
    this.timeoutMs = limits.timeoutMs ?? 15_000;
    this.maxPending = limits.maxPending ?? 16;
    this.maxResponseBytes = limits.maxResponseBytes ?? 12 * 1024 * 1024;
  }

  warm(): Promise<number | undefined> {
    if (this.session) return this.session.ready;
    let child: Child;
    try { child = this.launch(); }
    catch { return Promise.reject(unavailable()); }
    let resolveReady!: Session['resolveReady'];
    let rejectReady!: Session['rejectReady'];
    const ready = new Promise<number | undefined>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const session: Session = {
      child, ready, resolveReady, rejectReady, frame: [], bytes: 0, established: false,
      startupTimer: setTimeout(() => this.fail(session), this.timeoutMs),
    };
    this.session = session;
    child.on('error', () => this.fail(session));
    child.on('exit', () => this.fail(session));
    child.stdin.on('error', () => this.fail(session));
    child.stdout.on('error', () => this.fail(session));
    child.stdout.on('end', () => this.fail(session));
    child.stdout.on('data', (chunk: Buffer) => this.receive(session, chunk));
    return ready;
  }

  request(payload: object, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted || this.queue.length + Number(Boolean(this.active)) >= this.maxPending) {
      return Promise.reject(unavailable());
    }
    const id = this.nextId++;
    const wire = JSON.stringify({ id, payload }) + '\n';
    if (Buffer.byteLength(wire) > 32 * 1024) return Promise.reject(unavailable());
    return new Promise<T>((resolve, reject) => {
      const work: Work<T> = {
        id, wire, resolve, reject, signal,
        timer: setTimeout(() => this.expire(work), this.timeoutMs),
      };
      work.onAbort = () => {
        if (this.active === work) {
          // Keep draining the in-flight reply in order. Its deadline still
          // stops a wedged worker; routine cancellation does not force reboot.
          work.reject(unavailable());
          this.removeAbort(work);
        } else {
          this.expire(work);
        }
      };
      signal?.addEventListener('abort', work.onAbort, { once: true });
      this.queue.push(work);
      const ready = this.warm();
      const session = this.session;
      if (session) this.pump(session);
      else void ready.catch(() => this.expire(work));
      // The session's failure handler owns rejection of all queued work.
      void ready.catch(() => undefined);
    });
  }

  close(): void {
    if (this.session) this.fail(this.session);
  }

  private removeAbort(work: Work<T>) {
    if (work.onAbort) work.signal?.removeEventListener('abort', work.onAbort);
  }

  private retire(work: Work<T>) {
    clearTimeout(work.timer);
    this.removeAbort(work);
  }

  private expire(work: Work<T>) {
    if (this.active === work && this.session) {
      this.fail(this.session);
      return;
    }
    const index = this.queue.indexOf(work);
    if (index < 0) return;
    this.queue.splice(index, 1);
    this.retire(work);
    work.reject(unavailable());
  }

  private fail(session: Session) {
    if (this.session !== session) return;
    this.session = undefined;
    clearTimeout(session.startupTimer);
    session.rejectReady(unavailable());
    if (this.active) this.queue.unshift(this.active);
    this.active = undefined;
    for (const work of this.queue.splice(0)) {
      this.retire(work);
      work.reject(unavailable());
    }
    session.child.stdin.destroy();
    session.child.stdout.destroy();
    session.child.kill('SIGKILL');
  }

  private pump(session: Session) {
    if (!session.established || this.active || this.session !== session) return;
    const work = this.queue.shift();
    if (!work) {
      setRef(session.child, false);
      return;
    }
    this.active = work;
    setRef(session.child, true);
    session.child.stdin.write(work.wire, 'utf8');
  }

  private receive(session: Session, chunk: Buffer) {
    let offset = 0;
    while (this.session === session && offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      session.bytes += end - offset;
      if (session.bytes > this.maxResponseBytes) {
        this.fail(session);
        return;
      }
      if (end > offset) session.frame.push(chunk.subarray(offset, end));
      if (newline === -1) return;
      const frame = Buffer.concat(session.frame, session.bytes);
      session.frame = [];
      session.bytes = 0;
      this.receiveFrame(session, frame);
      offset = end + 1;
    }
  }

  private receiveFrame(session: Session, frame: Buffer) {
    try {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame));
      if (!isRecord(value)) throw unavailable();
      if (!session.established) {
        if (value.ready !== true || Object.keys(value).length !== 1) throw unavailable();
        clearTimeout(session.startupTimer);
        session.established = true;
        session.resolveReady(session.child.pid);
      } else {
        const work = this.active;
        if (!work || value.id !== work.id || Object.keys(value).length !== 2 || !this.isReply(value.body)) {
          throw unavailable();
        }
        this.active = undefined;
        this.retire(work);
        work.resolve(value.body);
      }
      this.pump(session);
    } catch { this.fail(session); }
  }
}
