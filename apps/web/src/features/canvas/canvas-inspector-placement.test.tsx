import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CanvasWorkspace } from './CanvasWorkspace';
import {
  didInspectorVisitChange, fitAnchoredInspector, followInspectorFileDrop, inspectorPlacementScope, inspectorViewportFrame, keepInspectorEditorFocus, needsViewportInspectorDock, viewportInspectorStyle,
} from './canvas-inspector-placement';

describe('view-only inspector placement', () => {
  it('keeps slot identity tied to the current selection and graph generation, not canvas size/meta', () => {
    const graph = { id: 'graph', createdAt: 10, updatedAt: 10 };
    const scope = inspectorPlacementScope('task', graph, 'node', false);
    const updatedGraph = { ...graph, updatedAt: 11 };
    expect(inspectorPlacementScope('task', updatedGraph, 'node', false)).toBe(scope);
    expect(inspectorPlacementScope('task', { ...graph, createdAt: 11 }, 'node', false)).not.toBe(scope);
    expect(inspectorPlacementScope('task', graph, 'another-node', false)).not.toBe(scope);
    expect(inspectorPlacementScope('another-task', graph, 'node', false)).not.toBe(scope);
    expect(inspectorPlacementScope('task', graph, 'node', true)).toBeNull();
    expect(inspectorPlacementScope('task', graph, null, false)).toBeNull();
  });

  it('clears the placement for each visited scope even if the same visit returns before rendering', () => {
    const a = { activeTaskId: 'task', graph: { id: 'graph', createdAt: 10 }, selectedNodeId: 'node', loadingTask: false };
    const loading = { ...a, loadingTask: true };
    const closed = { ...a, selectedNodeId: null };
    expect(didInspectorVisitChange(a, { ...a })).toBe(false);
    expect(didInspectorVisitChange(closed, a)).toBe(true);
    expect(didInspectorVisitChange(a, closed)).toBe(true);
    expect(didInspectorVisitChange(loading, a)).toBe(true);
    expect(didInspectorVisitChange({ ...a, graph: { ...a.graph, createdAt: 11 } }, a)).toBe(true);
  });

  it('preserves anchored drop routing but blocks only file drops in the dock', () => {
    expect(followInspectorFileDrop('anchored', true)).toBe('canvas');
    expect(followInspectorFileDrop('anchored', false)).toBe('canvas');
    expect(followInspectorFileDrop('docked', true)).toBe('block-file');
    expect(followInspectorFileDrop('docked', false)).toBe('native');
  });

  it('keeps an editor inside this inspector focused for pointer docking, not a different widget', () => {
    const textarea = { tagName: 'TEXTAREA' } as HTMLElement;
    const title = { tagName: 'INPUT' } as HTMLElement;
    const editable = { tagName: 'DIV', isContentEditable: true } as HTMLElement;
    const another = { tagName: 'TEXTAREA' } as HTMLElement;
    const button = { tagName: 'BUTTON' } as HTMLElement;
    const label = { tagName: 'LABEL' } as HTMLElement;
    const inspector = { contains: (node: HTMLElement) => [textarea, title, editable, button, label].includes(node) } as HTMLElement;
    expect(keepInspectorEditorFocus(textarea, inspector, button)).toBe(true);
    expect(keepInspectorEditorFocus(title, inspector, button)).toBe(true);
    expect(keepInspectorEditorFocus(editable, inspector, button)).toBe(true);
    expect(keepInspectorEditorFocus(another, inspector, button)).toBe(false);
    expect(keepInspectorEditorFocus(label, inspector, button)).toBe(false);
    expect(keepInspectorEditorFocus(button, inspector, button)).toBe(false);
    expect(keepInspectorEditorFocus(null, inspector, button)).toBe(false);
  });

  it.each([undefined, 'docked'] as const)('renders one inspector sibling and separate assistant at %s', (placement) => {
    const markup = renderToStaticMarkup(createElement(CanvasWorkspace, {
      placement,
      children: createElement('div', { 'data-canvas-workspace-surface': true }, 'canvas content'),
      inspector: createElement('section', { 'data-node-inspector-region': true }, 'saved history'),
      floatingAssistant: createElement('div', {}, 'assistant content'),
    }));
    expect(markup).toContain(`data-inspector-placement="${placement ?? 'anchored'}"`);
    expect(markup.match(/data-node-inspector-region=/g)).toHaveLength(1);
    expect(markup).toMatch(/<div data-canvas-workspace-surface="true">canvas content<\/div><div class="orkeva-canvas-inspector-slot">/);
    expect(markup).toMatch(/<\/section><\/div><div class="orkeva-canvas-floating-assistant"/);
  });
});

