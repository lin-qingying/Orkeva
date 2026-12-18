import {
  GraphSubscriptionFrameSchema,
  TaskGraphSnapshotResponseSchema,
  type GraphSubscriptionFrame,
  type TaskGraphSnapshotResponse,
  type WsClientFrame,
} from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { GraphBootstrap, type GraphBootstrapClock, type GraphBootstrapRead, type GraphBootstrapState } from './graphBootstrap';

class DeterministicClock implements GraphBootstrapClock {
  private now = 0;
  private lastId = 0;
  private readonly pending = new Map<number, { at: number; run: () => void }>();

  setTimeout(run: () => void, ms: number): number {
    const id = ++this.lastId;
    this.pending.set(id, { at: this.now + ms, run });
    return id;
  }

  clearTimeout(id: number): void { this.pending.delete(id); }

  advance(by: number): void {
    const end = this.now + by;
    for (;;) {
      const upcoming = [...this.pending.entries()].filter(([, timer]) => timer.at <= end)
        .sort(([a, first], [b, second]) => first.at - second.at || a - b)[0];
      if (!upcoming) break;
      const [id, timer] = upcoming;
      this.now = timer.at;
      this.pending.delete(id);
      timer.run();
    }
    this.now = end;
  }
}

type Socket = { name: string };
type Subscribe = WsClientFrame & { taskId: string; requestId: string };
function setup(maxReads = 3) {
  const clock = new DeterministicClock();
  const subscriptions: Array<{ socket: Socket; frame: Subscribe }> = [];
  const reads: Array<{
    input: GraphBootstrapRead<Socket>;
    resolve: (value: TaskGraphSnapshotResponse | null) => void;
    reject: (reason: Error) => void;
  }> = [];
  const history: GraphBootstrapState[] = [];
  const coordinator = new GraphBootstrap<Socket>({
    clock,
    subscribe: (socket, frame) => subscriptions.push({ socket, frame }),
    read(input) {
      return new Promise((resolve, reject) => { reads.push({ input, resolve, reject }); });
    },
    onState: (event) => history.push(event),
  }, { timeoutMs: 1000, maxReads, retryDelayMs: 50 });

  const frame = (socket: Socket, input: GraphSubscriptionFrame) =>
    coordinator.receive(socket, GraphSubscriptionFrameSchema.parse(input));
  const ack = (subscription = subscriptions.at(-1)!) => {
    frame(subscription.socket, { type: 'task.subscription.ready', taskId: subscription.frame.taskId, requestId: subscription.frame.requestId });
  };
  const hint = (socket: Socket, taskId: string, revision: number, generation: number) => {
    frame(socket, { type: 'graph.version.changed', taskId, revision, generation });
  };
  return { coordinator, clock, subscriptions, reads, history, ack, hint, frame };
}

function graph(taskId: string, revision: number, generation: number, width: number | null, id = 'same-graph-' + taskId) {
  return TaskGraphSnapshotResponseSchema.parse({
    revision, generation,
    graph: width === null ? null : {
      id, taskId, title: 'Synthetic graph', repoPath: '/synthetic', rootGoal: 'Synthetic only',
      status: 'idle', createdAt: 1, updatedAt: 1,
      nodes: [{
        id: 'same-group', type: 'group', nodeKind: 'group', title: 'Synthetic group', prompt: '',
        position: { x: 18, y: 25 }, userPositioned: true,
        groupSize: { width, height: width === 460 ? 300 : width === 720 ? 420 : 500 },
      }],
      edges: [],
    },
  });
}

const flush = () => Promise.resolve();
const trustedWidth = (state: GraphBootstrapState) => state.phase === 'trusted'
  ? state.snapshot.graph?.nodes[0]?.groupSize?.width
  : undefined;

