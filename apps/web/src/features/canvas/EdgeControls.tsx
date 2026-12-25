import { useSyncExternalStore, type ComponentProps } from 'react';
import type { GraphEdge, EdgePayloadMode, EdgeKind } from '@orkeva/shared';
import { Switch } from '../../components/ui/Switch';
import { ActionButton } from '../../components/ui/ActionButton';
import { createActionLeases } from '../../components/ui/action-leases';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { apiClient } from '../../services/api-client';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';
import { EDGE_KIND_META, EDGE_KINDS, EDGE_MODE_META, EDGE_MODES } from './theme';

type Field = 'payloadMode' | 'edgeKind' | 'enabled';
type Patch = Partial<Pick<GraphEdge, Field>>;
const leases = createActionLeases();
const value = (edge: GraphEdge, field: Field) => field === 'enabled' ? edge.enabled !== false : field === 'edgeKind' ? edge.edgeKind ?? 'context' : edge.payloadMode;
const sameEdge = (a: GraphEdge | undefined, b: GraphEdge) => !!a && a.id === b.id && a.source === b.source && a.target === b.target;
const leaseKey = (visit: CanvasTaskVisit, edgeId: string) => JSON.stringify([visit.taskId, visit.graphId, visit.graphCreatedAt, edgeId]);
const openingKey = (visit: CanvasTaskVisit, edgeId: string) => JSON.stringify([leaseKey(visit, edgeId), visit.visit]);
const current = (visit: CanvasTaskVisit) => {
  const route = useLayoutStore.getState().route;
  return route.kind === 'task' && route.taskId === visit.taskId && isCurrentCanvasTaskVisit(visit, useGraphStore.getState());
};
export function matchingEdgeEdit(opening: GraphEdge, received: GraphEdge | undefined, field: Field, patch: Patch) {
  return sameEdge(received, opening) && value(received!, field) === patch[field];
}
export function acknowledgedEdgeEdit(opening: GraphEdge, latest: GraphEdge, receipt: GraphEdge, field: Field) {
  if (!sameEdge(latest, opening) || !sameEdge(receipt, opening)) return null;
  if (value(latest, field) === value(receipt, field)) return latest;
  return value(latest, field) === value(opening, field) ? { ...latest, [field]: receipt[field] } : null;
}
async function edit(visit: CanvasTaskVisit, edgeId: string, field: Field, patch: Patch, expected?: unknown) {
  if (!current(visit)) return false;
  const opening = useGraphStore.getState().graph?.edges.find(e => e.id === edgeId);
  if (!opening || (expected !== undefined && value(opening, field) !== expected)) return false;
  if (value(opening, field) === patch[field]) return true;
  const release = leases.begin(leaseKey(visit, edgeId));
  if (!release) return false;
  try {
    const receipt = (await apiClient.updateEdge(visit.taskId, edgeId, patch))?.edge;
    if (!matchingEdgeEdit(opening, receipt, field, patch)) return false;
    if (!current(visit)) return false;
    return useGraphStore.getState().reconcileCanvasEdgeAcknowledgement(visit, edgeId, latest => acknowledgedEdgeEdit(opening, latest, receipt!, field));
  } catch { return false; } finally { release(); }
}
/** One acknowledged edge editor for each visual representation; never push an
 * Undo entry until the original visible edge and requested leaf are confirmed. */
