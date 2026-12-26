import type { GraphNode, NodeType } from '@orkeva/shared';
import type { useProjectStore } from '../stores/projectStore';
import type { useTaskStore } from '../stores/taskStore';
import { getNodeDisplayRole, type NodeDisplayShape } from '../features/canvas/node-display-role';
import { NODE_TYPE_META } from '../features/canvas/theme';
import { translate, type ResolvedLocale } from '../subsystems/i18n';

/** Local command/graph matches and retained collection entries remain usable.
 * Only a confirmed read of both indexed collections permits a global empty claim. */
export function hasCompleteSearchCollections(
  projects: ReturnType<typeof useProjectStore.getState>['loadStatus'],
  tasks: ReturnType<typeof useTaskStore.getState>['loadStatus'],
): boolean {
  return projects === 'ready' && (tasks === 'ready' || tasks === 'refreshing');
}

export interface SearchableItem {
  label: string;
  group: string;
  sublabel?: string;
  /** Optional persisted identity; never infer an identity from a display name. */
  stableId?: string;
  nodeSearchAliases?: readonly string[];
}

export function nodeSearchText(node: NodeDisplayShape<string> & Pick<GraphNode, 'status' | 'meta'>, locale: ResolvedLocale) {
  const displayRole = getNodeDisplayRole(node);
  const role = Object.hasOwn(NODE_TYPE_META, displayRole)
    ? NODE_TYPE_META[displayRole as NodeType]
    : { labelZh: displayRole, labelEn: displayRole };
  const statusKey = `node.status.${node.status}` as const;
  const zh = translate('zh-CN', statusKey);
  const en = translate('en-US', statusKey);
  const branch = node.meta?.branchLabel?.trim();
  const sublabel = locale === 'zh-CN' ? `${role.labelZh} · ${zh}` : `${role.labelEn} · ${en}`;
  return {
    sublabel: branch ? `${sublabel} · ${branch}` : sublabel,
    // Preserve old raw matches. Do not index branch labels, prompts, results, or execution records.
    nodeSearchAliases: [
      `${node.type} · ${node.status}`,
      displayRole, role.labelZh, role.labelEn, zh, en,
      ...(displayRole === 'artifact' ? ['产物'] : []),
      `${role.labelZh}${zh}`, `${zh}${role.labelZh}`,
    ],
  };
}

export function filterSearchItems<T extends SearchableItem>(items: readonly T[], query: string): T[] {
  const raw = query.trim(), q = raw.toLowerCase();
  if (!q) return items.slice(0, 14);
  const terms = q.split(/\s+/u);
  const matched = items.filter((item) => {
    const fields = [item.label, item.group, ...(item.nodeSearchAliases ?? [item.sublabel ?? '']),
      ...(item.stableId !== undefined ? [item.stableId] : [])].map(value => value.toLowerCase());
    const includes = (term: string) => fields.some(value => value.includes(term));
    return includes(q) || ((item.nodeSearchAliases !== undefined || item.stableId !== undefined) && terms.every(includes));
  });
  // Exact persisted ID takes precedence over shared prefixes before the cap.
  // Keep ordinary queries and non-exact discovery in their original order.
  const exact = matched.filter(item => item.stableId === raw);
  return (exact.length ? [...exact, ...matched.filter(item => item.stableId !== raw)] : matched).slice(0, 16);
}
