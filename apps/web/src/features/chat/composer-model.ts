import { parseOrchestratorIntent } from '@orkeva/core';
import type { Graph, Project, ProviderConfig } from '@orkeva/shared';

type ProviderRef = { id: string; models: readonly { id: string }[] };

/** Filter only the composer's choices, not the complete catalog used for old ID disambiguation. */
export function configuredComposerModels<T extends { providerId: string }>(
  options: readonly T[],
  providers: readonly Pick<ProviderConfig, 'id' | 'endpoints'>[],
): T[] {
  const configured = new Set(providers
    .filter((provider) => Object.values(provider.endpoints).some((address) => address.trim()))
    .map((provider) => provider.id));
  return options.filter((option) => configured.has(option.providerId));
}

/** Never turn a missing explicit choice into a request to another provider. */
export function resolveComposerModel<T extends { value: string }>(
  options: readonly T[],
  preferences: { selected?: string; task?: string; defaults: readonly (string | undefined)[]; defaultsReady?: boolean },
  providers: readonly ProviderRef[],
): T | undefined {
  const ref = [preferences.selected, preferences.task, ...preferences.defaults]
    .find((value) => value?.trim())?.trim();
  if (!ref) return preferences.defaultsReady === false ? undefined : options[0];
  if (ref.includes('/')) return options.find((option) => option.value === ref);

  // Legacy bare IDs must be unique even among disabled or unpicked models.
  // Send the qualified option, so a later refresh cannot change its provider.
  let match: string | undefined;
  for (const provider of providers) {
    for (const model of provider.models) {
      if (model.id !== ref) continue;
      if (match) return undefined;
      match = `${provider.id}/${ref}`;
    }
  }
  return options.find((option) => option.value === match);
}

type ProjectChoice = Pick<Project, 'id' | 'updatedAt' | 'defaultModel'>;

/** Task detail can arrive before the list; only a newer version of the same project may replace it. */
export function resolveTaskProject(
  projectId: string | null, detail: ProjectChoice | null, cached: ProjectChoice | undefined,
): ProjectChoice | undefined {
  if (!projectId) return undefined;
  const current = cached?.id === projectId ? cached : undefined;
  if (detail?.id === projectId && (!current || detail.updatedAt >= current.updatedAt)) return detail;
  return current;
}

export function isTaskPlayback(text: string, taskId: string | undefined, graph: Graph | null) {
  if (!taskId || graph?.taskId !== taskId) return false;
  const { kind } = parseOrchestratorIntent(text, graph);
  return kind === 'pause_graph' || kind === 'resume_graph' || kind === 'stop_graph';
}
