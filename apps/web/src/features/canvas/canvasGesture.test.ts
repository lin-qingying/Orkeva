import { describe, expect, it, vi } from 'vitest';
import { GraphSchema } from '@orkeva/shared';
import { createCanvasGestures } from './canvasGesture';

function graph(ax = 10, bx = 40) {
  return GraphSchema.parse({
    id: 'g', taskId: 'a', title: 'Gesture fixture', repoPath: '', rootGoal: '',
    status: 'idle', createdAt: 0, updatedAt: 0, edges: [],
    nodes: [
      { id: 'a', title: 'frame', prompt: '', type: 'group', nodeKind: 'group', position: { x: ax, y: 20 }, groupSize: { width: 720, height: 420 } },
      { id: 'b', title: 'sibling', prompt: '', type: 'code', position: { x: bx, y: 50 } },
    ],
  });
}
const fromNodes = (ax?: number, bx?: number) => graph(ax, bx).nodes.map(({ id, position }) => ({ id, position }));

function setup() {
  const lease = {};
  let state: ReturnType<Parameters<typeof createCanvasGestures>[0]['authority']> = { phase: 'trusted', lease, graph: graph() };
  const dispatch = vi.fn(), changed = vi.fn(), canceled = vi.fn(), started = vi.fn();
  const gesture = createCanvasGestures({ authority: () => state, dispatch, changed, canceled, started });
  return { gesture, dispatch, changed, canceled, started, publish(next: typeof state) { state = next; gesture.refresh(); }, lease };
}

describe('canvas gesture lifecycle', () => {
  it('keeps a multi-node gesture admitted during one ordinary refresh and delivers its final values once', async () => {
    const { gesture, dispatch, changed, canceled, started, publish, lease } = setup();
    const token = gesture.beginMove(fromNodes())!;
    expect(started).toHaveBeenCalledOnce();
    gesture.move(token, fromNodes(25, 50));
    publish({ phase: 'pending', lease, graph: graph() });
    expect(gesture.beginMove(fromNodes())).toBeNull();
    gesture.move(token, [...fromNodes(35, 60), { id: 'unknown', position: { x: 2, y: 3 } }]);
    expect(changed.mock.lastCall?.[0].positions).toEqual({ a: { x: 35, y: 20 }, b: { x: 60, y: 50 } });
    gesture.end(token); gesture.end(token);
    expect(dispatch).not.toHaveBeenCalled();
    publish({ phase: 'trusted', lease, graph: graph() }); gesture.refresh();
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ positions: fromNodes(35, 60) });
    expect(canceled).not.toHaveBeenCalled();
  });

  it('keeps provisional resize geometry when an unrelated read completes before release', () => {
    const { gesture, dispatch, changed, publish, lease } = setup();
    const token = gesture.beginResize('a', { x: 10, y: 20, width: 720, height: 420 })!;
    const frame = { x: -10, y: 20, width: 740, height: 420 };
    gesture.resize(token, 'a', frame);
    const preview = changed.mock.lastCall?.[0];
    publish({ phase: 'pending', lease, graph: graph() });
    const fresh = graph(); fresh.title = 'a new metadata observation'; fresh.nodes[0]!.status = 'completed';
    publish({ phase: 'trusted', lease, graph: fresh });
    expect(changed.mock.lastCall?.[0]).toBe(preview);
    gesture.end(token);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      positions: [{ id: 'a', position: { x: -10, y: 20 } }],
      size: { id: 'a', value: { width: 740, height: 420 } },
    });
  });

  it.each(['geometry', 'group size', 'pin', 'member removed', 'lease', 'disconnect'] as const)(
    'cancels rather than changing a stale target (%s)', async (reason) => {
      const { gesture, dispatch, canceled, lease, publish } = setup();
      const token = gesture.beginMove(fromNodes())!;
      gesture.move(token, fromNodes(11, 41));
      publish({ phase: 'pending', lease, graph: graph() }); gesture.end(token);
      const next = graph(reason === 'geometry' ? 5 : 10);
      if (reason === 'group size') next.nodes[0]!.groupSize!.width = 900;
      if (reason === 'pin') next.nodes[0]!.userPositioned = true;
      if (reason === 'member removed') next.nodes.pop();
      publish(reason === 'disconnect' ? null : { phase: 'trusted', lease: reason === 'lease' ? {} : lease, graph: next });
      publish({ phase: 'trusted', lease, graph: graph() });
      gesture.end(token); await Promise.resolve();
      expect(dispatch).not.toHaveBeenCalled();
      expect(canceled).toHaveBeenCalledOnce();
    },
  );

  it('does not issue a request when movement nets to zero, nor after a cancellation', () => {
    const { gesture, dispatch, canceled } = setup();
    const token = gesture.beginMove(fromNodes())!;
    gesture.move(token, fromNodes(20, 50)); gesture.move(token, fromNodes());
    gesture.end(token); expect(dispatch).not.toHaveBeenCalled();
    const second = gesture.beginMove(fromNodes())!;
    gesture.move(second, fromNodes(19, 59)); gesture.cancel(second); gesture.end(second);
    expect(dispatch).not.toHaveBeenCalled();
    expect(canceled).toHaveBeenCalledOnce();
  });
});
