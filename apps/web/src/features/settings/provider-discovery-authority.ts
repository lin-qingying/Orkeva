import type { ProviderConfig } from '@orkeva/shared';
import { boundedProviderInt, equalProviderDraft, isCompleteProviderNumber } from './provider-editor-draft';

/**
 * Only connection-bound inputs affect discovery authority. Display names,
 * model picks/edits, prices, concurrency and retry preferences aren't part of
 * the current upstream list request. Keep credentials strictly in memory.
 */
function discoveryConnection(provider: ProviderConfig, rawTimeout: string) {
  return {
    id: provider.id,
    presetId: provider.presetId,
    primaryProtocol: provider.primaryProtocol,
    endpoints: { ...provider.endpoints },
    keys: provider.keys.map(({ id, apiKey, hasApiKey, enabled, protocolOverride }) =>
      ({ id, apiKey, hasApiKey, enabled, protocolOverride })),
    keyRoutingStrategy: provider.keyRoutingStrategy,
    authHeader: provider.authHeader,
    customHeaders: { ...provider.customHeaders },
    proxyMode: provider.proxyMode,
    proxyUrl: provider.proxyMode === 'custom' ? provider.proxyUrl : '',
    timeout: isCompleteProviderNumber(rawTimeout) ? boundedProviderInt(rawTimeout, provider.timeoutMs, 5000, 300000) : null,
  };
}

export function createProviderDiscoveryAuthority(initial: ProviderConfig, rawTimeout: string) {
  let connection = discoveryConnection(initial, rawTimeout);
  let active: symbol | null = null;
  let generation = 0;
  return {
    get generation() { return generation; },
    synchronize(provider: ProviderConfig, raw: string) {
      const next = discoveryConnection(provider, raw);
      if (equalProviderDraft(connection, next)) return false;
      connection = next;
      active = null;
      generation++;
      return true;
    },
    begin() {
      if (active) return null;
      active = Symbol('provider discovery');
      return active;
    },
    owns(request: symbol) { return active === request; },
    finish(request: symbol) { if (active === request) active = null; },
    revoke() { active = null; generation++; },
  };
}
