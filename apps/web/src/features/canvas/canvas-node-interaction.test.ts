import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isCanvasNodeControlTarget, protectCanvasNodeControlKey } from './canvas-node-interaction';

const deferred: Array<() => void> = [];
type Part = 'canvas' | 'shell' | 'control' | 'svg' | 'chrome' | 'reader';

// Minimal DOM topology for scope/cleanup tests. Actual selectors, trusted
// keyboard propagation, geometry and React Flow writes are covered in Chromium.
class Child {
  readonly markers = new Set<string>();
  readonly classList = {
    add: (name: string) => this.markers.add(name),
    remove: (name: string) => this.markers.delete(name),
  };
  readonly ownerDocument = { activeElement: null as Child | null, defaultView: {
    setTimeout: (fn: () => void) => deferred.push(fn), HTMLElement: Child,
    getComputedStyle: () => ({ overflowX: 'auto', overflowY: 'auto' }),
  } };
  clientWidth = 100; scrollWidth = 200; clientHeight = 100; scrollHeight = 100;
  hasAttribute(name: string) { return name === 'data-reading-scroll-region' && this.part === 'reader'; }
  constructor(readonly part: Part, readonly parent?: Child) {}
  private parentWhere(fn: (node: Child) => boolean): Child | null {
    return fn(this) ? this : this.parent?.parentWhere(fn) ?? null;
  }
  closest(selector: string) {
    if (selector === '.nokey') return this.parentWhere(element => element.markers.has('nokey'));
    if (selector === '.react-flow__node[data-id]') return this.parentWhere(element => element.part === 'shell');
    if (selector === '[data-canvas-node-interaction]') return this.parentWhere(element => element.part === 'canvas');
    if (selector.startsWith('button,')) return this.parentWhere(element => element.part === 'control');
    throw new Error('Unexpected selector: ' + selector);
  }
  contains(element: Child) {
    return Boolean(element.parentWhere(candidate => candidate === this));
  }
  asDOM() { return this as unknown as HTMLElement; }
}

beforeEach(() => {
  deferred.length = 0;
  vi.stubGlobal('Element', Child);
});
afterEach(() => {
  for (const cleanup of deferred.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

function makeTopology(parent?: Child) {
  const canvas = new Child('canvas', parent);
  const shell = new Child('shell', canvas);
  const chrome = new Child('chrome', shell);
  const control = new Child('control', chrome);
  const icon = new Child('svg', control);
  return { canvas, shell, chrome, control, icon };
}

describe('Canvas inner-control ownership', () => {
  it('identifies native and semantic descendants, not title, outer shell, or a portalled control', () => {
    const { shell, chrome, control, icon } = makeTopology();
    expect(isCanvasNodeControlTarget(control.asDOM())).toBe(true);
    expect(isCanvasNodeControlTarget(icon.asDOM())).toBe(true);
    expect(isCanvasNodeControlTarget(shell.asDOM())).toBe(false);
    expect(isCanvasNodeControlTarget(chrome.asDOM())).toBe(false);
    expect(isCanvasNodeControlTarget(new Child('control').asDOM())).toBe(false);
    expect(isCanvasNodeControlTarget(null)).toBe(false);
  });

  it('only marks the original control key target until the next task', async () => {
    const { canvas, shell, chrome, control, icon } = makeTopology();
    expect(protectCanvasNodeControlKey(canvas.asDOM(), shell.asDOM(), 'ArrowRight')).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), chrome.asDOM(), 'ArrowRight')).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), control.asDOM(), 'Tab')).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), icon.asDOM(), 'ArrowRight')).toBe(true);
    expect(icon.markers.has('nokey')).toBe(true);
    expect(control.markers.has('nokey')).toBe(false);
    expect(shell.markers.has('nokey')).toBe(false);
    await Promise.resolve();
    expect(icon.markers.has('nokey')).toBe(true);
    deferred.shift()?.();
    expect(icon.markers.has('nokey')).toBe(false);
  });

  it('protects only the exact focused reading viewport and actual scroll axis, never its pointer surface', () => {
    const { canvas, chrome } = makeTopology();
    const reader = new Child('reader', chrome);
    expect(isCanvasNodeControlTarget(reader.asDOM())).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), reader.asDOM(), 'ArrowRight')).toBe(false);
    reader.ownerDocument.activeElement = reader;
    expect(protectCanvasNodeControlKey(canvas.asDOM(), reader.asDOM(), 'ArrowDown')).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), reader.asDOM(), 'Tab')).toBe(false);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), reader.asDOM(), 'ArrowRight')).toBe(true);
    expect(reader.markers.has('nokey')).toBe(true);
    deferred.shift()?.();
    reader.scrollWidth = reader.clientWidth;
    expect(protectCanvasNodeControlKey(canvas.asDOM(), reader.asDOM(), 'ArrowRight')).toBe(false);
  });

  it('never cleans a permanent marker or crosses another Canvas boundary', () => {
    const { canvas, control, icon } = makeTopology();
    const nested = makeTopology(canvas);
    expect(protectCanvasNodeControlKey(canvas.asDOM(), nested.icon.asDOM(), ' ')).toBe(false);
    control.markers.add('nokey');
    expect(protectCanvasNodeControlKey(canvas.asDOM(), icon.asDOM(), 'Enter')).toBe(true);
    expect(icon.markers.has('nokey')).toBe(false);
    expect(deferred).toHaveLength(0);
    expect(control.markers.has('nokey')).toBe(true);
  });
});
