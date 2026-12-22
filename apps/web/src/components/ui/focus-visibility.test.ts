import { describe, expect, it, vi } from 'vitest';
import { hasVisibleBounds, isVisibleOnScreen, restoreVisibleFocus } from './focus-visibility';

const bounds = (left: number, top: number, right: number, bottom: number) =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top });

describe('shared anchored focus visibility', () => {
  it('intersects the viewport and all clipped axes without requiring full visibility', () => {
    const viewport = bounds(0, 0, 800, 400);
    const x = { rect: bounds(50, 80, 780, 300), x: true, y: false };
    const y = { rect: bounds(0, 90, 800, 320), x: false, y: true };
    expect(hasVisibleBounds(bounds(760, 310, 785, 330), viewport, [x, y])).toBe(true);
    expect(hasVisibleBounds(bounds(760, 319, 785, 330), viewport, [x, y])).toBe(true);
    expect(hasVisibleBounds(bounds(760, 319.5, 785, 330), viewport, [x, y])).toBe(false);
    expect(hasVisibleBounds(bounds(780, 310, 790, 330), viewport, [x, y])).toBe(false);
    expect(hasVisibleBounds(bounds(240, 0, 270, 89), viewport, [x, y])).toBe(false);
  });

  it('excludes scroll pane borders and the visual viewport, and only focuses visible usable candidates', () => {
    const doc = {
      activeElement: null as unknown,
      documentElement: { clientWidth: 800, clientHeight: 400 },
      defaultView: {
        visualViewport: { offsetLeft: 0, offsetTop: 0, width: 640, height: 350 },
        getComputedStyle: (it: { css: object }) => it.css,
      },
    };
    const pane = {
      parentElement: doc.documentElement, offsetWidth: 630, offsetHeight: 300,
      clientWidth: 600, clientLeft: 10, clientHeight: 275, clientTop: 10,
      getBoundingClientRect: () => bounds(50, 50, 680, 350),
      css: { overflowX: 'clip', overflowY: 'auto' },
    };
    const target = (rect: ReturnType<typeof bounds>, { connected = true, disabled = false } = {}) => {
      const node = {
        ownerDocument: doc, parentElement: pane, isConnected: connected, tabIndex: 0,
        getBoundingClientRect: () => rect, getClientRects: () => [rect],
        css: { visibility: 'visible' }, closest: () => null, matches: () => disabled,
        focus: vi.fn(() => { doc.activeElement = node; }),
      };
      return node as unknown as HTMLElement;
    };
    const behindBorder = target(bounds(62, 335, 140, 346));
    const outsideVisualViewport = target(bounds(641, 240, 657, 260));
    const disabled = target(bounds(90, 90, 180, 120), { disabled: true });
    const disconnected = target(bounds(90, 90, 180, 120), { connected: false });
    const partial = target(bounds(38, 78, 62, 88));
    expect(isVisibleOnScreen(behindBorder)).toBe(false);
    expect(isVisibleOnScreen(outsideVisualViewport)).toBe(false);
    expect(isVisibleOnScreen(disconnected)).toBe(false);
    expect(isVisibleOnScreen(partial)).toBe(true);
    expect(restoreVisibleFocus(behindBorder, outsideVisualViewport, disabled, disconnected, partial)).toBe(true);
    for (const unavailable of [behindBorder, outsideVisualViewport, disabled, disconnected]) {
      expect(unavailable.focus).not.toHaveBeenCalled();
    }
    expect(partial.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
