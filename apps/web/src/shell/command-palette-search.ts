import type { GraphNode, NodeType } from '@orkeva/shared';
import { getNodeDisplayRole, type NodeDisplayShape } from '../features/canvas/node-display-role';
import { NODE_TYPE_META } from '../features/canvas/theme';
import { translate, type ResolvedLocale } from '../subsystems/i18n';

export interface PaletteSearchItem {
  label: string;
  group: string;
  sublabel?: string;
  nodeSearchAliases?: readonly string[];
}

export function nodePaletteText(node: NodeDisplayShape<string> & Pick<GraphNode, 'status' | 'meta'>, locale: ResolvedLocale) {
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

export function filterPaletteItems<T extends PaletteSearchItem>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 14);
  const terms = q.split(/\s+/u);
  return items.filter((item) => {
    const fields = [item.label, item.group, ...(item.nodeSearchAliases ?? [item.sublabel ?? ''])]
      .map((value) => value.toLowerCase());
    const includes = (term: string) => fields.some((value) => value.includes(term));
    return includes(q) || (item.nodeSearchAliases !== undefined && terms.every(includes));
  }).slice(0, 16);
}
