export const CANVAS_ZOOM = { min: 0.25, max: 1.75 } as const;

export function clampCanvasZoom(zoom: number): number {
  return Math.max(CANVAS_ZOOM.min, Math.min(CANVAS_ZOOM.max, zoom));
}

export function canvasZoomActions(zoom: number) {
  return {
    canZoomIn: Number.isFinite(zoom) && zoom < CANVAS_ZOOM.max,
    canZoomOut: Number.isFinite(zoom) && zoom > CANVAS_ZOOM.min,
  };
}
