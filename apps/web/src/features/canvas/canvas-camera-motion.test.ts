import { describe, expect, it } from 'vitest';
import { zoomViewportAtPoint } from './canvas-camera-motion';

describe('anchored canvas zoom', () => {
  it('keeps the same world point under the gesture and clamps the target', () => {
    const before = { x: 64, y: 96, zoom: .65 };
    const point = { x: 150, y: 240 };
    const after = zoomViewportAtPoint(before, point, 2);
    expect(after.zoom).toBe(1.3);
    expect((point.x-after.x)/after.zoom).toBeCloseTo((point.x-before.x)/before.zoom);
    expect((point.y-after.y)/after.zoom).toBeCloseTo((point.y-before.y)/before.zoom);
    expect(zoomViewportAtPoint(before, point, .01).zoom).toBe(.25);
    expect(zoomViewportAtPoint(before, point, 20).zoom).toBe(1.75);
    expect(zoomViewportAtPoint({x:1,y:2,zoom:1.75},point,2)).toEqual({x:1,y:2,zoom:1.75});
  });
});
