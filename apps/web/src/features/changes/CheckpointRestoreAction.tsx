import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { ActionButton } from '../../components/ui/ActionButton';
import { createActionLeases } from '../../components/ui/action-leases';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { translate, useI18n, type ResolvedLocale } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas/canvas-task-visit';
import { canvasNodeTargetName, namedCanvasAction } from '../canvas/node-action-target';

type RestoreOrigin = Readonly<{ visit: CanvasTaskVisit; nodeId: string; checkpointId: string; target: string }>;

function captureRestore(nodeId: string, locale: ResolvedLocale): RestoreOrigin | null {
  const state = useGraphStore.getState();
  const visit = captureCanvasTaskVisit(state);
  const route = useLayoutStore.getState().route;
  const node = state.graph?.nodes.find(entry => entry.id === nodeId);
  if (!visit || route.kind !== 'task' || route.taskId !== visit.taskId || !node?.artifact?.gitCheckpoint) return null;
  return { visit, nodeId, checkpointId: node.artifact.gitCheckpoint,
    target: canvasNodeTargetName(state.graph?.nodes, node, locale === 'zh-CN') };
}

function isCurrentRestore(origin: RestoreOrigin): boolean {
  const state = useGraphStore.getState();
  const route = useLayoutStore.getState().route;
  return route.kind === 'task' && route.taskId === origin.visit.taskId &&
    isCurrentCanvasTaskVisit(origin.visit, state) &&
    state.graph?.nodes.find(node => node.id === origin.nodeId)?.artifact?.gitCheckpoint === origin.checkpointId;
}

// Restore can modify several files in the task workspace. A visit transition,
// another checkpoint in this task, or mounting another restore control cannot
// authorize a second concurrent write. The lease outlives all view components.
const restoreLeases = createActionLeases();
const acceptedListeners = new Set<() => void>();

export function subscribeCheckpointRestored(listener: () => void): () => void {
  acceptedListeners.add(listener);
  return () => { acceptedListeners.delete(listener); };
}

async function restore(origin: RestoreOrigin, locale: ResolvedLocale): Promise<void> {
  if (!isCurrentRestore(origin)) return;
  const release = restoreLeases.begin(origin.visit.taskId);
  if (!release) return;
  const publish = (message: string, kind: 'success' | 'error') => {
    if (isCurrentRestore(origin)) {
      useNotificationStore.getState().notify(namedCanvasAction(message, origin.target, locale === 'zh-CN'),
        { kind, announce: true });
    }
  };
  try {
    const result = await apiClient.restoreCheckpoint(origin.visit.taskId, origin.nodeId);
    if (result.ok !== true || result.checkpointId !== origin.checkpointId ||
        !Array.isArray(result.restoredFiles) || !Array.isArray(result.deletedFiles)) throw new Error('Invalid restore receipt');
    if (!isCurrentRestore(origin)) return;
    publish(translate(locale, 'changes.restored', { restored: result.restoredFiles.length, deleted: result.deletedFiles.length }), 'success');
    for (const listener of [...acceptedListeners]) listener();
  } catch {
    publish(locale === 'zh-CN' ? '无法回退快照' : 'Could not restore checkpoint', 'error');
  } finally { release(); }
}

/** Both Changes and Inspector own only their presentation and share this exact command/confirmation. */
export function CheckpointRestoreAction({ node, icon }: { node: GraphNode; icon?: ReactNode }) {
  const { t, locale } = useI18n();
  const graph = useGraphStore(state => state.graph);
  const taskId = useGraphStore(state => state.activeTaskId);
  const visit = useGraphStore(state => state.getTaskVisit());
  const loading = useGraphStore(state => state.loadingTask);
  const route = useLayoutStore(state => state.route);
  const target = canvasNodeTargetName(graph?.nodes, node, locale === 'zh-CN');
  const label = namedCanvasAction(t('changes.restoreCheckpoint'), target, locale === 'zh-CN');
  const busy = useSyncExternalStore(restoreLeases.subscribe, () => Boolean(taskId && restoreLeases.busy(taskId)), () => false);
  const [confirmation, setConfirmation] = useState<RestoreOrigin | null>(null);
  const active = confirmation && confirmation.nodeId === node.id && confirmation.visit.taskId === taskId &&
    confirmation.visit.visit === visit && confirmation.visit.graphId === graph?.id &&
    confirmation.visit.graphCreatedAt === graph?.createdAt && confirmation.checkpointId === node.artifact?.gitCheckpoint &&
    route.kind === 'task' && route.taskId === taskId && !loading && !busy ? confirmation : null;
  useEffect(() => { if (confirmation && !active) setConfirmation(null); }, [confirmation, active]);
  return <>
    <ActionButton label={t('changes.restoreCheckpoint')} aria-label={label} icon={icon} variant="secondary" size="xs"
      aria-busy={busy || undefined} aria-disabled={busy || undefined} className="aria-disabled:opacity-40 aria-disabled:cursor-default"
      onClick={() => {
        const origin = captureRestore(node.id, locale);
        if (!origin || origin.checkpointId !== node.artifact?.gitCheckpoint || restoreLeases.busy(origin.visit.taskId)) return;
        setConfirmation(origin);
      }}>{t('changes.restoreCheckpoint')}</ActionButton>
    <ConfirmDialog open={Boolean(active)} title={t('changes.restoreTitle')}
      description={active ? `${active.target}\n${t('changes.restoreDesc')}` : t('changes.restoreDesc')}
      confirmLabel={t('changes.restoreCheckpoint')} cancelLabel={t('common.cancel')} danger
      onClose={() => setConfirmation(null)} onConfirm={() => {
        setConfirmation(null);
        if (active) void restore(active, locale);
      }} />
  </>;
}
