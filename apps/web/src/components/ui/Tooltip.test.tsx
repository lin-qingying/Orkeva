import { describe, expect, it } from 'vitest';
import { inTooltipHoverRegion } from './Tooltip';

describe('tooltip pointer geometry', () => {
  const anchor = { left: 45, right: 75, top: 50, bottom: 70 };

  it('keeps the visible tooltip and the six-pixel gap hoverable without covering nearby controls', () => {
    const popup = { left: 30, right: 155, top: 20, bottom: 44 };
    expect(inTooltipHoverRegion(anchor, popup, 115, 30)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 48, 47)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 92, 47)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 136, 48)).toBe(false);
    expect(inTooltipHoverRegion(anchor, popup, 60, 49)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 65, 76)).toBe(false);
  });

  it('also follows displaced below-trigger placement, without treating the whole bounding box as hover', () => {
    const popup = { left: 75, right: 190, top: 76, bottom: 96 };
    expect(inTooltipHoverRegion(anchor, popup, 64, 73)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 180, 73)).toBe(false);
    expect(inTooltipHoverRegion(anchor, popup, 120, 80)).toBe(true);
    expect(inTooltipHoverRegion(anchor, popup, 70, 80)).toBe(false);
  });
});
