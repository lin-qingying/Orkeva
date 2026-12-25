import { ReactFlowProvider } from '@xyflow/react';
import { GraphSchema, type EdgeKind } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EdgePopover } from './EdgePopover';

const fixture = vi.hoisted(() => ({
  graphState: null as unknown,
  locale: 'en-US' as 'en-US' | 'zh-CN',
  selectNode: vi.fn(),
  selectEdge: vi.fn(),
  pushUndo: vi.fn(),
  updateEdge: vi.fn(),
  deleteEdge: vi.fn(),
}));

vi.mock('../../stores/graphStore', () => ({
  useGraphStore: (select: (value: unknown) => unknown) => select(fixture.graphState),
}));
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (select: (value: unknown) => unknown) => select({ settings: { locale: fixture.locale } }),
}));
vi.mock('../../services/api-client', () => ({
  apiClient: { updateEdge: fixture.updateEdge, deleteEdge: fixture.deleteEdge },
}));

function renderEdge(edgeKind: EdgeKind, enabled?: boolean, locale: typeof fixture.locale = 'en-US') {
  fixture.locale = locale;
  fixture.graphState = {
    activeTaskId: 'task',
    loadingTask: false,
    getTaskVisit: () => 1,
    selectedEdgeId: 'edge',
    layoutPositions: {},
    runs: {},
    selectEdge: fixture.selectEdge,
    selectNode: fixture.selectNode,
    pushUndoEntry: fixture.pushUndo,
    graph: GraphSchema.parse({
      id: 'graph', taskId: 'task', title: 'Synthetic connection', repoPath: '/synthetic', rootGoal: 'Synthetic',
      createdAt: 1, updatedAt: 1,
      nodes: [
        { id: 'source', type: 'plan', title: 'Source', prompt: '', position: { x: 10, y: 20 }, artifact: { summary: 'Synthetic payload' } },
        { id: 'target', type: 'code', title: 'Target', prompt: '', position: { x: 400, y: 20 } },
      ],
      edges: [{ id: 'edge', source: 'source', target: 'target', edgeKind, enabled }],
    }),
  };
  return renderToStaticMarkup(<ReactFlowProvider><EdgePopover canvasSize={{ width: 640, height: 820 }} /></ReactFlowProvider>);
}

function switchTag(html: string): string {
  const control = html.match(/<button\b[^>]*\brole="switch"[^>]*>/)?.[0];
  if (!control) throw new Error('Missing connection switch');
  return control;
}

function attribute(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(` ${name}="([^"]+)"`))?.[1];
}

const disabledNotice = 'Context is not passed while this connection is disabled.';
const lineageNotice = 'Derivation links show lineage only and do not pass context.';

describe('current connection details', () => {
  it.each([
    ['en-US', 'Connection details', 'Enable connection', 'Close connection details', 'Connection kind', 'Payload mode', 'Context'],
    ['zh-CN', '连线详情', '启用连线', '关闭连线详情', '连线类型', '负载模式', '上下文输入'],
  ] as const)('exposes actual names, switch state and selected controls in %s', (locale, region, enable, close, kind, mode, context) => {
    const html = renderEdge('context', undefined, locale);
    const toggle = switchTag(html);
    const nameId = attribute(toggle, 'aria-labelledby');
    const regions = (html.match(/<div\b[^>]*>/g) ?? []).filter(tag =>
      attribute(tag, 'role') === 'region' && attribute(tag, 'aria-label') === region);
    expect(regions).toHaveLength(1);
    expect(attribute(regions[0]!, 'tabindex')).toBe('-1');
    expect(toggle).toContain('aria-checked="true"');
    expect(nameId).toBeTruthy();
    expect(html).toContain(`<span id="${nameId}" class="sr-only">${enable}</span>`);
    expect(html).toContain(`aria-label="${close}"`);
    expect(html).toContain(`role="group" aria-label="${kind}"`);
    expect(html).toContain(`role="group" aria-label="${mode}"`);
    const pressed = html.match(/<button\b[^>]*aria-pressed="true"[^>]*>.*?<\/button>/g) ?? [];
    expect(pressed).toHaveLength(2);
    expect(pressed.join('')).toContain(`>${context}</span>`);
    expect(pressed.join('')).toContain('>summary</span></button>');
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(7);
    expect(attribute(toggle, 'aria-describedby')).toBeUndefined();
    expect(fixture.updateEdge).not.toHaveBeenCalled();
    expect(fixture.deleteEdge).not.toHaveBeenCalled();
    expect(fixture.selectEdge).not.toHaveBeenCalled();
    expect(fixture.pushUndo).not.toHaveBeenCalled();
  });

  it.each(['context', 'produces', 'feedback'] as const)('does not classify an enabled %s link as lineage', (kind) => {
    const html = renderEdge(kind, true);
    expect(html).toContain('Transferred payload');
    expect(html).toContain('Synthetic payload');
    expect(html).not.toContain(lineageNotice);
    expect(html).not.toContain(disabledNotice);
  });

  it.each(['context', 'produces', 'feedback'] as const)('explains when normally context-carrying %s is disabled', (kind) => {
    const html = renderEdge(kind, false);
    const toggle = switchTag(html);
    expect(toggle).toContain('aria-checked="false"');
    expect(attribute(toggle, 'aria-describedby')).toBeTruthy();
    expect(html).toContain(`<p id="${attribute(toggle, 'aria-describedby')}"`);
    expect(html).toContain(disabledNotice);
    expect(html).not.toContain(lineageNotice);
    expect(html).not.toContain('Transferred payload');
  });

  it.each([true, false])('explains derives as lineage regardless of toggle state (%s) without hiding the state', (enabled) => {
    const html = renderEdge('derives', enabled);
    expect(switchTag(html)).toContain(`aria-checked="${enabled}"`);
    expect(html).toContain(enabled ? '>Enabled</span>' : '>Disabled</span>');
    expect(html).toContain(lineageNotice);
    expect(html).not.toContain(disabledNotice);
    expect(html).not.toContain('Transferred payload');
  });

  it('has distinct disabled and lineage descriptions in Chinese', () => {
    expect(renderEdge('feedback', false, 'zh-CN')).toContain('停用期间，这条连线不传递上下文。');
    expect(renderEdge('derives', false, 'zh-CN')).toContain('衍生连线仅展示来源关系，不传递上下文。');
  });
});
