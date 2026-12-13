import { Position } from '@xyflow/react';

export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingEdgeCoords {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  sourcePos: Position;
  targetPos: Position;
}

/**
 * Computes omnidirectional floating perimeter anchors between two nodes so edges
 * automatically connect from the closest facing sides (Top / Right / Bottom / Left)
 * without rigid left-to-right U-turn wires.
 */
export function computeFloatingEdgeParams(source: NodeBox, target: NodeBox): FloatingEdgeCoords {
  const sCx = source.x + source.width / 2;
  const sCy = source.y + source.height / 2;
  const tCx = target.x + target.width / 2;
  const tCy = target.y + target.height / 2;

  const dx = tCx - sCx;
  const dy = tCy - sCy;

  // Normalize by half-extents so wide horizontal cards still switch cleanly to Top/Bottom when stacked
  const normX = Math.abs(dx) / Math.max(1, (source.width + target.width) / 2);
  const normY = Math.abs(dy) / Math.max(1, (source.height + target.height) / 2);

  if (normX >= normY) {
    if (dx >= 0) {
      return {
        sx: source.x + source.width,
        sy: sCy,
        tx: target.x,
        ty: tCy,
        sourcePos: Position.Right,
        targetPos: Position.Left,
      };
    }
    return {
      sx: source.x,
      sy: sCy,
      tx: target.x + target.width,
      ty: tCy,
      sourcePos: Position.Left,
      targetPos: Position.Right,
    };
  }

  if (dy >= 0) {
    return {
      sx: sCx,
      sy: source.y + source.height,
      tx: tCx,
      ty: target.y,
      sourcePos: Position.Bottom,
      targetPos: Position.Top,
    };
  }
  return {
    sx: sCx,
    sy: source.y,
    tx: tCx,
    ty: target.y + target.height,
    sourcePos: Position.Top,
    targetPos: Position.Bottom,
  };
}
