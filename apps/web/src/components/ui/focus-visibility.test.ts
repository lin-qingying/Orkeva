import { describe, expect, it, vi } from 'vitest';
import { focusWithinSurface, hasVisibleBounds, isVisibleOnScreen, restoreVisibleFocus, revealWithinSurface } from './focus-visibility';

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

describe('managed dialog Tab visibility', () => {
  it('reveals a logical Tab target through nested panes by the minimum distance; never scrolls the backdrop', () => {
    const doc = {
      activeElement: null as unknown,
      defaultView: { getComputedStyle: (node: { css: object }) => node.css },
    };
    const position = { x: 0, y: 0, outerY: 0 };
    const backdrop = { scrollBy: vi.fn() };
    const panel = {
      ownerDocument: doc, parentElement: backdrop,
      contains: (node: unknown) => node === target || node === inner || node === panel,
      offsetWidth: 450, offsetHeight: 220, clientWidth: 450, clientHeight: 220,
      clientLeft: 0, clientTop: 0, scrollWidth: 450, scrollHeight: 480,
      css: { overflowX: 'hidden', overflowY: 'auto' },
      getBoundingClientRect: () => bounds(0, 0, 450, 220),
      scrollBy: vi.fn(({ top }: { top: number }) => { position.outerY += top; }),
    };
    const inner = {
      parentElement: panel, offsetWidth: 100, offsetHeight: 80, clientWidth: 100, clientHeight: 80,
      clientLeft: 0, clientTop: 0, scrollWidth: 400, scrollHeight: 400,
      css: { overflowX: 'auto', overflowY: 'auto' },
      getBoundingClientRect: () => bounds(30, 180 - position.outerY, 130, 260 - position.outerY),
      scrollBy: vi.fn(({ left, top }: { left: number; top: number }) => { position.x += left; position.y += top; }),
    };
    const target = {
      parentElement: inner,
      focus: vi.fn(() => { doc.activeElement = target; }),
      getBoundingClientRect: () => bounds(
        280 - position.x, 420 - position.y - position.outerY,
        310 - position.x, 440 - position.y - position.outerY,
      ),
    };
    const focus = () => focusWithinSurface(target as unknown as HTMLElement, panel as unknown as HTMLElement);

    focus();
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(inner.scrollBy).toHaveBeenCalledExactlyOnceWith({ left: 180, top: 180, behavior: 'instant' });
    expect(panel.scrollBy).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 40, behavior: 'instant' });
    expect(target.getBoundingClientRect()).toEqual(bounds(100, 200, 130, 220));

    focus();
    expect(inner.scrollBy).toHaveBeenCalledTimes(1);
    expect(panel.scrollBy).toHaveBeenCalledTimes(1);
    expect(backdrop.scrollBy).not.toHaveBeenCalled();
  });

  it('does not scroll when the browser declines focus or the target is outside this panel', () => {
    const doc = { activeElement: null, defaultView: { getComputedStyle: vi.fn() } };
    const inside = { focus: vi.fn() };
    const outside = { focus: vi.fn() };
    const panel = { ownerDocument: doc, contains: (node: unknown) => node === inside } as unknown as HTMLElement;
    focusWithinSurface(inside as unknown as HTMLElement, panel);
    focusWithinSurface(outside as unknown as HTMLElement, panel);
    expect(inside.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(outside.focus).not.toHaveBeenCalled();
    expect(doc.defaultView.getComputedStyle).not.toHaveBeenCalled();
  });
});

it('reveals an already-focused or selected rail action without moving focus or another axis', () => {
  const backdrop = { scrollBy: vi.fn() };
  const target = {
    focus: vi.fn(),
    getBoundingClientRect: () => bounds(-30, 20, 75, 80),
  };
  const rail = {
    ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowX: 'auto', overflowY: 'hidden' }) } },
    parentElement: backdrop, contains: (node: unknown) => node === target || node === rail,
    offsetWidth: 210, offsetHeight: 50, clientWidth: 210, clientHeight: 50, clientLeft: 0, clientTop: 0,
    scrollWidth: 500, scrollHeight: 80,
    getBoundingClientRect: () => bounds(10, 20, 220, 70),
    scrollBy: vi.fn(),
  };
  revealWithinSurface({ ...target, parentElement: rail } as unknown as HTMLElement, rail as unknown as HTMLElement);
  expect(rail.scrollBy).not.toHaveBeenCalled(); // Different DOM node, never an owned action.
  const action = Object.assign(target, { parentElement: rail });
  revealWithinSurface(action as unknown as HTMLElement, rail as unknown as HTMLElement);
  expect(rail.scrollBy).toHaveBeenCalledExactlyOnceWith({ left: -40, top: 0, behavior: 'instant' });
  expect(target.focus).not.toHaveBeenCalled();
  expect(backdrop.scrollBy).not.toHaveBeenCalled();
});
