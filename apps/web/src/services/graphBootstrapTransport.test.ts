import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphBootstrapState } from '../stores/graphBootstrap';

type Subscribe = { type: 'subscribe'; taskId: string | null; requestId?: string };
type FetchCall = { url: URL; init: RequestInit; respond: (response: Response) => void };

class FixtureSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FixtureSocket[] = [];
  readyState = FixtureSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(readonly url: string, readonly protocols: string[]) { FixtureSocket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = FixtureSocket.OPEN;
    this.onopen?.();
  }
  deliver(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  lastSubscribe(): Subscribe { return JSON.parse(this.sent.at(-1)!); }
  ready(frame = this.lastSubscribe()) {
    this.deliver({ type: 'task.subscription.ready', taskId: frame.taskId, requestId: frame.requestId });
  }
  version(taskId: string, revision: number, generation = 1) {
    this.deliver({ type: 'graph.version.changed', taskId, revision, generation });
  }
}

async function settle() {
  // Fetch and Response.json resolve asynchronously; no browser/network timers.
  for (let i = 0; i < 24; i++) await Promise.resolve();
}

async function fixture(options: { deferTicket?: boolean; maxReads?: number } = {}) {
  vi.resetModules();
  vi.useFakeTimers();
  FixtureSocket.instances = [];
  const tickets: FetchCall[] = [];
  const snapshots: FetchCall[] = [];
  vi.stubGlobal('window', {
    location: { origin: 'http://orchestrator.test', protocol: 'http:', host: 'orchestrator.test' },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('sessionStorage', { getItem: () => 'synthetic-session' });
  vi.stubGlobal('WebSocket', FixtureSocket);
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) => new Promise<Response>((respond, reject) => {
    if (url.pathname === '/api/session/ws-ticket') {
      tickets.push({ url, init, respond });
      if (!options.deferTicket) respond(Response.json({ ticket: 'synthetic-ws-ticket' }));
    } else if (url.pathname.endsWith('/graph-snapshot')) {
      // Intentionally ignore abort to test handling of already-in-flight late replies.
      snapshots.push({ url, init, respond });
    } else {
      reject(new Error(`Unexpected fixture fetch: ${url.pathname}`));
    }
  }));
  const { wsClient } = await import('./ws-client');
  const { createGraphBootstrapTransport } = await import('./graphBootstrapTransport');
  const states: GraphBootstrapState[] = [];
  const transport = createGraphBootstrapTransport({
    limits: { maxReads: options.maxReads },
    onState: (state) => states.push(state),
  });
  return { wsClient, transport, tickets, snapshots, states };
}

function snapshot(taskId: string, revision: number, width: number) {
  return Response.json({
    revision, generation: 1,
    graph: {
      id: 'synthetic-graph', taskId, title: 'Synthetic graph', repoPath: '/synthetic', rootGoal: '',
      createdAt: 1, updatedAt: 1, status: 'idle', edges: [],
      nodes: [{
        id: 'synthetic-group', type: 'group', nodeKind: 'group', title: 'Synthetic group', prompt: '',
        position: { x: 18, y: 25 }, userPositioned: true, groupSize: { width, height: 300 },
      }],
    },
  });
}

