import { useSyncExternalStore } from 'react';
import type { ShortcutValues } from './context';

export type ShortcutCandidateTrace = {
  id: string; commandId: string; combo: string; source: string; scope: string; reason: string;
};
export type ShortcutDiagnosticSnapshot = {
  enabled: boolean;
  context: ShortcutValues;
  bindings: readonly ShortcutCandidateTrace[];
  pending: readonly string[];
  selectedId?: string;
  durationMs?: number;
};

const off: ShortcutDiagnosticSnapshot = { enabled: false, context: {}, bindings: [], pending: [] };
let snapshot = off;
const listeners = new Set<() => void>();
function publish(next: ShortcutDiagnosticSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useShortcutDiagnostics() {
  return useSyncExternalStore(subscribe, () => snapshot, () => off);
}
export function setShortcutDiagnosticsEnabled(enabled: boolean) {
  if (enabled !== snapshot.enabled) publish(enabled ? { ...off, enabled } : off);
}
export function areShortcutDiagnosticsEnabled() {
  return snapshot.enabled;
}
export function publishShortcutDiagnostics(details: Omit<ShortcutDiagnosticSnapshot, 'enabled'>) {
  if (snapshot.enabled) publish({ enabled: true, ...details });
}
