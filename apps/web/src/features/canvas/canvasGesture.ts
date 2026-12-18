import type { Graph, Position } from '@orkeva/shared';

type Member = { id: string; position: Position };
export type GroupSize = { width: number; height: number };
type Frame = Position & GroupSize;
type Kind = 'move' | 'resize';
type Token = object;
type Authority = { lease: object; phase: 'trusted' | 'pending'; graph: Graph | null };
type Preview = { positions: Readonly<Record<string, Position>>; size?: { id: string; value: GroupSize } };
type Commit = { positions: Member[]; size?: Preview['size'] };
type Gesture = {
  token: Token;
  kind: Kind;
  lease: object;
  graphId: string;
  verifiedGraph: Graph;
  original: Map<string, string>;
  starting: Map<string, Position>;
  startSize?: GroupSize;
  preview: Preview;
  finished: boolean;
};

const EMPTY: Preview = { positions: {} };
const pointEqual = (a: Position, b: Position) => a.x === b.x && a.y === b.y;
const sizeEqual = (a: GroupSize, b: GroupSize) => a.width === b.width && a.height === b.height;
const point = ({ x, y }: Position) => ({ x, y });
const size = ({ width, height }: GroupSize) => ({ width, height });
const finite = (position: Position) => Number.isFinite(position.x) && Number.isFinite(position.y);
const sameInput = (n: Graph['nodes'][number]) =>
  JSON.stringify([n.type, n.nodeKind, n.position.x, n.position.y, n.userPositioned, n.groupSize?.width, n.groupSize?.height]);

export function createCanvasGestures(ports: {
  authority: () => Authority | null;
  changed: (preview: Preview) => void;
  started: () => void;
  dispatch: (commit: Commit) => void;
  canceled: () => void;
}) {
  let current: Gesture | null = null;
  const targetsUnchanged = (state: Authority | null, g: Gesture) => {
    if (state?.lease !== g.lease || state.graph?.id !== g.graphId) return false;
    if (state.graph === g.verifiedGraph) return true;
    const members = new Map(state.graph.nodes.map(node => [node.id, node]));
    for (const [id, geometry] of g.original) {
      const node = members.get(id);
      if (!node || sameInput(node) !== geometry) return false;
    }
    g.verifiedGraph = state.graph;
    return true;
  };
  const operations = (g: Gesture): Commit => ({
    positions: Object.entries(g.preview.positions).flatMap(([id, position]) =>
      pointEqual(position, g.starting.get(id)!) ? [] : [{ id, position }]),
    ...(g.preview.size && g.startSize && !sizeEqual(g.preview.size.value, g.startSize) ? { size: g.preview.size } : {}),
  });
  const reset = (cancel: boolean) => {
    const previous = current;
    if (!previous) return;
    current = null;
    ports.changed(EMPTY);
    if (cancel) {
      const final = operations(previous);
      if (final.positions.length > 0 || final.size) ports.canceled();
    }
  };
  const validate = (token: Token | null, kind: Kind) => {
    const g = current;
    if (!g || g.token !== token || g.kind !== kind || g.finished) return null;
    if (!targetsUnchanged(ports.authority(), g)) { reset(true); return null; }
    return g;
  };
  const complete = () => {
    const g = current;
    if (!g) return;
    const state = ports.authority();
    if (!targetsUnchanged(state, g)) { reset(true); return; }
    if (!g.finished || state?.phase !== 'trusted') return;
    const final = operations(g);
    reset(false); // consume before dispatch; nested state changes cannot resend
    if (final.positions.length || final.size) ports.dispatch(final);
  };
  const begin = (kind: Kind, members: Member[], startSize?: GroupSize): Token | null => {
    const state = ports.authority();
    if (current || state?.phase !== 'trusted' || !state.graph || members.length === 0) return null;
    const original = new Map<string, string>();
    const starting = new Map<string, Position>();
    const byId = new Map(state.graph.nodes.map(node => [node.id, node]));
    for (const m of members) {
      const node = byId.get(m.id);
      if (!node || !finite(m.position)) return null;
      original.set(m.id, sameInput(node));
      starting.set(m.id, point(m.position));
    }
    const token = {};
    current = { token, kind, lease: state.lease, graphId: state.graph.id, verifiedGraph: state.graph, original, starting, startSize, preview: EMPTY, finished: false };
    ports.started();
    return token;
  };
  const move = (token: Token | null, changes: Member[]) => {
    const g = validate(token, 'move');
    if (!g) return;
    const positions = { ...g.preview.positions };
    for (const m of changes) {
      if (g.original.has(m.id) && finite(m.position)) positions[m.id] = point(m.position);
    }
    g.preview = { positions };
    ports.changed(g.preview);
  };
  const resize = (token: Token | null, id: string, frame: Frame) => {
    const g = validate(token, 'resize');
    if (!g || !g.original.has(id) || !finite(frame) || !Number.isFinite(frame.width) || !Number.isFinite(frame.height)) return;
    g.preview = {
      positions: { [id]: point(frame) },
      size: { id, value: { width: Math.max(240, Math.round(frame.width)), height: Math.max(160, Math.round(frame.height)) } },
    };
    ports.changed(g.preview);
  };
  const end = (token: Token | null) => {
    if (!current || current.token !== token || current.finished) return;
    current.finished = true;
    complete();
  };

  return {
    beginMove: (members: Member[]) => begin('move', members),
    move,
    beginResize: (id: string, frame: Frame) => begin('resize', [{ id, position: frame }], size(frame)),
    resize,
    end,
    cancel: (token: Token | null) => { if (current && current.token === token) reset(true); },
    cancelAll: () => reset(true),
    acceptsResize: (token: Token | null) => !!validate(token, 'resize'),
    busy: () => current !== null,
    refresh() {
      // Store subscribers can publish while notifying their other listeners.
      // Validate/cancel without writes there, then revalidate a queued commit.
      if (!current) return;
      const state = ports.authority();
      if (!targetsUnchanged(state, current)) reset(true);
      else if (current.finished && state?.phase === 'trusted') queueMicrotask(complete);
    },
  };
}

export type CanvasGestures = ReturnType<typeof createCanvasGestures>;
export type CanvasGesturePreview = Preview;
