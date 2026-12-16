import type { Graph, GraphNode } from '@orkeva/shared';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';

export class ForkWorkspaceError extends Error {}

/** An ID and path are an inseparable pair. Old ambiguous forks require manual review. */
export function forkMetadata(node: GraphNode) {
  const meta = node.meta;
  if (!meta?.forkRootId && !meta?.worktreePath && !meta?.branchLabel && !node.id.includes('_fork_')) {
    return undefined;
  }
  if (!meta?.forkRootId || !meta.worktreePath) {
    throw new ForkWorkspaceError('该分叉没有可靠的工作树绑定，请保留原文件并重新分叉。');
  }
  return {
    forkRootId: meta.forkRootId,
    worktreePath: meta.worktreePath,
    branchLabel: meta.branchLabel,
    worktreeApplied: meta.worktreeApplied,
  };
}

function parents(graph: Graph, node: GraphNode) {
  const ids = new Set(graph.edges
    .filter((edge) => edge.target === node.id && edge.enabled !== false && edge.edgeKind !== 'derives')
    .map((edge) => edge.source));
  if (node.spawnedBy) ids.add(node.spawnedBy);
  return graph.nodes.filter((candidate) => ids.has(candidate.id));
}

function equalFork(a: ReturnType<typeof forkMetadata>, b: ReturnType<typeof forkMetadata>) {
  return a?.forkRootId === b?.forkRootId && a?.worktreePath === b?.worktreePath;
}

const ambiguous = '不能将不同分叉的工作区自动合并，请先选择要采纳的分叉。';

/** Resolve dependencies before publishing a batch, independent of the order of temporary IDs. */
export function bindBatchForks(graph: Graph, created: GraphNode[]) {
  const pending = new Set(created);
  const visit = (node: GraphNode) => {
    if (!pending.delete(node)) return;
    for (const parent of parents(graph, node)) {
      visit(parent);
      const binding = forkMetadata(parent);
      if (!binding) continue;
      if (node.meta?.forkRootId && !equalFork(forkMetadata(node), binding)) {
        throw new ForkWorkspaceError(ambiguous);
      }
      node.meta = { ...node.meta, ...binding };
    }
  };
  for (const node of created) visit(node);
}

/** Never assume that a legacy descendant without a path belongs to the main checkout. */
export async function resolveNodeWorkspace(
  graph: Graph,
  node: GraphNode,
  worktrees: WorktreeManager | undefined,
): Promise<string> {
  const expected = forkMetadata(node);
  const seen = new Set<string>();
  const queue = [node];
  while (queue.length) {
    const current = queue.pop()!;
    if (seen.has(current.id)) continue;
    seen.add(current.id);
    const binding = forkMetadata(current);
    if (binding && !equalFork(expected, binding)) throw new ForkWorkspaceError(ambiguous);
    queue.push(...parents(graph, current));
  }
  if (!expected) return graph.repoPath;
  if (!worktrees) throw new ForkWorkspaceError('工作树服务不可用，已停止分叉操作。');
  if (expected.worktreeApplied) {
    throw new ForkWorkspaceError('该分叉已采纳。若要继续修改，请基于当前项目重新分叉。');
  }
  try {
    return await worktrees.requireOwnedFork(
      graph.repoPath, graph.taskId, expected.forkRootId, expected.worktreePath,
    );
  } catch (cause) {
    throw new ForkWorkspaceError('分叉工作树不可用、已变更或不属于当前任务，已停止操作。', { cause });
  }
}
