import { useSyncExternalStore } from 'react';
import type { GuardRequest } from '@orkeva/shared';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { captureCanvasTaskVisit } from '../canvas-task-visit';

type Origin = Readonly<{ key: string; visit: number; taskId: string; nodeId: string; requestId: string }>;
type Phase = 'idle' | 'pending' | 'submitted' | 'failed';
type Entry = { origin: Origin; phase: Exclude<Phase, 'idle'> };

/** A choice belongs to the displayed request, not just the reusable node ID.
 * An ordinary graph update does not retire a choice, but a changed prompt does. */
export function readCanvasGuardOwner(state: ReturnType<typeof useGraphStore.getState>, nodeId: string, displayed?: GuardRequest): Origin | undefined {
  const visit = captureCanvasTaskVisit(state);
  const node = state.graph?.nodes.find(node => node.id === nodeId);
  const guard = node?.guardRequest;
  if (!visit || node?.status !== 'waiting_guard' || !guard ||
      (displayed && (guard.requestId !== displayed.requestId || guard.requestedAt !== displayed.requestedAt ||
        guard.action !== displayed.action || guard.reason !== displayed.reason))) return;
  return { taskId: visit.taskId, nodeId, requestId: guard.requestId, visit: visit.visit,
    key: JSON.stringify([visit.taskId, visit.graphId, visit.graphCreatedAt, nodeId, guard.requestId, guard.requestedAt, guard.action, guard.reason]) };
}

export function createCanvasGuardConsent(read: (id: string) => Origin | undefined,
  send: (owner: Origin, approved: boolean) => Promise<{ ok: boolean }>,
  watch?: (prune: () => void) => () => void) {
  const records = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let unwatch: (() => void) | undefined;
  const changed = () => {
    if (records.size && !unwatch) unwatch = watch?.(prune);
    else if (!records.size && unwatch) { unwatch(); unwatch = undefined; }
    listeners.forEach(listener => listener());
  };
  const phase = (key: string, visit: number): Phase => {
    const entry = records.get(key);
    return !entry || (entry.phase === 'failed' && entry.origin.visit !== visit) ? 'idle' : entry.phase;
  };
  function prune() {
      let removed = false;
      for (const [key, entry] of records) {
        if (entry.phase === 'pending') continue;
        const current = read(entry.origin.nodeId);
        if (current?.key !== key || (entry.phase === 'failed' && current.visit !== entry.origin.visit)) {
          records.delete(key); removed = true;
        }
      }
      if (removed) changed();
  }
  return {
    phase,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    prune,
    async decide(id: string, expected: string, visit: number, approved: boolean) {
      const origin = read(id);
      if (!origin || origin.key !== expected || origin.visit !== visit) return;
      const state = phase(expected, visit);
      if (state === 'pending' || state === 'submitted') return;
      records.set(expected, { origin, phase: 'pending' }); changed();
      let accepted = false;
      try { accepted = (await send(origin, approved))?.ok === true; } catch { /* Never put raw transport/tool detail into another surface. */ }
      const current = read(id);
      if (current?.key === expected && (accepted || current.visit === visit))
        records.set(expected, { origin, phase: accepted ? 'submitted' : 'failed' });
      else records.delete(expected);
      changed();
    },
  };
}

const consent = createCanvasGuardConsent(id => readCanvasGuardOwner(useGraphStore.getState(), id),
  ({ taskId, nodeId, requestId }, approved) => apiClient.resolveGuard(taskId, nodeId, requestId, approved),
  // Only watch graph changes while a real decision is in flight or waiting
  // for authoritative state; importing or displaying a passive card does nothing.
  prune => useGraphStore.subscribe(prune));

export function useCanvasGuardConsent(nodeId: string, displayed?: GuardRequest) {
  const visit = useGraphStore(state => state.getTaskVisit());
  const key = useGraphStore(state => displayed ? readCanvasGuardOwner(state, nodeId, displayed)?.key ?? '' : '');
  const phase = useSyncExternalStore(consent.subscribe, () => consent.phase(key, visit), () => 'idle');
  return { phase, available: !!key && (phase === 'idle' || phase === 'failed'),
    decide: (approved: boolean) => consent.decide(nodeId, key, visit, approved) };
}
