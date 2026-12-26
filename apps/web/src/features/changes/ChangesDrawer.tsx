import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode, WorkspaceGitFileChange } from '@orkeva/shared';
import { ExternalLink, FileDiff, GitBranch, History, RefreshCw, RotateCcw, X } from 'lucide-react';
import { isCurrentActiveProjectScope, useActiveProjectScope } from '../projects/active-project-scope';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { FullPathText } from '../../components/ui/FullPathText';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { Dialog } from '../../components/ui/Dialog';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { formatCostUsd, formatTokens } from '../canvas/theme';
import { DiffViewer } from '../inspector/DiffViewer';
import { currentChangesAvailability, useChangesAvailability } from './changes-availability';
import { CheckpointRestoreAction, subscribeCheckpointRestored } from './CheckpointRestoreAction';
import { canvasNodeTargetName, namedCanvasAction } from '../canvas/node-action-target';
import { isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas/canvas-task-visit';

type NavigationTarget = Readonly<{ visit: CanvasTaskVisit; nodeId: string }>;

function isCurrentNavigation(target: NavigationTarget) {
  const route = useLayoutStore.getState().route;
  const state = useGraphStore.getState();
  return route.kind === 'task' && route.taskId === target.visit.taskId &&
    isCurrentCanvasTaskVisit(target.visit, state) && state.graph?.nodes.some(node => node.id === target.nodeId);
}

/** Both drawer views use the same target-aware action. The short tooltip does
 * not repeat an arbitrarily long title; the accessible name includes it all. */
function ChangesNodeNavigationAction({ node, target, titleOnly, onNavigate }: {
  node: GraphNode; target: string; titleOnly?: boolean; onNavigate: (nodeId: string) => void;
}) {
  const { t, locale } = useI18n();
  const label = t('changes.locateNode');
  return <ActionButton label={label} aria-label={namedCanvasAction(label, target, locale === 'zh-CN')}
    variant={titleOnly ? 'plain' : 'ghost'} size={titleOnly ? 'auto' : 'xs'} touchTarget="comfortable"
    className={titleOnly
      ? 'min-w-0 cursor-pointer break-all text-left text-ui-13px font-medium text-[var(--text-primary)] hover:text-[var(--accent)]'
      : undefined}
    onClick={() => onNavigate(node.id)}>
    {titleOnly ? target : label}
  </ActionButton>;
}

type RepoScope = { taskId: string; projectId: string; projectVersion: number; visit: number };
type RepoRead = RepoScope & (
  | { status: 'pending' }
  | { status: 'success'; changes: WorkspaceGitFileChange[]; diff: string }
  | { status: 'error'; detail?: string }
);

export function ChangesDrawer() {
  const { t, locale } = useI18n();
  const open = useLayoutStore((s) => s.changesDrawerOpen);
  const setOpen = useLayoutStore((s) => s.setChangesDrawerOpen);
  const { taskId, graph, project: activeProject, enabled } = useChangesAvailability();
  const projectScope = useActiveProjectScope();
  const projectId = projectScope?.project.id;
  const projectVersion = projectScope?.version;
  const visit = useGraphStore(state => state.getTaskVisit());
  const navigation = useRef<NavigationTarget | null>(null);

  const close = () => {
    navigation.current = null;
    setOpen(false);
  };
  const navigate = (nodeId: string) => {
    if (!taskId || !graph || !useLayoutStore.getState().changesDrawerOpen) return;
    const origin = { nodeId, visit: { taskId, visit, graphId: graph.id, graphCreatedAt: graph.createdAt } };
    if (!isCurrentNavigation(origin)) return;
    navigation.current = origin;
    useGraphStore.getState().selectNode(nodeId);
    setOpen(false);
  };
  const resolveExitFocus = (doc: Document) => {
    const target = navigation.current;
    navigation.current = null;
    if (!target || useLayoutStore.getState().changesDrawerOpen || !isCurrentNavigation(target) ||
        useGraphStore.getState().selectedNodeId !== target.nodeId) return null;
    return doc.querySelector<HTMLElement>('[data-node-inspector-region="' + CSS.escape(target.nodeId) + '"]');
  };

  const [tab, setTab] = useState<'graph_diff' | 'repo_git' | 'checkpoints'>('graph_diff');
  const [repoRead, setRepoRead] = useState<RepoRead | null>(null);
  const repoRequest = useRef(0);

  const refreshRepoGit = useCallback(() => {
    if (!taskId || !projectId || projectVersion === undefined) return;
    const matchesCurrent = () => {
      const target = currentChangesAvailability();
      return useLayoutStore.getState().changesDrawerOpen && target.taskId === taskId &&
        target.project?.id === projectId && isCurrentActiveProjectScope(projectScope) && useGraphStore.getState().getTaskVisit() === visit;
    };
    if (!matchesCurrent()) return;
    const scope = { taskId, projectId, projectVersion, visit };
    const request = ++repoRequest.current;
    setRepoRead({ ...scope, status: 'pending' });
    const isCurrent = () => repoRequest.current === request && matchesCurrent();
    void apiClient.getProjectGitChanges(projectId)
      .then(({ changes, diff }) => {
        if (isCurrent()) setRepoRead({ ...scope, status: 'success', changes, diff });
      })
      .catch((err) => {
        if (isCurrent()) setRepoRead({ ...scope, status: 'error', detail: err instanceof Error ? err.message : undefined });
      });
  }, [taskId, projectId, projectVersion, visit]);

  useEffect(() => {
    setRepoRead(null);
    if (open) refreshRepoGit();
    return () => { repoRequest.current++; };
  }, [open, refreshRepoGit]);

  useEffect(() => subscribeCheckpointRestored(refreshRepoGit), [refreshRepoGit]);

  useEffect(() => {
    if (open && !enabled) setOpen(false);
  }, [open, enabled, setOpen]);

  const currentRepo = repoRead?.taskId === taskId && repoRead.projectId === projectId && repoRead.projectVersion === projectVersion && repoRead.visit === visit
    ? repoRead : null;
  const repoResult = currentRepo?.status === 'success' ? currentRepo : null;
  const repoProblem = currentRepo?.status === 'error' ? currentRepo : null;
  const repoPending = !repoResult && !repoProblem;
  const repoLabel = repoResult ? `${t('changes.repoGit')} (${repoResult.changes.length})` : t('changes.repoGit');
  const visibleTab = !graph ? 'repo_git' : !activeProject && tab === 'repo_git' ? 'graph_diff' : tab;

  const diffNodes = useMemo(
    () => (graph?.nodes ?? []).filter((n) => Boolean(n.artifact?.diff)),
    [graph],
  );
  const checkpointNodes = useMemo(
    () => (graph?.nodes ?? []).filter((n) => Boolean(n.artifact?.gitCheckpoint)),
    [graph],
  );
  const usageTotals = useMemo(() => {
    let tokens = 0;
    let costUsd = 0;
    for (const n of graph?.nodes ?? []) {
      tokens += n.tokensUsed ?? 0;
      costUsd += n.costUsd ?? 0;
    }
    return { tokens, costLabel: formatCostUsd(costUsd) };
  }, [graph]);

  if (!open || !enabled) return null;

  return (
    <Dialog open presentation="drawer" hideHeader ariaLabel={t('changes.title')}
      onClose={close} resolveExitFocus={resolveExitFocus} maxWidthClass="max-w-[min(560px,92vw)]">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-w-0 shrink-0 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <h2 className="min-w-0 break-words text-ui-14px font-semibold text-[var(--text-primary)]">
                {t('changes.title')}
              </h2>
              {usageTotals.tokens > 0 && (
                <span className="tabular-nums rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-ui-10px text-[var(--text-muted)]">
                  {formatTokens(usageTotals.tokens)}
                  {usageTotals.costLabel ? ` · ${usageTotals.costLabel}` : ''}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeProject && (
                <ActionButton label={t('common.openInIde')} icon={<ExternalLink className="h-3 w-3 shrink-0" />}
                  variant="secondary" size="xs" onClick={() => { if (isCurrentActiveProjectScope(projectScope)) platformBridge.openInExternalIde(activeProject.repoPath); }} />
              )}
              <IconButton
                size="sm"
                data-dialog-initial-focus=""
                label={t('common.close')}
                icon={<X className="h-4 w-4" />}
                onClick={close}
              />
            </div>
          </div>
          {activeProject && (
            <ScrollableReadingRegion label={t('project.pathLabel')} resetKey={activeProject.repoPath}
              className="mt-1 max-h-24 rounded-sm font-mono text-ui-11px text-[var(--text-muted)]">
              <FullPathText path={activeProject.repoPath} />
            </ScrollableReadingRegion>
          )}
        </div>

        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] px-5 pt-2">
          {[
            { id: 'graph_diff' as const, label: `${t('changes.graphDiff')} (${diffNodes.length})`, icon: FileDiff },
            { id: 'repo_git' as const, label: repoLabel, icon: GitBranch },
            { id: 'checkpoints' as const, label: `${t('changes.checkpoints')} (${checkpointNodes.length})`, icon: History },
          ].filter(item => item.id === 'repo_git' ? activeProject : graph).map((item) => {
            const Icon = item.icon;
            const active = visibleTab === item.id;
            return (
              <ActionButton label={item.label} icon={<Icon className="h-3.5 w-3.5" />}
                key={item.id}
                variant="plain"
                aria-pressed={active}
                onClick={() => setTab(item.id)}
                className={`relative flex cursor-pointer items-center gap-1.5 px-3 py-2 text-ui-12px font-medium transition ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <span>{item.label}</span>
                {active && (
                  <span aria-hidden="true" className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent)]" />
                )}
              </ActionButton>
            );
          })}
          {visibleTab === 'repo_git' && activeProject && !repoProblem && (
            <IconButton size="xs" className="ml-auto" label={t('changes.refreshRepo')}
              icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={refreshRepoGit} disabled={repoPending} />
          )}
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5">
          {visibleTab === 'graph_diff' && (
            <div className="space-y-4">
              {diffNodes.length === 0 ? (
                <p className="py-10 text-center text-ui-12-5px text-[var(--text-muted)]">
                  {t('changes.noGraphDiff')}
                </p>
              ) : (
                diffNodes.map((n) => (
                  <div key={JSON.stringify([visit, graph?.id, graph?.createdAt, n.id])} className="space-y-2">
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <ChangesNodeNavigationAction node={n} target={canvasNodeTargetName(graph?.nodes, n, locale === 'zh-CN')}
                        titleOnly onNavigate={navigate} />
                      <span className="shrink-0 tabular-nums font-mono text-ui-11px">
                        <span className="text-emerald-500">+{n.artifact?.insertions ?? 0}</span>{' '}
                        <span className="text-rose-500">-{n.artifact?.deletions ?? 0}</span>
                      </span>
                    </div>
                    {n.artifact?.diff && <DiffViewer diff={n.artifact.diff} />}
                  </div>
                ))
              )}
            </div>
          )}

          {visibleTab === 'repo_git' && (
            <div className="space-y-3">
              {repoPending && (
                <p role="status" className="py-10 text-center text-ui-12-5px text-[var(--text-muted)]">
                  {t('changes.loadingRepo')}
                </p>
              )}
              {repoProblem && (
                <div className="space-y-2 rounded-xl border border-rose-500/25 bg-rose-500/8 px-3.5 py-3">
                  <div role="alert" className="text-ui-12px text-rose-500">
                    <p>{t('changes.repoReadError')}</p>
                    {repoProblem.detail && <p className="mt-1 break-words text-[var(--text-muted)]">{repoProblem.detail}</p>}
                  </div>
                  <Button variant="secondary" size="xs" onClick={refreshRepoGit}>{t('changes.retryRepo')}</Button>
                </div>
              )}
              {repoResult && (repoResult.changes.length === 0 && !repoResult.diff ? (
                <p className="py-10 text-center text-ui-12-5px text-[var(--text-muted)]">
                  {t('changes.cleanRepo')}
                </p>
              ) : (
                <>
                  {repoResult.changes.length > 0 && (
                    <div className="space-y-1">
                      {repoResult.changes.map((ch) => (
                        <div
                          key={ch.path}
                          className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-ui-11-5px"
                        >
                          <span className="truncate text-[var(--text-primary)]">{ch.path}</span>
                          <span className="ml-2 shrink-0 text-ui-10-5px text-amber-500">{ch.status}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {repoResult.diff && <DiffViewer diff={repoResult.diff} />}
                </>
              ))}
            </div>
          )}

          {visibleTab === 'checkpoints' && (
            <div className="space-y-2">
              {checkpointNodes.length === 0 ? (
                <p className="py-10 text-center text-ui-12-5px text-[var(--text-muted)]">
                  {t('changes.noCheckpoints')}
                </p>
              ) : (
                checkpointNodes.map((n) => (
                  <div
                    key={JSON.stringify([visit, graph?.id, graph?.createdAt, n.id])}
                    className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1 basis-32">
                      <div className="break-all text-ui-12-5px font-medium text-[var(--text-primary)]">
                        {canvasNodeTargetName(graph?.nodes, n, locale === 'zh-CN')}
                      </div>
                      <div className="mt-0.5 break-all font-mono text-ui-11px text-[var(--text-muted)]">
                        {n.artifact?.gitCheckpoint}
                      </div>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <CheckpointRestoreAction node={n} icon={<RotateCcw className="h-3 w-3" />} />
                      <ChangesNodeNavigationAction node={n} target={canvasNodeTargetName(graph?.nodes, n, locale === 'zh-CN')}
                        onNavigate={navigate} />
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