describe('unwired durable task graph bootstrap coordinator', () => {
  it('reads once only after the matching socket, task and subscription READY; READY is not a data version', async () => {
    const f = setup();
    const real = { name:'actual socket' }, other = { name:'obsolete socket' };
    f.coordinator.openTask('a');
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', stage:'connection', lastTrusted:null });
    f.coordinator.attachSocket(real);
    const expected = f.subscriptions[0]!.frame;
    f.frame(other, { type:'task.subscription.ready', taskId:'a', requestId:expected.requestId });
    f.frame(real, { type:'task.subscription.ready', taskId:'b', requestId:expected.requestId });
    f.frame(real, { type:'task.subscription.ready', taskId:'a', requestId:'earlier-subscribe' });
    f.hint(real,'a',4,1);
    expect(f.reads).toHaveLength(0);
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', stage:'subscription', lastTrusted:null });
    f.ack();
    f.ack();
    expect(f.reads).toHaveLength(1);
    expect(f.reads[0]!.input).toMatchObject({ taskId:'a', visit:1, socket:real, requestId:expected.requestId });
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', stage:'snapshot', lastTrusted:null });
    f.reads[0]!.resolve(graph('a',4,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
    f.clock.advance(2000);
    expect(f.coordinator.getState().phase).toBe('trusted');
  });

  it('coalesces hints while old 460 is pending, never trusts it, and keeps truly new 900', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.hint(socket,'a',2,1); f.hint(socket,'a',2,1); f.hint(socket,'a',3,1);
    expect(f.reads).toHaveLength(1);
    f.reads[0]!.resolve(graph('a',1,1,460)); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', lastTrusted:null });
    f.clock.advance(50);
    expect(f.reads).toHaveLength(2);
    f.reads[1]!.resolve(graph('a',3,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
    f.hint(socket,'a',3,1); f.hint(socket,'a',2,1);
    expect(f.reads).toHaveLength(2);
    f.hint(socket,'a',4,1);
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', lastTrusted:{ revision:3 } });
    f.reads[2]!.resolve(graph('a',5,1,900)); await flush();
    f.hint(socket,'a',4,1); f.hint(socket,'a',5,1);
    expect(f.reads).toHaveLength(3);
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
    expect(f.history.filter(state => state.phase === 'trusted').map(trustedWidth)).toEqual([720,900]);
  });

  it('rejects obsolete READY and responses after A→B→A on the same socket', async () => {
    const f = setup(), socket = { name:'persistent' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    const oldA = f.subscriptions.at(-1)!;
    f.coordinator.openTask('b'); f.ack();
    f.coordinator.openTask('a');
    expect(f.reads.map(read => read.input.signal.aborted)).toEqual([true,true]);
    f.ack(oldA);
    expect(f.reads).toHaveLength(2);
    f.ack();
    expect(f.reads[2]!.input.visit).toBe(3);
    f.reads[2]!.resolve(graph('a',9,1,900)); await flush();
    f.reads[0]!.resolve(graph('a',999,1,460)); f.reads[1]!.resolve(graph('b',999,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
    expect(f.coordinator.getState()).toMatchObject({ visit:3 });
  });

  it('rejects an old controller acknowledgement when its successor owns the same socket', () => {
    const original = setup(), successor = setup(), socket = { name:'reused socket' };
    original.coordinator.attachSocket(socket); original.coordinator.openTask('a');
    const earlier = original.subscriptions[0]!;
    original.coordinator.openTask(null);
    successor.coordinator.attachSocket(socket); successor.coordinator.openTask('a');
    expect(earlier.frame.requestId).not.toBe(successor.subscriptions[0]!.frame.requestId);
    successor.ack(earlier);
    expect(successor.reads).toHaveLength(0);
    successor.ack();
    expect(successor.reads).toHaveLength(1);
  });

  it('re-registers on a replacement socket, rereads even without hints, and ignores older socket frames', async () => {
    const f = setup(), old = { name:'old' }, fresh = { name:'fresh' };
    f.coordinator.attachSocket(old); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',2,1,720)); await flush();
    f.hint(old,'a',3,1);
    f.coordinator.detachSocket(old);
    expect(f.reads[1]!.input.signal.aborted).toBe(true);
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', stage:'connection', lastTrusted:{ revision:2 } });
    const staleSubscription = f.subscriptions[0]!;
    f.coordinator.attachSocket(fresh);
    f.coordinator.detachSocket(old);
    f.ack(staleSubscription);
    expect(f.reads).toHaveLength(2);
    f.ack();
    expect(f.reads[2]!.input.socket).toBe(fresh);
    f.hint(old,'a',999,1);
    f.reads[1]!.resolve(graph('a',3,1,460));
    f.reads[2]!.resolve(graph('a',4,1,900)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
    expect(f.reads).toHaveLength(3);
  });

  it('handles confirmed absence and same-ID recreation only at a valid higher generation', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    const old = graph('a',2,1,720);
    f.reads[0]!.resolve(old); await flush();
    f.hint(socket,'a',3,1);
    f.reads[1]!.resolve(graph('a',3,1,null)); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'trusted', snapshot:{ graph:null, revision:3, generation:1 } });
    f.hint(socket,'a',4,1);
    f.reads[2]!.resolve(graph('a',4,1,460)); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', lastTrusted:{ graph:null, revision:3 } });
    f.hint(socket,'a',5,2);
    await flush();
    f.clock.advance(50);
    const recreated = graph('a',5,2,900);
    expect(recreated.graph?.id).toBe(old.graph?.id);
    f.reads[3]!.resolve(recreated); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
    f.hint(socket,'a',6,1); f.hint(socket,'a',5,3);
    expect(f.reads).toHaveLength(4);
    expect(f.coordinator.getState()).toMatchObject({ snapshot:{ revision:5, generation:2 } });
  });

  it('distinguishes known empty from task not found, does not show an older graph after not-found', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',0,0,null)); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'trusted', snapshot:{ graph:null } });
    f.hint(socket,'a',1,1);
    f.reads[1]!.resolve(graph('a',1,1,720)); await flush();
    f.hint(socket,'a',2,1);
    f.reads[2]!.resolve(null); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'task-not-found', lastTrusted:null });
    expect(f.coordinator.retry()).toBe(true);
    f.ack();
    f.reads[3]!.resolve(graph('a',2,1,460)); await flush();
    f.clock.advance(50);
    f.reads[4]!.resolve(graph('a',3,2,900)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
  });

  it('rereads an unversioned 404 issued at delete r3 if recreation r4 was observed in flight', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',2,1,720)); await flush();
    f.hint(socket,'a',3,1);
    f.hint(socket,'a',4,2);
    f.reads[1]!.resolve(null); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', lastTrusted:{ revision:2 } });
    expect(f.reads).toHaveLength(2);
    f.clock.advance(50);
    expect(f.reads).toHaveLength(3);
    f.reads[2]!.resolve(graph('a',4,2,900)); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'trusted', snapshot:{ revision:4, generation:2 } });
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
  });

  it('accepts stable unversioned absence and never lets a cancelled old 404 clear a newer visit', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.hint(socket,'a',2,1);
    f.reads[0]!.resolve(null); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', lastTrusted:null });
    f.clock.advance(50);
    f.reads[1]!.resolve(null); await flush();
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'task-not-found', lastTrusted:null });
    expect(f.coordinator.retry()).toBe(true); f.ack();
    f.coordinator.openTask('a'); f.ack();
    expect(f.reads[2]!.input.signal.aborted).toBe(true);
    f.reads[3]!.resolve(graph('a',4,2,900)); await flush();
    f.reads[2]!.resolve(null); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
  });

  it('adopts the migrated graph baseline and does not apply a different payload at the same watermark', async () => {
    const f = setup(), first = { name:'first' };
    f.coordinator.attachSocket(first); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',0,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
    f.coordinator.attachSocket({ name:'new' }); f.ack();
    f.reads[1]!.resolve(graph('a',0,1,460)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
  });

  it('expires unacknowledged READY to explicit retry, with no editable legacy fallback or unbounded timer', () => {
    const f = setup(), socket = { name:'pending' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a');
    const old = f.subscriptions.at(-1)!;
    f.clock.advance(1000);
    expect(f.coordinator.getState()).toEqual({ phase:'retry', taskId:'a', visit:1, reason:'timeout', lastTrusted:null });
    f.ack(old);
    f.hint(socket,'a',2,1);
    f.clock.advance(5000);
    expect(f.reads).toHaveLength(0);
    expect(f.subscriptions).toHaveLength(1);
    expect(f.coordinator.retry()).toBe(true);
    expect(f.subscriptions.at(-1)!.frame.requestId).not.toBe(old.frame.requestId);
    f.ack(old);
    expect(f.reads).toHaveLength(0);
    f.ack();
    expect(f.reads).toHaveLength(1);
  });

  it('uses a single deadline under bursts and aborts an in-flight read that never returns', async () => {
    const f = setup(), socket = { name:'hot' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.clock.advance(600);
    f.hint(socket,'a',2,1); f.hint(socket,'a',3,1); f.hint(socket,'a',4,1);
    f.clock.advance(399);
    expect(f.coordinator.getState().phase).toBe('pending');
    expect(f.reads).toHaveLength(1);
    f.clock.advance(1);
    expect(f.reads[0]!.input.signal.aborted).toBe(true);
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'timeout', lastTrusted:null });
    f.reads[0]!.resolve(graph('a',5,1,900)); await flush();
    expect(f.coordinator.getState().phase).toBe('retry');
  });

  it.each([true,false])('does not extend the cold deadline during repeated socket changes (connected at expiry: %s)', async connected => {
    const f = setup();
    f.coordinator.openTask('a');
    let socket = { name:'first' };
    f.coordinator.attachSocket(socket);
    for (let i = 0; i < 4; i++) {
      f.clock.advance(225);
      f.coordinator.detachSocket(socket);
      socket = { name:'replacement-' + i };
      if (i < 3 || connected) f.coordinator.attachSocket(socket);
    }
    const endSocket = { name:'after expiry' };
    const subscribed = f.subscriptions.length;
    f.clock.advance(99);
    expect(f.coordinator.getState()).toMatchObject({ phase:'pending', stage:connected ? 'subscription' : 'connection' });
    f.clock.advance(1);
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'timeout', lastTrusted:null });
    f.coordinator.attachSocket(endSocket);
    f.clock.advance(5000);
    expect(f.subscriptions).toHaveLength(subscribed);
    expect(f.reads).toHaveLength(0);
    expect(f.coordinator.retry()).toBe(true);
    f.ack();
    f.reads[0]!.resolve(graph('a',2,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
  });

  it('an already trusted graph remains read-only under a single bounded reconnect window', async () => {
    const f = setup(), old = { name:'old' }, fresh = { name:'fresh' }, final = { name:'final' };
    f.coordinator.attachSocket(old); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',2,1,720)); await flush();
    f.clock.advance(5000);
    f.coordinator.detachSocket(old);
    f.clock.advance(900);
    f.coordinator.attachSocket(fresh); f.ack();
    f.clock.advance(100);
    expect(f.reads[1]!.input.signal.aborted).toBe(true);
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'timeout', lastTrusted:{ revision:2 } });
    f.coordinator.attachSocket(final);
    expect(f.subscriptions).toHaveLength(2);
    expect(f.coordinator.retry()).toBe(true); f.ack();
    f.reads[2]!.resolve(graph('a',4,1,900)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
  });

  it('counts aborted reads across socket replacements against the same waiting window', () => {
    const f = setup(2);
    f.coordinator.openTask('a');
    for (let i = 0; i < 3; i++) {
      f.coordinator.attachSocket({ name:'socket-' + i });
      f.ack();
    }
    expect(f.reads).toHaveLength(2);
    expect(f.reads.map(read => read.input.signal.aborted)).toEqual([true,true]);
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'read-limit', lastTrusted:null });
  });

  it('exhausts bounded reads, keeps last trusted read-only, and restarts only with explicit retry', async () => {
    const f = setup(2), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.reads[0]!.resolve(graph('a',2,1,720)); await flush();
    f.hint(socket,'a',3,1);
    const beforeRetry = f.subscriptions.at(-1)!;
    f.reads[1]!.reject(new Error('Synthetic read failure')); await flush();
    f.hint(socket,'a',4,1); f.hint(socket,'a',5,1);
    f.clock.advance(49); expect(f.reads).toHaveLength(2);
    f.clock.advance(1); expect(f.reads).toHaveLength(3);
    f.reads[2]!.reject(new Error('Synthetic read failure')); await flush();
    f.hint(socket,'a',6,1); f.clock.advance(5000);
    expect(f.reads).toHaveLength(3);
    expect(f.coordinator.getState()).toMatchObject({ phase:'retry', reason:'read-failed', lastTrusted:{ revision:2 } });
    expect(f.coordinator.retry()).toBe(true);
    f.ack(beforeRetry); expect(f.reads).toHaveLength(3);
    f.ack();
    f.reads[3]!.resolve(graph('a',6,1,900)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(900);
    expect(f.coordinator.retry()).toBe(false);
  });

  it('ignores impossible tokens and wrong-task snapshots rather than trusting them', async () => {
    const f = setup(2), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    f.hint(socket,'a',3,99);
    f.reads[0]!.resolve(graph('wrong task',2,1,460)); await flush();
    f.clock.advance(50);
    f.reads[1]!.resolve(graph('a',2,1,720)); await flush();
    expect(trustedWidth(f.coordinator.getState())).toBe(720);
    f.hint(socket,'a',3,3); // impossible generation advancement from the accepted watermark
    expect(f.reads).toHaveLength(2);
  });

  it('clearing the active task cancels reads and timers and no prior frame can reopen it', async () => {
    const f = setup(), socket = { name:'a' };
    f.coordinator.attachSocket(socket); f.coordinator.openTask('a'); f.ack();
    const earlier = f.subscriptions.at(-1)!;
    f.coordinator.openTask(null);
    expect(f.reads[0]!.input.signal.aborted).toBe(true);
    expect(f.coordinator.getState()).toEqual({ phase:'idle' });
    f.ack(earlier); f.hint(socket,'a',5,1);
    f.reads[0]!.resolve(graph('a',5,1,900)); await flush();
    f.clock.advance(5000);
    expect(f.coordinator.getState()).toEqual({ phase:'idle' });
  });
});
