import { GraphSchema, NodeSchema, type Graph, type GraphNode } from '@orkeva/shared';
import { ReactFlowProvider } from '@xyflow/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenuPanel } from '../../components/ui/ContextMenu';
import { apiClient } from '../../services/api-client';
import type { useGraphStore } from '../../stores/graphStore';
import { translate, type ResolvedLocale, type TranslationKey } from '../../subsystems/i18n';
import { NodePopover } from '../inspector/NodePopover';
import { canvasNodeContextMenuItems } from './node-context-menu-items';

const fixtures = vi.hoisted(() => ({
  locale: 'en-US' as ResolvedLocale,
  state: {} as Partial<ReturnType<typeof useGraphStore.getState>>,
}));

// SSR reads the synthetic selection. Production component, i18n strings and menu rendering stay real.
vi.mock('../../stores/graphStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/graphStore')>();
  return {
    ...actual,
    useGraphStore: Object.assign(
      (select: (state: ReturnType<typeof useGraphStore.getState>) => unknown) =>
        select({ ...actual.useGraphStore.getInitialState(), ...fixtures.state }),
      actual.useGraphStore,
    ),
  };
});

vi.mock('../../subsystems/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../subsystems/i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      locale: fixtures.locale,
      t: (key: TranslationKey) => actual.translate(fixtures.locale, key),
    }),
  };
});

function node(type: GraphNode['type'], nodeKind?: GraphNode['nodeKind'], status: GraphNode['status'] = 'pending') {
  return NodeSchema.parse({ id: 'selected', title: 'Selected node', type, nodeKind, status,
    prompt: '', position: { x: 30, y: 80 } });
}

function graphFor(node: GraphNode) {
  return GraphSchema.parse({ id: 'g', taskId: 'task', title: 'Canvas', repoPath: '', rootGoal: '',
    nodes: [node], edges: [], createdAt: 10, updatedAt: 10 });
}

function renderDetails(node: GraphNode, graph = graphFor(node)) {
  fixtures.state = { graph, activeTaskId: graph.taskId, selectedNodeId: node.id };
  return renderToStaticMarkup(<ReactFlowProvider>
    <NodePopover canvasSize={{ width: 1300, height: 850 }} />
  </ReactFlowProvider>);
}

function rightClickMenu(node: GraphNode, graph: Graph = graphFor(node)) {
  const openNodeComposer = vi.fn();
  const onDelete = vi.fn();
  const items = canvasNodeContextMenuItems({
    activeTaskId: graph.taskId, graph, target: node, isZh: fixtures.locale === 'zh-CN',
    t: (key) => translate(fixtures.locale, key), openNodeComposer, onDelete,
  });
  const markup = renderToStaticMarkup(<ContextMenuPanel x={16} y={24} items={items} onClose={() => {}} />);
  return { items, markup, openNodeComposer, onDelete };
}

afterEach(() => vi.restoreAllMocks());

describe.each([
  { locale: 'en-US', run: 'Run', rerun: 'Rerun', append: 'Append' },
  { locale: 'zh-CN', run: '运行', rerun: '重跑', append: '追加下游' },
] as const)('Group run affordances ($locale)', ({ locale, run, rerun, append }) => {
  const groups = [
    ['current Group', 'group', 'group', 'pending'],
    ['legacy Group', 'group', undefined, 'failed'],
    ['Group display kind', 'code', 'group', 'pending'],
  ] as const;

  it.each(groups)('omits the generic action in the %s inspector without removing other actions', (_, type, kind, status) => {
    fixtures.locale = locale;
    const details = renderDetails(node(type, kind, status));
    expect(details).not.toContain('>' + run + '</span>');
    expect(details).not.toContain('>' + rerun + '</span>');
    expect(details).toContain('>' + append + '</span>');
    expect(details).toContain('>' + translate(locale, 'canvas.fork') + '</span>');
  });

  it.each(groups)('omits the generic action in the %s right-click menu without removing other actions', (_, type, kind, status) => {
    fixtures.locale = locale;
    const group = node(type, kind, status);
    const rerunRequest = vi.spyOn(apiClient, 'rerunNode').mockResolvedValue({ ok: true });
    const menu = rightClickMenu(group);
    expect(menu.markup).not.toContain('>' + rerun + '</span>');
    expect(menu.markup).toContain('>' + append + '</span>');
    expect(menu.items.map(({ id }) => id)).toEqual(['fork', 'append', 'delete']);
    menu.items.find(({ id }) => id === 'append')?.onSelect();
    expect(menu.openNodeComposer).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'append', parentNodeId: group.id,
    }));
    expect(rerunRequest).not.toHaveBeenCalled();
  });

  it('preserves Run and Rerun for ordinary Code and the original right-click action', () => {
    fixtures.locale = locale;
    const ready = node('code', 'process');
    expect(renderDetails(ready)).toContain('>' + run + '</span>');
    expect(renderDetails(node('code', 'process', 'failed'))).toContain('>' + rerun + '</span>');
    const rerunRequest = vi.spyOn(apiClient, 'rerunNode').mockResolvedValue({ ok: true });
    const menu = rightClickMenu(ready);
    expect(menu.markup).toContain('>' + rerun + '</span>');
    expect(menu.items.map(({ id }) => id)).toEqual(['rerun', 'fork', 'append', 'delete']);
    menu.items[0]!.onSelect();
    expect(rerunRequest).toHaveBeenCalledExactlyOnceWith('task', ready.id);
  });

  it('does not mistake an artifact produced by a runnable step for a Group', () => {
    fixtures.locale = locale;
    const output = node('write', 'artifact', 'completed');
    expect(renderDetails(output)).toContain('>' + rerun + '</span>');
    expect(rightClickMenu(output).markup).toContain('>' + rerun + '</span>');
  });
});
