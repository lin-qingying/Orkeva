import type { GraphNode } from '@orkeva/shared';
import { disambiguateActionTargets } from '../../components/ui/action-target-names';
import { useGraphStore } from '../../stores/graphStore';

type NamedNode = Pick<GraphNode, 'id' | 'title'>;
type TargetNames = { en: ReadonlyMap<string, string>; zh: ReadonlyMap<string, string> };

// A graph snapshot is shared by all XYFlow node renderers. Derive its name
// lookup once instead of repeatedly scanning all nodes per rendered action.
const snapshots = new WeakMap<readonly NamedNode[], TargetNames>();

export function canvasNodeTargetName(nodes: readonly NamedNode[] | undefined, node: NamedNode, isZh: boolean): string {
  if (nodes) {
    let targets = snapshots.get(nodes);
    if (!targets) {
      const titles = nodes.map(entry => entry.title);
      const targetMap = (names: string[]) => new Map(nodes.map((entry, index) => [entry.id, names[index]!]));
      targets = {
        en: targetMap(disambiguateActionTargets(titles, {
          unnamed: position => `Unnamed node ${position}`,
          duplicate: (title, position) => `${title} (node ${position})`,
        })),
        zh: targetMap(disambiguateActionTargets(titles, {
          unnamed: position => `未命名节点 ${position}`,
          duplicate: (title, position) => `${title}（节点 ${position}）`,
        })),
      };
      snapshots.set(nodes, targets);
    }
    const found = targets[isZh ? 'zh' : 'en'].get(node.id);
    if (found) return found;
  }
  return node.title.trim() || (isZh ? '未命名节点' : 'Unnamed node');
}

export function useCanvasNodeActionTarget(node: NamedNode, isZh: boolean): string {
  return useGraphStore(state => canvasNodeTargetName(state.graph?.nodes, node, isZh));
}

export function namedCanvasAction(action: string, target: string, isZh: boolean): string {
  return isZh ? `${action}：${target}` : `${action}: ${target}`;
}