const legacyPatch = { type: 'graph.patched', taskId: 'a', graphId: 'g', timestamp: 1 };

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('unwired graph bootstrap over ordinary session transport', () => {
  it('preserves legacy frame bytes, connected callback ordering, filtering and reopen', async () => {
    const f = await fixture();
    const statuses: Array<[boolean, number]> = [];
    const legacy: unknown[] = [];
    f.wsClient.onStatus((ok) => statuses.push([ok, FixtureSocket.instances.at(-1)!.sent.length]));
    f.wsClient.onEvent((event) => legacy.push(event));
    f.wsClient.subscribeTask('a');
    f.wsClient.connect();
    await settle();
    const first = FixtureSocket.instances[0]!;
    expect(first.url).toBe('ws://orchestrator.test/ws');
    expect(first.protocols).toEqual(['orkeva.v1', 'synthetic-ws-ticket']);
    expect(f.tickets[0]).toMatchObject({ init: { method: 'POST', credentials: 'omit', redirect: 'error' } });
    first.open();
    expect(first.sent).toEqual(['{"type":"subscribe","taskId":"a"}']);
    expect(statuses).toEqual([[true, 0]]);
    first.version('a', 2);
    first.ready({ type: 'subscribe', taskId: 'a', requestId: 'not-legacy' });
    first.deliver(legacyPatch);
    expect(legacy).toEqual([legacyPatch]);
    expect(f.snapshots).toHaveLength(0);
    first.close();
    await vi.advanceTimersByTimeAsync(1500);
    const second = FixtureSocket.instances[1]!;
    second.open();
    expect(statuses).toEqual([[true, 0], [false, 1], [true, 0]]);
    expect(second.sent).toEqual(['{"type":"subscribe","taskId":"a"}']);
    f.wsClient.subscribeTask(null);
    expect(second.sent.at(-1)).toBe('{"type":"subscribe","taskId":null}');
    f.wsClient.disconnect();
    expect(statuses).toHaveLength(3);
    expect(second.onmessage).toBeNull();
  });

  it('only the opted-in owner writes on its socket; matching READY reads through normal sessionFetch', async () => {
    const f = await fixture();
    const ordinary: unknown[] = [];
    f.transport.onEvent((event) => ordinary.push(event));
    f.transport.openTask('a/b');
    f.transport.connect();
    f.transport.connect();
    await settle();
    const socket = FixtureSocket.instances[0]!;
    socket.open();
    f.transport.connect();
    expect(FixtureSocket.instances).toHaveLength(1);
    expect(f.tickets).toHaveLength(1);
    const frame = socket.lastSubscribe();
    expect(frame).toMatchObject({ type: 'subscribe', taskId: 'a/b', requestId: expect.any(String) });
    expect(socket.sent).toHaveLength(1);
    expect(f.transport.getState()).toMatchObject({ phase: 'pending', stage: 'subscription' });
    socket.ready({ ...frame, taskId: 'other' });
    socket.ready({ ...frame, requestId: 'not-current' });
    socket.version('a/b', 2);
    socket.deliver({ type: 'task.subscription.ready', taskId: 'a/b', requestId: 1 });
    expect(f.snapshots).toHaveLength(0);
    socket.deliver(legacyPatch);
    expect(ordinary).toEqual([legacyPatch]);
    socket.ready();
    socket.ready();
    expect(f.snapshots).toHaveLength(1);
    expect(socket.sent).toHaveLength(1);
    const read = f.snapshots[0]!;
    expect(read.url.pathname).toBe('/api/tasks/a%2Fb/graph-snapshot');
    expect(read.init).toMatchObject({ method: 'GET', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(new Headers(read.init.headers).get('Authorization')).toBe('Bearer synthetic-session');
    expect(read.init.signal?.aborted).toBe(false);
    read.respond(snapshot('a/b', 2, 720));
    await settle();
    expect(f.transport.getState()).toMatchObject({ phase: 'trusted', snapshot: { revision: 2, graph: { nodes: [{ groupSize: { width: 720 } }] } } });
    f.transport.dispose();
  });

  it('reconnects with a new correlation, aborts old read, ignores old socket and accepts current versions', async () => {
    const f = await fixture();
    const statuses: boolean[] = [];
    f.transport.onStatus((ok) => statuses.push(ok));
    f.transport.connect();
    f.transport.openTask('a');
    await settle();
    const old = FixtureSocket.instances[0]!;
    old.open();
    old.ready();
    f.snapshots[0]!.respond(snapshot('a', 2, 720));
    await settle();
    old.version('a', 3);
    const inFlight = f.snapshots[1]!;
    const lateMessage = old.onmessage!;
    const lateClose = old.onclose!;
    old.close();
    expect(inFlight.init.signal?.aborted).toBe(true);
    expect(f.transport.getState()).toMatchObject({ phase: 'pending', stage: 'connection', lastTrusted: { revision: 2 } });
    await vi.advanceTimersByTimeAsync(1500);
    const current = FixtureSocket.instances[1]!;
    current.open();
    const newSubscribe = current.lastSubscribe();
    expect(current.sent).toHaveLength(1);
    expect(newSubscribe.requestId).not.toBe(old.lastSubscribe().requestId);
    lateMessage({ data: JSON.stringify({ ...newSubscribe, type: 'task.subscription.ready' }) });
    lateClose();
    expect(f.snapshots).toHaveLength(2);
    current.ready();
    f.snapshots[2]!.respond(snapshot('a', 4, 900));
    await settle();
    inFlight.respond(snapshot('a', 3, 460));
    await settle();
    expect(f.transport.getState()).toMatchObject({ phase: 'trusted', snapshot: { revision: 4, graph: { nodes: [{ groupSize: { width: 900 } }] } } });
    current.version('a', 5);
    expect(f.snapshots).toHaveLength(4);
    f.snapshots[3]!.respond(snapshot('a', 5, 960));
    await settle();
    expect(f.transport.getState()).toMatchObject({ phase: 'trusted', snapshot: { revision: 5 } });
    expect(statuses).toEqual([true, false, true]);
    expect(current.sent).toHaveLength(1);
    f.transport.dispose();
  });

  it('rejects earlier same-task READY and read across A/B/A, then clears in place once', async () => {
    const f = await fixture();
    f.transport.connect();
    f.transport.openTask('a');
    await settle();
    const socket = FixtureSocket.instances[0]!;
    socket.open();
    const first = socket.lastSubscribe();
    socket.ready();
    const older = f.snapshots[0]!;
    f.transport.openTask('b');
    const middle = socket.lastSubscribe();
    f.transport.openTask('a');
    const current = socket.lastSubscribe();
    expect(new Set([first.requestId, middle.requestId, current.requestId]).size).toBe(3);
    expect(older.init.signal?.aborted).toBe(true);
    socket.ready(first);
    socket.ready(middle);
    expect(f.snapshots).toHaveLength(1);
    socket.ready(current);
    expect(f.snapshots).toHaveLength(2);
    f.transport.openTask(null);
    f.transport.openTask(null);
    expect(socket.sent).toHaveLength(4);
    expect(socket.sent.at(-1)).toBe('{"type":"subscribe","taskId":null}');
    expect(f.snapshots[1]!.init.signal?.aborted).toBe(true);
    older.respond(snapshot('a', 1, 460));
    f.snapshots[1]!.respond(snapshot('a', 2, 720));
    await settle();
    expect(f.transport.getState()).toEqual({ phase: 'idle' });
    f.transport.dispose();
  });

  it('dispose cancels a connected read and makes stale callbacks and later connect calls inert', async () => {
    const f = await fixture();
    f.transport.openTask('a');
    f.transport.connect();
    await settle();
    const socket = FixtureSocket.instances[0]!;
    socket.open();
    socket.ready();
    const lateOpen = socket.onopen!;
    const lateClose = socket.onclose!;
    const lateMessage = socket.onmessage!;
    const read = f.snapshots[0]!;
    f.transport.dispose();
    f.transport.dispose();
    expect(read.init.signal?.aborted).toBe(true);
    expect(socket.readyState).toBe(3);
    expect(f.transport.getState()).toEqual({ phase: 'idle' });
    lateOpen();
    lateClose();
    lateMessage({ data: JSON.stringify({ type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 }) });
    read.respond(snapshot('a', 2, 720));
    f.transport.connect();
    f.transport.openTask('a');
    expect(f.transport.retry()).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.transport.getState()).toEqual({ phase: 'idle' });
    expect(f.snapshots).toHaveLength(1);
    expect(FixtureSocket.instances).toHaveLength(1);
  });

  it('dispose aborts an outstanding ticket and ignores its late completion', async () => {
    const f = await fixture({ deferTicket: true });
    f.transport.openTask('a');
    f.transport.connect();
    expect(f.tickets).toHaveLength(1);
    f.transport.dispose();
    expect(f.tickets[0]!.init.signal?.aborted).toBe(true);
    f.tickets[0]!.respond(Response.json({ ticket: 'synthetic-ws-ticket' }));
    await settle();
    expect(FixtureSocket.instances).toHaveLength(0);
    expect(f.snapshots).toHaveLength(0);
  });

  it.each([
    { response: () => new Response('', { status: 404 }), expected: 'task-not-found' },
    { response: () => new Response('', { status: 500 }), expected: 'read-failed' },
    { response: () => Response.json({ graph: null }), expected: 'read-failed' },
    { response: () => new Response('not JSON'), expected: 'read-failed' },
  ])('distinguishes explicit absence and transport errors ($expected) with an opt-in retry', async ({ response, expected }) => {
    const f = await fixture({ maxReads: 1 });
    f.transport.connect();
    f.transport.openTask('a');
    await settle();
    const socket = FixtureSocket.instances[0]!;
    socket.open();
    socket.ready();
    f.snapshots[0]!.respond(response());
    await settle();
    expect(f.transport.getState()).toMatchObject({ phase: 'retry', reason: expected, lastTrusted: null });
    expect(f.transport.retry()).toBe(true);
    expect(f.snapshots).toHaveLength(1);
    socket.ready();
    expect(f.snapshots).toHaveLength(2);
    f.snapshots[1]!.respond(Response.json({ graph: null, revision: 1, generation: 1 }));
    await settle();
    expect(f.transport.getState()).toMatchObject({ phase: 'trusted', snapshot: { graph: null, revision: 1 } });
    f.transport.dispose();
  });
});
