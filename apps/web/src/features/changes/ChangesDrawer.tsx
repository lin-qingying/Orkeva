import { useCallback, useEffect, useMemo, useState } from 'react';
import type { WorkspaceGitFileChange } from '@orkeva/shared';
import { ExternalLink, FileDiff, GitBranch, History, RotateCcw, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { editorCurrent, sameEditorOwner, useEditorOrigin, type EditorOrigin } from '../canvas/editorOrigin';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { formatCostUsd, formatTokens } from '../canvas/theme';
import { DiffViewer } from '../inspector/DiffViewer';

export function ChangesDrawer() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const open = useLayoutStore((s) => s.changesDrawerOpen);
  const setOpen = useLayoutStore((s) => s.setChangesDrawerOpen);
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const origin = useEditorOrigin();
  const graph = useGraphStore((s) => s.graph);
  const activeProject = useGraphStore((s) => s.activeProject);
  const selectNode = useGraphStore((s) => s.selectNode);

  const [tab, setTab] = useState<'graph_diff' | 'repo_git' | 'checkpoints'>('graph_diff');
  const [repoChanges, setRepoChanges] = useState<WorkspaceGitFileChange[]>([]);
  const [repoDiff, setRepoDiff] = useState('');
  const [repoError, setRepoError] = useState<string | null>(null);
  const [restore, setRestore] = useState<{
    origin: EditorOrigin; taskId: string; nodeId: string; checkpoint: string | undefined;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  // A destructive confirmation is an intent about that view, not a draft.
  // Do not revive it when a later snapshot reuses a node or checkpoint ID.
  useEffect(() => useGraphStore.subscribe(s => {
    if (s.canvasSync && s.canvasSync.phase !== 'trusted') setRestore(null);
  }), []);

  const refreshRepoGit = useCallback(() => {
    if (!activeProject) {
      setRepoChanges([]);
      setRepoDiff('');
      setRepoError(null);
      return;
    }
    const targetProjectId = activeProject.id;
    setRepoError(null);
    void apiClient
      .getProjectGitChanges(targetProjectId)
      .then((res) => {
        if (useGraphStore.getState().activeProject?.id !== targetProjectId) return;
        setRepoChanges(res.changes);
        setRepoDiff(res.diff);
      })
      .catch((err) => {
        if (useGraphStore.getState().activeProject?.id !== targetProjectId) return;
        setRepoChanges([]);
        setRepoDiff('');
        setRepoError(err instanceof Error ? err.message : 'Failed to inspect git status');
      });
  }, [activeProject]);

  useEffect(() => {
    setRepoChanges([]);
    setRepoDiff('');
    setRepoError(null);
  }, [activeProject?.id]);

  useEffect(() => {
    if (!open || !activeProject) return;
    refreshRepoGit();
  }, [open, activeProject, refreshRepoGit]);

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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="orkeva-panel-in flex h-full w-[560px] max-w-[92vw] flex-col border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {t('changes.title')}
              </h2>
              {usageTotals.tokens > 0 && (
                <span className="tabular-nums rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {formatTokens(usageTotals.tokens)}
                  {usageTotals.costLabel ? ` · ${usageTotals.costLabel}` : ''}
                </span>
              )}
            </div>
            {activeProject && (
              <p className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                {activeProject.repoPath}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {activeProject && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => platformBridge.openInExternalIde(activeProject.repoPath)}
              >
                <ExternalLink className="h-3 w-3" />
                <span>{t('common.openInIde')}</span>
              </Button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-5 pt-2">
          {[
            { id: 'graph_diff' as const, label: `${t('changes.graphDiff')} (${diffNodes.length})`, icon: FileDiff },
            { id: 'repo_git' as const, label: `${t('changes.repoGit')} (${repoChanges.length})`, icon: GitBranch },
            { id: 'checkpoints' as const, label: `${t('changes.checkpoints')} (${checkpointNodes.length})`, icon: History },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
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
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'graph_diff' && (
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

          {tab === 'repo_git' && (
            <div className="space-y-3">
              {repoError ? (
                <p className="rounded-xl border border-rose-500/25 bg-rose-500/8 px-3.5 py-3 text-[12px] text-rose-500">
                  {repoError}
                </p>
              ) : repoChanges.length === 0 ? (
                <p className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('changes.cleanRepo')}
                </p>
              ) : (
                <>
                  <div className="space-y-1">
                    {repoChanges.map((ch) => (
                      <div
                        key={ch.path}
                        className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[11.5px]"
                      >
                        <span className="truncate text-[var(--text-primary)]">{ch.path}</span>
                        <span className="ml-2 shrink-0 text-[10.5px] text-amber-500">{ch.status}</span>
                      </div>
                    ))}
                  </div>
                  {repoDiff && <DiffViewer diff={repoDiff} />}
                </>
              )}
            </div>
          )}

          {tab === 'checkpoints' && (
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
                        onClick={() => {
                          if (activeTaskId && editorCurrent(origin, { node: n.id })) {
                            setRestore({ origin, taskId: activeTaskId, nodeId: n.id, checkpoint: n.artifact?.gitCheckpoint });
                          }
                        }}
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
        open={Boolean(restore && sameEditorOwner(restore.origin))}
        title={t('changes.restoreTitle')}
        description={t('changes.restoreDesc')}
        confirmLabel={t('changes.restoreCheckpoint')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setRestore(null)}
        onConfirm={() => {
          setRestore(null);
          if (!restore || !editorCurrent(restore.origin, { node: restore.nodeId })) return;
          const s = useGraphStore.getState();
          if (s.canvasSync !== null &&
              s.graph?.nodes.find(n => n.id === restore.nodeId)?.artifact?.gitCheckpoint !== restore.checkpoint) return;
          const { nodeId, taskId } = restore;
          setRestoring(true);
          void apiClient
            .restoreCheckpoint(taskId, nodeId)
            .then((res) => {
              if (!sameEditorOwner(restore.origin)) return;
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
    </div>
  );
}
