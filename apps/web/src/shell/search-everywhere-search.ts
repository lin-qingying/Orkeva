import type { GraphNode, NodeType, Project, TaskSummary } from '@orkeva/shared';
import type { useProjectStore } from '../stores/projectStore';
import type { useTaskStore } from '../stores/taskStore';
import { getNodeDisplayRole, type NodeDisplayShape } from '../features/canvas/node-display-role';
import { NODE_TYPE_META } from '../features/canvas/theme';
import { translate, type ResolvedLocale, type TranslationKey } from '../subsystems/i18n';
import { projectPresentationOptions } from '../features/projects/project-presentation';
import { sidebarTargetNames } from './sidebar-target-names';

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
  /** Visible contextual aliases that permit a multi-field word query. */
  searchAliases?: readonly string[];
}

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

export interface TaskSearchText extends SearchableItem {
  taskTitle: string;
  taskProjectLabel: string;
  projectInName: boolean;
}

/** Build labels from the complete current collections, not the filtered
 * result subset. A missing assigned project is never the null-project state.
 * Same named projects use the shared shortest path suffix presentation;
 * remaining identical visible contexts reuse the shared task/target names. */
export function taskSearchText(
  tasks: readonly TaskSummary[],
  projects: readonly Project[],
  projectStatus: ReturnType<typeof useProjectStore.getState>['loadStatus'],
  t: Translate,
): TaskSearchText[] {
  const presented = projectPresentationOptions(projects);
  const projectNames = sidebarTargetNames(
    presented.map(({ project, pathLabel }) => [project.name, pathLabel].filter(Boolean).join(' · ')),
    'project', t,
  );
  const contextByProject = new Map(presented.map(({ project }, i) => [
    project.id, t('cmd.taskProjectContext', { project: projectNames[i]! }),
  ]));
  const contexts = tasks.map(task => task.projectId === null ? t('sidebar.unassigned')
    : contextByProject.get(task.projectId) ?? t(projectStatus === 'ready' ? 'cmd.taskProjectUnavailable' : 'cmd.taskProjectUnconfirmed'));
  const key = (value: string) => value.trim().normalize().toLowerCase();
  const contextGroups = new Map<string, number[]>();
  const titleCounts = new Map<string, number>();
  tasks.forEach((task, index) => {
    const context = key(contexts[index]!);
    const indexes = contextGroups.get(context) ?? [];
    indexes.push(index);
    contextGroups.set(context, indexes);
    const title = key(task.title);
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  });
  const taskNames: string[] = [];
  for (const indexes of contextGroups.values()) {
    const names = sidebarTargetNames(indexes.map(i => tasks[i]!.title), 'task', t);
    indexes.forEach((index, i) => { taskNames[index] = names[i]!; });
  }
  return tasks.map((task, i) => {
    const taskTitle = taskNames[i]!, taskProjectLabel = contexts[i]!;
    const projectInName = (titleCounts.get(key(task.title)) ?? 0) > 1;
    const sublabel = `${task.nodeCount} · ${task.status}`;
    return {
      taskTitle, taskProjectLabel, projectInName,
      label: projectInName ? `${taskTitle} · ${taskProjectLabel}` : taskTitle,
      group: t('cmd.group.tasks'),
      sublabel,
      searchAliases: [task.title, taskTitle, taskProjectLabel, sublabel],
    };
  });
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
      ...(item.searchAliases ?? []),
      ...(item.stableId !== undefined ? [item.stableId] : [])].map(value => value.toLowerCase());
    const includes = (term: string) => fields.some(value => value.includes(term));
    return includes(q) || ((item.nodeSearchAliases !== undefined || item.searchAliases !== undefined || item.stableId !== undefined) && terms.every(includes));
  });
  // Exact persisted ID takes precedence over shared prefixes before the cap.
  // Keep ordinary queries and non-exact discovery in their original order.
  const exact = matched.filter(item => item.stableId === raw);
  return (exact.length ? [...exact, ...matched.filter(item => item.stableId !== raw)] : matched).slice(0, 16);
}
