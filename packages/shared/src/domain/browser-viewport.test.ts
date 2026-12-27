import { describe, expect, it } from 'vitest';
import { BROWSER_VIEWPORT_PRESETS, BrowserViewportSchema } from './browser-viewport.js';
import { BrowserObservationSchema, capturedBrowserFix, ownedBrowserObservation } from './browser-observation.js';
import { ToolNodeConfigSchema } from './graph.js';

describe('browser viewport contract', () => {
  const owner = { taskId: 'task', graphId: 'graph', graphCreatedAt: 1, nodeId: 'browser' };
  const observation = {
    ...owner, id: '9333271c-d6bc-4ec5-abda-12b8e2e7fed1', requestedOrigin: 'https://fixture.invalid', capturedAt: 1,
  };
  it('declares one exact set of CSS-pixel dimensions and preserves device emulation settings for capture', () => {
    expect(BROWSER_VIEWPORT_PRESETS).toEqual({
      desktop: { width: 1280, height: 800, mobile: false },
      tablet: { width: 768, height: 1024, mobile: false },
      mobile: { width: 390, height: 844, mobile: true },
    });
    expect(Object.keys(BROWSER_VIEWPORT_PRESETS)).toEqual(BrowserViewportSchema.options);
    for (const viewport of BrowserViewportSchema.options) {
      expect(ToolNodeConfigSchema.parse({ toolKind: 'browser', viewport }).viewport).toBe(viewport);
      expect(BrowserObservationSchema.parse({ ...observation, viewport }).viewport).toBe(viewport);
    }
    expect(ToolNodeConfigSchema.safeParse({ toolKind: 'browser', viewport: 'auto' }).success).toBe(false);
    expect(BrowserObservationSchema.safeParse({ ...observation, viewport: 'auto' }).success).toBe(false);
  });
  it('lets even a successful exact observation identify its own capture preset, never today’s draft or another owner', () => {
    const snapshot = { httpStatus: 200, browserObservation: { ...observation, viewport: 'mobile' as const } };
    expect(ownedBrowserObservation(snapshot, owner)?.viewport).toBe('mobile');
    expect(capturedBrowserFix(snapshot, owner)).toBeUndefined();
    expect(ownedBrowserObservation(snapshot, { ...owner, graphCreatedAt: 2 })).toBeUndefined();
    expect(ownedBrowserObservation({ ...snapshot, browserObservation: undefined }, owner)).toBeUndefined();
    expect(capturedBrowserFix({ ...snapshot, httpStatus: 502 }, owner)?.prompt).toContain('Viewport: mobile');
  });
});