export function useEdgeEditor(edgeId: string | undefined) {
  const { t, locale } = useI18n();
  const key = useGraphStore(s => {
    const visit = captureCanvasTaskVisit(s);
    return visit && edgeId ? openingKey(visit, edgeId) : '';
  });
  const lease = useGraphStore(s => {
    const visit = captureCanvasTaskVisit(s);
    return visit && edgeId ? leaseKey(visit, edgeId) : '';
  });
  const pending = useSyncExternalStore(leases.subscribe, () => leases.busy(lease), () => false);
  const update = async (field: Field, patch: Patch) => {
    const state = useGraphStore.getState(), visit = captureCanvasTaskVisit(state);
    if (!visit || !edgeId || openingKey(visit, edgeId) !== key || !current(visit) || leases.busy(lease)) return;
    const edge = state.graph?.edges.find(e => e.id === edgeId);
    if (!edge || value(edge, field) === patch[field]) return;
    const before = value(edge, field), after = patch[field];
    if (!(await edit(visit, edgeId, field, patch, before))) {
      if (current(visit)) useNotificationStore.getState().notify(locale === 'zh-CN' ? '无法更新连线' : 'Could not update connection', { kind: 'error', announce: true });
      return;
    }
    if (!current(visit)) return;
    const history = async (from: unknown, to: unknown) => {
      if (!(await edit(visit, edgeId, field, { [field]: to }, from))) throw new Error(locale === 'zh-CN' ? '无法确认连线更改' : 'Could not confirm connection change');
    };
    useGraphStore.getState().pushUndoEntry({
      label: field === 'payloadMode' ? t('canvas.switchMode') + ' → ' + after : field === 'edgeKind' ? t('inspector.edgeKind') : t('inspector.edgeEnableSwitch'),
      undo: () => history(after, before), redo: () => history(before, after),
    }, visit);
  };
  return { pending, update };
}

export function EdgePayloadModeChoices({ edgeId, mode, compact = false, menu = false, label, onChoose }: {
  edgeId: string; mode: EdgePayloadMode; compact?: boolean; menu?: boolean; label?: string; onChoose?: () => void;
}) {
  const { t } = useI18n();
  const { pending, update } = useEdgeEditor(edgeId);
  return <div role="group" aria-label={label ?? t('inspector.edgePayloadMode')} aria-busy={pending || undefined}
    className={menu ? 'flex flex-col' : 'flex flex-wrap gap-1'}>
    {EDGE_MODES.map(m => <ActionButton key={m} label={m} variant="plain" tooltip={false} size="auto"
      aria-pressed={mode === m} disabled={pending}
      onClick={event => { event.stopPropagation(); void update('payloadMode', { payloadMode: m }); onChoose?.(); }}
      className={menu ? `flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] ${m===mode?'bg-[var(--bg-active)] font-medium':'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'}`
        : `inline-flex items-center gap-1 rounded-md border font-mono ${compact?'px-1.5 py-0.5 text-[10px]':'px-2 py-1 text-[11px]'} ${m===mode?'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]':'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)]'}`}>
      <span className="flex items-center gap-1.5 font-mono"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{backgroundColor: EDGE_MODE_META[m].stroke}} />{m}</span>
      {menu && <span className="text-[10px] text-[var(--text-muted)]">{t(`edge.mode.${m}`)}</span>}
    </ActionButton>)}
  </div>;
}
export function EdgeKindChoices({ edgeId, kind }: {edgeId: string; kind: EdgeKind}) {
  const { t, locale } = useI18n();
  const { pending, update } = useEdgeEditor(edgeId);
  return <div role="group" aria-label={t('inspector.edgeKind')} aria-busy={pending || undefined} className="flex flex-wrap gap-1">
    {EDGE_KINDS.map(k => <ActionButton key={k} label={locale === 'zh-CN' ? EDGE_KIND_META[k].labelZh : EDGE_KIND_META[k].labelEn}
      variant="plain" size="auto" tooltip={false} aria-pressed={kind===k} disabled={pending} onClick={() => void update('edgeKind',{edgeKind:k})}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] ${kind===k?'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]':'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`} />)}
  </div>;
}

export function EdgeEnabledSwitch({ edgeId, checked, ...labels }: { edgeId: string; checked: boolean } &
  Pick<ComponentProps<typeof Switch>, 'aria-label' | 'aria-labelledby' | 'aria-describedby'>) {
  const { pending, update } = useEdgeEditor(edgeId);
  return <Switch {...labels} checked={checked} disabled={pending} onChange={enabled => void update('enabled', { enabled })} />;
}
