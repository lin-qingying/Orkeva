import type { Graph } from '@orkeva/shared';
import { disambiguateActionTargets } from '../../components/ui/action-target-names';
import { isProtectedEditorKey } from '../../components/ui/editor-composition';
import { canvasNodeTargetName } from './node-action-target';

export function isCanvasEdgeWrapper(target: EventTarget | null): target is SVGGElement {
  return target instanceof SVGElement && target.matches('g.react-flow__edge[data-id][tabindex="0"]');
}

export function isPlainEdgeInspectionKey(event: KeyboardEvent): boolean {
  return event.type === 'keydown' && (event.key === 'Enter' || event.key === ' ') &&
    !event.defaultPrevented && !isProtectedEditorKey(event) &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

/** Human endpoint names, rather than implementation IDs; parallel connections remain distinct. */
export function canvasEdgeTargetNames(graph: Pick<Graph, 'nodes' | 'edges'>, isZh: boolean): Map<string, string> {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const name = (id: string) => {
    const node = byId.get(id);
    return node ? canvasNodeTargetName(graph.nodes, node, isZh) : id;
  };
  const descriptions = graph.edges.map(edge => {
    const from = name(edge.source), to = name(edge.target);
    const base = isZh ? `从 ${from} 到 ${to} 的连线` : `Connection from ${from} to ${to}`;
    return edge.label?.trim() ? base + ' · ' + edge.label.trim() : base;
  });
  const unique = disambiguateActionTargets(descriptions, {
    unnamed: position => isZh ? `连线 ${position}` : `Connection ${position}`,
    duplicate: (label, position) => isZh ? `${label}（连线 ${position}）` : `${label} (connection ${position})`,
  });
  return new Map(graph.edges.map((edge, index) => [edge.id, unique[index]!]));
}

export const edgeInspectionAriaDescriptions = {
  'zh-CN': '按 Enter 或空格查看此连线的详情。如有自定义快捷键，则优先执行快捷键。使用详情中的操作修改连线。',
  'en-US': 'Press Enter or Space to inspect this connection unless a configured shortcut owns the key. Use the connection details to edit it.',
} as const;

/** A horizontal SVG path can have exactly zero height and still be focusable and painted. */
export function edgeOriginInCanvas(origin: DOMRect, canvas: DOMRect): boolean {
  return (origin.width > 0 || origin.height > 0) && origin.right >= canvas.left && origin.left <= canvas.right &&
    origin.bottom >= canvas.top && origin.top <= canvas.bottom;
}
