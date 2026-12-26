import { z } from 'zod';

export const BrowserViewportSchema = z.enum(['desktop', 'tablet', 'mobile']);
export type BrowserViewport = z.infer<typeof BrowserViewportSchema>;

/** The actual requested CSS-pixel viewport, shared by interactive preview and
 * browser capture. A live iframe sizes its layout viewport; it does not
 * emulate a device's UA, DPR, touchscreen, or top-level mobile browser. */
export const BROWSER_VIEWPORT_PRESETS = {
  desktop: { width: 1280, height: 800, mobile: false },
  tablet: { width: 768, height: 1024, mobile: false },
  mobile: { width: 390, height: 844, mobile: true },
} as const satisfies Record<BrowserViewport, { width: number; height: number; mobile: boolean }>;
