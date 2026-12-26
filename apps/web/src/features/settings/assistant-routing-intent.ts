import type { AppSettings, AssistantModelPoolScope, UpdateSettingsRequest } from '@orkeva/shared';

/** Capture desired membership, not the rendered (possibly optimistic) array.
 * The central settings transaction queue replays this pure operation on its
 * current base and sends it only against the confirmed base. */
export function assistantModelMembershipIntent(model: string, desired: boolean) {
  return (base: AppSettings): UpdateSettingsRequest | null => {
    const routing = base.assistantRouting;
    // An unacknowledged prerequisite must not authorize a write to a hidden
    // pool. A confirmed switch to another scope retains its existing list.
    if (!routing.allowAutoModelSelection || routing.modelPoolScope !== 'custom') return null;
    const pool = routing.customModelPool;
    const next = desired ? (pool.includes(model) ? pool : [...pool, model]) : pool.filter(value => value !== model);
    return { assistantRouting: { customModelPool: next } };
  };
}

/** Pool scope is a subordinate setting of enabled smart routing. A rejected
 * enable must not make an otherwise hidden selection durable. */
export function assistantModelPoolScopeIntent(scope: AssistantModelPoolScope) {
  return (base: AppSettings): UpdateSettingsRequest | null => base.assistantRouting.allowAutoModelSelection
    ? { assistantRouting: { modelPoolScope: scope } } : null;
}
