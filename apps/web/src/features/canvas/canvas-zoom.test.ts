import { describe, expect, it } from 'vitest';
import { CANVAS_ZOOM, canvasZoomActions, clampCanvasZoom } from './canvas-zoom';

describe('canvas zoom controls', () => {
  it('keeps the opposite direction usable at each actual limit and both directions usable between them', () => {
    expect(canvasZoomActions(CANVAS_ZOOM.min)).toEqual({ canZoomIn: true, canZoomOut: false });
    expect(canvasZoomActions(0.9)).toEqual({ canZoomIn: true, canZoomOut: true });
    expect(canvasZoomActions(CANVAS_ZOOM.max)).toEqual({ canZoomIn: false, canZoomOut: true });
  });

  it('uses the same bounds for restored older viewports and guards invalid zoom from activation', () => {
    expect(clampCanvasZoom(0.2)).toBe(CANVAS_ZOOM.min);
    expect(clampCanvasZoom(2)).toBe(CANVAS_ZOOM.max);
    expect(clampCanvasZoom(0.9)).toBe(0.9);
    expect(canvasZoomActions(NaN)).toEqual({ canZoomIn: false, canZoomOut: false });
  });
});