describe('reachable constrained inspectors', () => {
  const preferred = { width: 392, height: 448 };
  it('preserves desktop anchoring but never invents canvas room', () => {
    expect(fitAnchoredInspector({ width: 1000, height: 700 }, preferred)).toEqual({ mode: 'anchored', ...preferred });
    expect(fitAnchoredInspector({ width: 380, height: 400 }, preferred)).toEqual({ mode: 'anchored', width: 356, height: 326 });
    expect(fitAnchoredInspector({ width: 212, height: 700 }, preferred).mode).toBe('viewport');
    expect(fitAnchoredInspector({ width: 688, height: 700 }, preferred, 376).mode).toBe('viewport');
    expect(fitAnchoredInspector({ width: 1000, height: 250 }, preferred).mode).toBe('viewport');
  });
  it('reserves the actual sidebar horizontally when feasible, otherwise exposes a shared ownership switch', () => {
    expect(inspectorViewportFrame(720, 257)).toEqual({ left: 257, overlapsNavigation: false });
    expect(inspectorViewportFrame(392, 168.54)).toEqual({ left: 0, overlapsNavigation: true });
    expect(inspectorViewportFrame(392, 0)).toEqual({ left: 0, overlapsNavigation: false });
    expect(inspectorViewportFrame(600, 256)).toEqual({ left: 256, overlapsNavigation: false });
    expect(inspectorViewportFrame(599, 256)).toEqual({ left: 0, overlapsNavigation: true });
    const side = viewportInspectorStyle(preferred, false, 118, inspectorViewportFrame(720, 257));
    expect(side.left).toBe('calc(257px + (100dvw - 257px) / 2)');
    expect(side.width).toBe('min(392px, calc(100dvw - 257px - 24px))');
    const covered = viewportInspectorStyle(preferred, true, 118, inspectorViewportFrame(392, 169));
    expect(covered.left).toBe('50%');
    expect(covered).toHaveProperty('bottom', 'clamp(54px, calc(100dvh - 232px), 62px)');
  });
  it('applies the same viewport limits to either panel, with a bottom dock only when necessary', () => {
    expect(needsViewportInspectorDock({ width: 212, height: 700 })).toBe(true);
    expect(needsViewportInspectorDock({ width: 392, height: 325 })).toBe(true);
    expect(needsViewportInspectorDock({ width: 392, height: 700 })).toBe(false);
    expect(needsViewportInspectorDock({ width: 900, height: 290 })).toBe(false);
    expect(viewportInspectorStyle(preferred)).toMatchObject({ width: 'min(392px, calc(100dvw - 24px))', left: '50%' });
    expect(viewportInspectorStyle(preferred, true, 118)).toMatchObject({ bottom: 'clamp(12px, calc(100dvh - 232px), 62px)' });
    expect(viewportInspectorStyle(preferred, false, 118).maxHeight).toContain('130px');
    const markup = renderToStaticMarkup(createElement(CanvasWorkspace, {
      placement: 'docked', viewportDock: true, children: 'canvas', inspector: 'inspector',
    }));
    expect(markup).toContain('data-inspector-viewport-dock="true"');
    expect(markup.match(/orkeva-canvas-inspector-slot/g)).toHaveLength(1);
  });
});
