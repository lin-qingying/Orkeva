import type { GraphNode, PlacementHint, Position } from '@orkeva/shared';

const DEFAULT_W = 320;
const DEFAULT_H = 190;
const PAD_X = 64;
const PAD_Y = 48;

function estimateBox(node: GraphNode): { x: number; y: number; w: number; h: number } {
  if (node.nodeKind === 'group' && node.groupSize) {
    return { x: node.position.x, y: node.position.y, w: node.groupSize.width, h: node.groupSize.height };
  }
  const w =
    node.type === 'goal'
      ? 236
      : node.nodeKind === 'tool' || node.toolConfig
        ? 356
        : node.nodeKind === 'artifact' || node.artifactEntity
          ? 300
          : DEFAULT_W;
  const h =
    node.type === 'goal'
      ? 110
      : node.nodeKind === 'tool' || node.toolConfig
        ? 230
        : node.nodeKind === 'artifact' || node.artifactEntity
          ? 240
          : DEFAULT_H;
  return { x: node.position.x, y: node.position.y, w, h };
}

function collides(
  candidate: { x: number; y: number; w: number; h: number },
  existing: Array<{ x: number; y: number; w: number; h: number }>,
): boolean {
  for (const box of existing) {
    const overlapX = candidate.x < box.x + box.w + 24 && candidate.x + candidate.w + 24 > box.x;
    const overlapY = candidate.y < box.y + box.h + 24 && candidate.y + candidate.h + 24 > box.y;
    if (overlapX && overlapY) return true;
  }
  return false;
}

/**
 * Computes a collision-free local spatial position near anchor node(s) according to
 * semantic placement intent (`flow`, `satellite`, `parallel`, `converge`, `sidecar`)
 * WITHOUT triggering destructive global ELK re-layout!
 */
export function computeLocalPlacement(params: {
  existingNodes: GraphNode[];
  anchorNodes: GraphNode[];
  hint?: PlacementHint;
  siblingIndex?: number;
  siblingTotal?: number;
}): Position {
  const { existingNodes, anchorNodes, hint = 'flow', siblingIndex = 0, siblingTotal = 1 } = params;
  const boxes = existingNodes.filter((n) => n.nodeKind !== 'group').map(estimateBox);

  if (anchorNodes.length === 0) {
    if (boxes.length === 0) return { x: 80, y: 220 };
    const rightmost = boxes.reduce((a, b) => (b.x > a.x ? b : a));
    return findFreeSpot(
      { x: rightmost.x + rightmost.w + PAD_X, y: rightmost.y },
      boxes,
      0,
      DEFAULT_H + PAD_Y,
    );
  }

  const primary = anchorNodes[0]!;
  const pBox = estimateBox(primary);

  // 1. Converge: place cleanly to the right of the rightmost parent, vertically centered across all parents
  if (hint === 'converge' && anchorNodes.length > 1) {
    const parentBoxes = anchorNodes.map(estimateBox);
    const maxRight = Math.max(...parentBoxes.map((b) => b.x + b.w));
    const avgY =
      parentBoxes.reduce((sum, b) => sum + b.y + b.h / 2, 0) / parentBoxes.length - DEFAULT_H / 2;
    return findFreeSpot({ x: maxRight + PAD_X + 20, y: Math.round(avgY) }, boxes, 0, DEFAULT_H + PAD_Y);
  }

  // 2. Satellite (materialized assets / media / docs): fan out cleanly BELOW / ABOVE producer without blocking main flow
  if (hint === 'satellite') {
    const goUp = siblingIndex % 2 === 1;
    const colOffset = Math.floor(siblingIndex / 2) * (DEFAULT_W + 32);
    const baseY = goUp ? pBox.y - DEFAULT_H - PAD_Y - 12 : pBox.y + pBox.h + PAD_Y + 12;
    return findFreeSpot(
      { x: pBox.x + colOffset, y: Math.round(baseY) },
      boxes,
      DEFAULT_W + 36,
      goUp ? -(DEFAULT_H + PAD_Y) : DEFAULT_H + PAD_Y,
    );
  }

  // 3. Sidecar (critique / review / feedback): dock right above or below target node
  if (hint === 'sidecar') {
    const preferTop = { x: pBox.x, y: pBox.y - DEFAULT_H - PAD_Y };
    if (!collides({ ...preferTop, w: DEFAULT_W, h: DEFAULT_H }, boxes)) {
      return { x: Math.round(preferTop.x), y: Math.round(preferTop.y) };
    }
    return findFreeSpot(
      { x: pBox.x, y: pBox.y + pBox.h + PAD_Y },
      boxes,
      DEFAULT_W + 36,
      DEFAULT_H + PAD_Y,
    );
  }

  // 4. Parallel / Fork (A/B variant): place neatly beneath source aligned on X
  if (hint === 'parallel') {
    return findFreeSpot(
      { x: pBox.x + 16, y: pBox.y + pBox.h + PAD_Y + siblingIndex * (DEFAULT_H + PAD_Y) },
      boxes,
      0,
      DEFAULT_H + PAD_Y,
    );
  }

  // 5. Default `flow`: advance along main X axis, fanning Y symmetrically when multiple siblings spawn together
  const totalSpan = (Math.max(1, siblingTotal) - 1) * (DEFAULT_H + PAD_Y);
  const startY = pBox.y - totalSpan / 2 + siblingIndex * (DEFAULT_H + PAD_Y);
  return findFreeSpot(
    { x: pBox.x + pBox.w + PAD_X + 24, y: Math.round(startY) },
    boxes,
    0,
    DEFAULT_H + PAD_Y,
  );
}

function findFreeSpot(
  initial: Position,
  boxes: Array<{ x: number; y: number; w: number; h: number }>,
  stepX: number,
  stepY: number,
): Position {
  let x = Math.round(initial.x);
  let y = Math.round(initial.y);
  for (let attempt = 0; attempt < 18; attempt++) {
    if (!collides({ x, y, w: DEFAULT_W, h: DEFAULT_H }, boxes)) {
      return { x, y };
    }
    x += stepX;
    y += stepY || DEFAULT_H + PAD_Y;
  }
  return { x, y };
}
