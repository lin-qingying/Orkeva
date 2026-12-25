import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceGitFileChange } from '@orkeva/shared';
import { ExternalLink, FileDiff, GitBranch, History, RefreshCw, RotateCcw, X } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog } from '../../components/ui/Dialog';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { formatCostUsd, formatTokens } from '../canvas/theme';
import { DiffViewer } from '../inspector/DiffViewer';
import { currentChangesAvailability, useChangesAvailability } from './changes-availability';

type RepoScope = { taskId: string; projectId: string; visit: number };
type RepoRead = RepoScope & (
  | { status: 'pending' }
  | { status: 'success'; changes: WorkspaceGitFileChange[]; diff: string }
  | { status: 'error'; detail?: string }
);

export function ChangesDrawer() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const open = useLayoutStore((s) => s.changesDrawerOpen);
  const setOpen = useLayoutStore((s) => s.setChangesDrawerOpen);
  const { taskId, graph, project: activeProject, enabled } = useChangesAvailability();
  const projectId = activeProject?.id;
  const visit = useGraphStore(state => state.getTaskVisit());
  const selectNode = useGraphStore((s) => s.selectNode);

  const [tab, setTab] = useState<'graph_diff' | 'repo_git' | 'checkpoints'>('graph_diff');
  const [repoRead, setRepoRead] = useState<RepoRead | null>(null);
  const repoRequest = useRef(0);
  const [pendingRestoreNodeId, setPendingRestoreNodeId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const refreshRepoGit = useCallback(() => {
    if (!taskId || !projectId) return;
    const matchesCurrent = () => {
      const target = currentChangesAvailability();
      return useLayoutStore.getState().changesDrawerOpen && target.taskId === taskId &&
        target.project?.id === projectId && useGraphStore.getState().getTaskVisit() === visit;
    };
    if (!matchesCurrent()) return;
    const scope = { taskId, projectId, visit };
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
  }, [taskId, projectId, visit]);

  useEffect(() => {
    setRepoRead(null);
    if (open) refreshRepoGit();
    return () => { repoRequest.current++; };
  }, [open, refreshRepoGit]);

  useEffect(() => {
    if (open && !enabled) setOpen(false);
  }, [open, enabled, setOpen]);

  const currentRepo = repoRead?.taskId === taskId && repoRead.projectId === projectId && repoRead.visit === visit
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
      onClose={() => setOpen(false)} maxWidthClass="max-w-[min(560px,92vw)]">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-w-0 shrink-0 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <h2 className="min-w-0 break-words text-[14px] font-semibold text-[var(--text-primary)]">
                {t('changes.title')}
              </h2>
              {usageTotals.tokens > 0 && (
                <span className="tabular-nums rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {formatTokens(usageTotals.tokens)}
                  {usageTotals.costLabel ? ` · ${usageTotals.costLabel}` : ''}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeProject && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => platformBridge.openInExternalIde(activeProject.repoPath)}
                >
                  <ExternalLink aria-hidden className="h-3 w-3 shrink-0" />
                  <span>{t('common.openInIde')}</span>
                </Button>
              )}
              <IconButton
                size="sm"
                data-dialog-initial-focus=""
                label={t('common.close')}
                icon={<X className="h-4 w-4" />}
                onClick={() => setOpen(false)}
              />
            </div>
          </div>
          {activeProject && (
            <div role="region" aria-label={t('project.pathLabel')} tabIndex={0}
              className="mt-1 max-h-24 min-w-0 select-text overflow-y-auto break-all rounded-sm font-mono text-[11px] text-[var(--text-muted)] focus-visible:outline-1 focus-visible:outline-[var(--accent)]">
              {activeProject.repoPath}
            </div>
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
              <Button
                key={item.id}
                variant="plain"
                aria-pressed={active}
                onClick={() => setTab(item.id)}
                className={`relative flex cursor-pointer items-center gap-1.5 px-3 py-2 text-[12px] font-medium transition ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
                {active && (
                  <span className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent)]" />
                )}
              </Button>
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
                <p className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('changes.noGraphDiff')}
                </p>
              ) : (
                diffNodes.map((n) => (
                  <div key={n.id} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => {
                          selectNode(n.id);
                          setOpen(false);
                        }}
                        className="cursor-pointer text-[13px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                      >
                        {n.title}
                      </button>
                      <span className="tabular-nums font-mono text-[11px]">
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
                <p role="status" className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('changes.loadingRepo')}
                </p>
              )}
              {repoProblem && (
                <div className="space-y-2 rounded-xl border border-rose-500/25 bg-rose-500/8 px-3.5 py-3">
                  <div role="alert" className="text-[12px] text-rose-500">
                    <p>{t('changes.repoReadError')}</p>
                    {repoProblem.detail && <p className="mt-1 break-words text-[var(--text-muted)]">{repoProblem.detail}</p>}
                  </div>
                  <Button variant="secondary" size="xs" onClick={refreshRepoGit}>{t('changes.retryRepo')}</Button>
                </div>
              )}
              {repoResult && (repoResult.changes.length === 0 && !repoResult.diff ? (
                <p className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('changes.cleanRepo')}
                </p>
              ) : (
                <>
                  {repoResult.changes.length > 0 && (
                    <div className="space-y-1">
                      {repoResult.changes.map((ch) => (
                        <div
                          key={ch.path}
                          className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[11.5px]"
                        >
                          <span className="truncate text-[var(--text-primary)]">{ch.path}</span>
                          <span className="ml-2 shrink-0 text-[10.5px] text-amber-500">{ch.status}</span>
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
                <p className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('changes.noCheckpoints')}
                </p>
              ) : (
                checkpointNodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        {n.title}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {n.artifact?.gitCheckpoint}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={restoring}
                        onClick={() => setPendingRestoreNodeId(n.id)}
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>{t('changes.restoreCheckpoint')}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          selectNode(n.id);
                          setOpen(false);
                        }}
                      >
                        {t('changes.locateNode')}
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingRestoreNodeId)}
        title={t('changes.restoreTitle')}
        description={t('changes.restoreDesc')}
        confirmLabel={t('changes.restoreCheckpoint')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingRestoreNodeId(null)}
        onConfirm={() => {
          if (!taskId || !checkpointNodes.some(node => node.id === pendingRestoreNodeId) || !pendingRestoreNodeId) return;
          const nodeId = pendingRestoreNodeId;
          setPendingRestoreNodeId(null);
          setRestoring(true);
          void apiClient
            .restoreCheckpoint(taskId, nodeId)
            .then((res) => {
              notify(
                t('changes.restored', {
                  restored: res.restoredFiles.length,
                  deleted: res.deletedFiles.length,
                }),
                { kind: 'success' },
              );
              refreshRepoGit();
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Restore failed', { kind: 'error' }),
            )
            .finally(() => setRestoring(false));
        }}
      />
    </Dialog>
  );
}
