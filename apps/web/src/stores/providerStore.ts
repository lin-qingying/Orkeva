import { create } from 'zustand';
import {
  CatalogStatusSchema, editableModelPricingFields, ModelPricingMutationRequestSchema, ProviderPriceRateSchema, sameModelPricing,
} from '@orkeva/shared';
import type {
  CatalogStatus,
  ModelPricing,
  ModelPricingMutationRequest,
  ModelPricingMutationResponse,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
} from '@orkeva/shared';
import { apiClient, ModelPricingMutationError, ProviderRateConflict } from '../services/api-client';

export type ProviderRateCommitResult =
  | { status: 'saved' | 'unchanged' | 'superseded' | 'failed' }
  | { status: 'conflict'; priceRate: number };

export type ProviderRateIssue =
  | { value: number; status: 'conflict'; priceRate: number }
  | { value: number; status: 'failed' };

type ManualModelPricingOperation = Extract<ModelPricingMutationRequest['operation'], { kind: 'manual' }>;

export type ModelPricingIssue = Readonly<{
  operation: ManualModelPricingOperation;
  reason: 'failed' | 'pricing_conflict' | 'invalid_model_pricing';
}>;

export const modelPricingRowKey = (providerId: string, modelId: string) => JSON.stringify([providerId, modelId]);

interface ModelPricingOwner {
  retainIssue: boolean;
}

interface RateIntent {
  value: number;
  promise: Promise<ProviderRateCommitResult>;
  settle: (result: ProviderRateCommitResult) => void;
}

interface RateQueue {
  active: RateIntent;
  next?: RateIntent;
}

function rateIntent(value: number): RateIntent {
  let settle!: RateIntent['settle'];
  const promise = new Promise<ProviderRateCommitResult>(resolve => { settle = resolve; });
  return { value, promise, settle };
}

function mergeManualPricingResponse(
  opening: ModelPricing | undefined,
  local: ModelPricing | undefined,
  pricing: ModelPricing | null,
  operation: ManualModelPricingOperation,
): ModelPricing | undefined {
  const fields = editableModelPricingFields.filter(field => operation.changes[field] !== undefined);
  if (!pricing || (local?.currency ?? 'USD') !== operation.expectedCurrency ||
      pricing.currency !== operation.expectedCurrency ||
      fields.some(field => local?.[field] !== opening?.[field])) return;
  const next = { ...local, currency: pricing.currency, source: pricing.source, overridden: pricing.overridden };
  for (const field of fields) {
    if (pricing[field] === undefined) delete next[field];
    else next[field] = pricing[field];
  }
  return next;
}

export type ProviderResource = 'providers' | 'presets' | 'catalog';
export type ProviderReadState = Readonly<{ phase: 'idle' | 'loading' | 'ready' | 'error'; confirmed: boolean }>;
export const initialProviderReads = (): Record<ProviderResource, ProviderReadState> => ({
  providers: { phase: 'idle', confirmed: false },
  presets: { phase: 'idle', confirmed: false },
  catalog: { phase: 'idle', confirmed: false },
});

export type ProviderEnabledChange = Readonly<{ phase: 'pending' | 'failed'; value: boolean }>;
type ProviderEnabledOwner = { value: boolean; promise: Promise<boolean> };
export type ProviderDeleteChange = Readonly<{ phase: 'pending' | 'failed'; retrying?: true }>;
type ProviderDeleteOwner = { membership: symbol; promise: Promise<boolean> };

interface ProviderState {
  providers: ProviderConfig[];
  providerRateIssues: ReadonlyMap<string, ProviderRateIssue>;
  providerEnabledChanges: ReadonlyMap<string, ProviderEnabledChange>;
  providerDeleteChanges: ReadonlyMap<string, ProviderDeleteChange>;
  getProviderMembership: (id: string) => symbol | undefined;
  getModelPricingMembership: (providerId: string, modelId: string) => symbol | undefined;
  setProviderEnabled: (id: string, enabled: boolean) => Promise<boolean>;
  modelPricingIssues: ReadonlyMap<string, ModelPricingIssue>;
  presets: ProviderPreset[];
  catalogStatus: CatalogStatus | null;
  loading: boolean;
  syncingCatalog: boolean;
  reads: Record<ProviderResource, ProviderReadState>;
  retryProviderResource: (resource: ProviderResource) => Promise<void>;
  loadProviders: () => Promise<void>;
  syncCatalog: () => Promise<CatalogStatus>;
  createProvider: (input: Omit<ProviderConfig, 'id'> & { id?: string }) => Promise<ProviderConfig>;
  updateProvider: (id: string, patch: Partial<ProviderConfig>, preserveModelPricing?: true) => Promise<ProviderConfig>;
  commitProviderRate: (id: string, value: number) => Promise<ProviderRateCommitResult>;
  patchModelPricing: (id: string, input: ModelPricingMutationRequest) => Promise<ModelPricingMutationResponse>;
  discardModelPricingIssue: (providerId: string, modelId: string) => void;
  deleteProvider: (id: string, expectedMembership?: symbol) => Promise<boolean>;
  fetchModels: (
    id: string,
    override?: Partial<ProviderConfig>,
  ) => Promise<{ result: ProviderProbeResult; provider?: ProviderConfig }>;
}

export const useProviderStore = create<ProviderState>((set, get) => {
  const pricingRequests = new Map<string, ModelPricingOwner>();
  const rateQueues = new Map<string, RateQueue>();
  const settledRateVersions = new Map<string, number>();
  const enabledRequests = new Map<string, ProviderEnabledOwner>();
  const deleteRequests = new Map<string, ProviderDeleteOwner>();
  const memberships = new Map<string, symbol>();
  const modelPricingMemberships = new Map<string, symbol>();
  const enabledVersions = new Map<string, number>();
  let enabledVersion = 0;
  let rateVersion = 0;
  let recordVersion = 0, pricingVersion = 0, readSequence = 0;
  const recordVersions = new Map<string, number>();
  const pricingVersions = new Map<string, number>();
  const requested: Record<ProviderResource, number> = { providers: 0, presets: 0, catalog: 0 };
  const received: Record<ProviderResource, number> = { providers: 0, presets: 0, catalog: 0 };
  const readFlights = new Map<ProviderResource, Promise<void>>();
  let syncFlight: Promise<CatalogStatus> | undefined;
  const readOpening = () => ({ rate: rateVersion, record: recordVersion, pricing: pricingVersion, enabled: enabledVersion });
  type ReadOpening = ReturnType<typeof readOpening>;
  const markRecord = (id: string) => recordVersions.set(id, ++recordVersion);
  const markPricing = (id: string, model: string) => pricingVersions.set(modelPricingRowKey(id, model), ++pricingVersion);

  const beginRead = (resource: ProviderResource) => {
    const request = ++readSequence;
    requested[resource] = request;
    set(state => ({
      reads: { ...state.reads, [resource]: { ...state.reads[resource], phase: 'loading' } },
      ...(resource === 'providers' ? { loading: true } : {}),
    }));
    return request;
  };
  const acceptRead = (resource: ProviderResource, request: number, data: (state: ProviderState) => Partial<ProviderState>) => {
    if (request < received[resource]) return;
    received[resource] = request;
    const latest = request >= requested[resource];
    if (latest) requested[resource] = request;
    set(state => {
      const phase = latest ? 'ready' : state.reads[resource].phase;
      return {
        ...data(state),
        reads: { ...state.reads, [resource]: { phase, confirmed: true } },
        ...(resource === 'providers' ? { loading: phase === 'loading' } : {}),
      };
    });
  };
  const failRead = (resource: ProviderResource, request: number) => {
    if (request !== requested[resource]) return;
    set(state => ({
      reads: { ...state.reads, [resource]: { ...state.reads[resource], phase: 'error' } },
      ...(resource === 'providers' ? { loading: false } : {}),
    }));
  };

  // A list or catalog refresh started before our successful narrow write may
  // still return a pre-write ProviderConfig. Its other fields remain useful.
  const preserveSettledRate = (provider: ProviderConfig, startedAt: number) => {
    if ((settledRateVersions.get(provider.id) ?? 0) <= startedAt) return provider;
    const current = get().providers.find(entry => entry.id === provider.id);
    return current ? { ...provider, priceRate: current.priceRate } : provider;
  };

  const preserveSettledFields = (provider: ProviderConfig, opening: ReadOpening) => {
    const withRate = preserveSettledRate(provider, opening.rate);
    const current = get().providers.find(entry => entry.id === provider.id);
    if (!current) return withRate;
    const models = withRate.models.map(model => {
      if ((pricingVersions.get(modelPricingRowKey(provider.id, model.id)) ?? 0) <= opening.pricing) return model;
      const live = current.models.find(entry => entry.id === model.id);
      return live ? { ...model, pricing: live.pricing } : model;
    });
    return { ...withRate, models, ...((enabledVersions.get(provider.id) ?? 0) > opening.enabled ? { enabled: current.enabled } : {}) };
  };

  /** A read cannot resurrect a removed provider or roll back a newer accepted
   * full record, rate or row price. Unrelated remote members remain useful. */
  const mergeProviderRead = (incoming: ProviderConfig[], opening: ReadOpening) => {
    const live = get().providers;
    const merged = incoming.flatMap(provider => {
      if ((recordVersions.get(provider.id) ?? 0) > opening.record) {
        const current = live.find(entry => entry.id === provider.id);
        return current ? [current] : [];
      }
      return [preserveSettledFields(provider, opening)];
    });
    for (const provider of live) {
      if ((recordVersions.get(provider.id) ?? 0) > opening.record && !merged.some(entry => entry.id === provider.id)) merged.push(provider);
    }
    return merged;
  };

  async function persistRate(id: string, queue: RateQueue, value: number): Promise<ProviderRateCommitResult> {
    // Take expected at transport time, never when a queued intent was entered:
    // 1 -> pending 2 -> explicit 1 is a revert, not an unchanged blur.
    const expected = get().providers.find(provider => provider.id === id)?.priceRate;
    if (expected === undefined) return { status: 'failed' };
    if (expected === value) return { status: 'unchanged' };
    const merge = (priceRate: number) => {
      if (rateQueues.get(id) !== queue) return;
      set(state => {
        const current = state.providers.find(provider => provider.id === id);
        if (!current || (current.priceRate !== expected && current.priceRate !== priceRate)) return state;
        settledRateVersions.set(id, ++rateVersion);
        if (current.priceRate === priceRate) return state;
        return { providers: state.providers.map(provider => provider === current ? { ...provider, priceRate } : provider) };
      });
    };
    try {
      const result = await apiClient.patchProviderRate(id, { expected, value });
      if (result.priceRate !== value) return { status: 'failed' };
      merge(result.priceRate);
      return { status: 'saved' };
    } catch (error) {
      if (!(error instanceof ProviderRateConflict)) return { status: 'failed' };
      merge(error.priceRate);
      return { status: 'conflict', priceRate: error.priceRate };
    }
  }

  const setRateIssue = (id: string, issue?: ProviderRateIssue) => {
    set(state => {
      if (issue ? !state.providers.some(provider => provider.id === id) : !state.providerRateIssues.has(id)) return state;
      const providerRateIssues = new Map(state.providerRateIssues);
      if (issue) providerRateIssues.set(id, issue);
      else providerRateIssues.delete(id);
      return { providerRateIssues };
    });
  };

  async function drainRateQueue(id: string, queue: RateQueue) {
    while (rateQueues.get(id) === queue) {
      const active = queue.active;
      const outcome = await persistRate(id, queue, active.value);
      if (rateQueues.get(id) !== queue) return;
      const next = queue.next;
      if (outcome.status === 'conflict' || !next) {
        // A competing same-field edit requires explicit review. Keep the
        // latest submitted number (not typed text) available across Settings
        // remounts, but never rebase it into an automatic retry.
        rateQueues.delete(id);
        if (outcome.status === 'conflict') {
          setRateIssue(id, { value: (next ?? active).value, ...outcome });
        } else if (outcome.status === 'failed') {
          setRateIssue(id, { value: active.value, status: 'failed' });
        }
        active.settle(outcome);
        next?.settle(outcome);
        return;
      }
      queue.active = next;
      queue.next = undefined;
      active.settle(outcome);
    }
  }

  const updateModelPricingIssue = (key: string, issue?: ModelPricingIssue) => {
    set(state => {
      if (!issue && !state.modelPricingIssues.has(key)) return state;
      const modelPricingIssues = new Map(state.modelPricingIssues);
      if (issue) modelPricingIssues.set(key, issue);
      else modelPricingIssues.delete(key);
      return { modelPricingIssues };
    });
  };

  /** Removal during a write drops its transport owner. Recreating the same
   * provider/model ID later cannot inherit any old response or retry draft. */
  const replaceProviderMembership = (state: ProviderState, providers: ProviderConfig[]) => {
    const liveProviders = new Set(providers.map(provider => provider.id));
    for (const id of memberships.keys()) if (!liveProviders.has(id)) memberships.delete(id);
    for (const id of deleteRequests.keys()) if (!liveProviders.has(id)) deleteRequests.delete(id);
    for (const id of enabledRequests.keys()) if (!liveProviders.has(id)) enabledRequests.delete(id);
    for (const id of enabledVersions.keys()) if (!liveProviders.has(id)) enabledVersions.delete(id);
    const providerEnabledChanges = new Map([...state.providerEnabledChanges].filter(([id]) => liveProviders.has(id)));
    const providerDeleteChanges = new Map([...state.providerDeleteChanges].filter(([id]) => liveProviders.has(id)));
    const membership = { providers, ...(providerEnabledChanges.size !== state.providerEnabledChanges.size && { providerEnabledChanges }),
      ...(providerDeleteChanges.size !== state.providerDeleteChanges.size && { providerDeleteChanges }) };
    const live = new Set(providers.flatMap(provider => provider.models.map(model => modelPricingRowKey(provider.id, model.id))));
    for (const key of modelPricingMemberships.keys()) if (!live.has(key)) modelPricingMemberships.delete(key);
    if (!pricingRequests.size && !state.modelPricingIssues.size) return membership;
    for (const key of pricingRequests.keys()) {
      if (!live.has(key)) pricingRequests.delete(key);
    }
    const modelPricingIssues = new Map([...state.modelPricingIssues].filter(([key]) => live.has(key)));
    return modelPricingIssues.size === state.modelPricingIssues.size ? membership : { ...membership, modelPricingIssues };
  };

  const setEnabledChange = (id: string, issue?: ProviderEnabledChange) => {
    set(state => {
      if (issue ? !state.providers.some(provider => provider.id === id) : !state.providerEnabledChanges.has(id)) return state;
      const providerEnabledChanges = new Map(state.providerEnabledChanges);
      if (issue) providerEnabledChanges.set(id, issue);
      else providerEnabledChanges.delete(id);
      return { providerEnabledChanges };
    });
  };

  function setProviderEnabled(id: string, value: boolean): Promise<boolean> {
    if (deleteRequests.has(id)) return Promise.resolve(false);
    const active = enabledRequests.get(id);
    if (active) return active.value === value ? active.promise : Promise.resolve(false);
    const provider = get().providers.find(entry => entry.id === id);
    if (!provider) return Promise.resolve(false);
    if (provider.enabled === value) { setEnabledChange(id); return Promise.resolve(true); }
    let settle!: (accepted: boolean) => void;
    const promise = new Promise<boolean>(resolve => { settle = resolve; });
    const owner: ProviderEnabledOwner = { value, promise };
    enabledRequests.set(id, owner);
    setEnabledChange(id, { phase: 'pending', value });
    void (async () => {
      let accepted = false;
      try {
        const { provider: receipt } = await apiClient.updateProvider(id, { enabled: value });
        if (receipt?.id !== id || receipt.enabled !== value) throw new Error('Provider state was not confirmed');
        if (enabledRequests.get(id) !== owner) return;
        set(state => {
          if (!state.providers.some(entry => entry.id === id)) return state;
          // This action owns only enabled, not the endpoint, model or pricing
          // fields of the server's whole-config response.
          enabledVersions.set(id, ++enabledVersion);
          accepted = true;
          return { providers: state.providers.map(entry => entry.id === id ? { ...entry, enabled: value } : entry) };
        });
        if (accepted) setEnabledChange(id);
      } catch {
        if (enabledRequests.get(id) === owner) setEnabledChange(id, { phase: 'failed', value });
      } finally {
        if (enabledRequests.get(id) === owner) enabledRequests.delete(id);
        settle(accepted);
      }
    })();
    return promise;
  }

  function getProviderMembership(id: string): symbol | undefined {
    if (!get().providers.some(provider => provider.id === id)) return undefined;
    let token = memberships.get(id);
    if (!token) { token = Symbol(); memberships.set(id, token); }
    return token;
  }

  function getModelPricingMembership(providerId: string, modelId: string): symbol | undefined {
    if (!get().providers.find(provider => provider.id === providerId)?.models.some(model => model.id === modelId)) return;
    const key = modelPricingRowKey(providerId, modelId);
    let token = modelPricingMemberships.get(key);
    if (!token) { token = Symbol(); modelPricingMemberships.set(key, token); }
    return token;
  }

  const setDeleteChange = (id: string, issue?: ProviderDeleteChange) => {
    set(state => {
      if (issue ? !state.providers.some(provider => provider.id === id) : !state.providerDeleteChanges.has(id)) return state;
      const providerDeleteChanges = new Map(state.providerDeleteChanges);
      if (issue) providerDeleteChanges.set(id, issue);
      else providerDeleteChanges.delete(id);
      return { providerDeleteChanges };
    });
  };

  /** One local membership owns the confirmation, transport and result. A
   * successful create or observed removal/reappearance retires that ownership;
   * an ordinary provider GET/metadata edit does not change the membership. */
  function deleteProvider(id: string, expectedMembership?: symbol): Promise<boolean> {
    const membership = getProviderMembership(id);
    if (!membership || (expectedMembership !== undefined && expectedMembership !== membership)) return Promise.resolve(false);
    const active = deleteRequests.get(id);
    if (active) return active.membership === membership ? active.promise : Promise.resolve(false);
    let settle!: (accepted: boolean) => void;
    const promise = new Promise<boolean>(resolve => { settle = resolve; });
    const owner: ProviderDeleteOwner = { membership, promise };
    const owns = () => deleteRequests.get(id) === owner && getProviderMembership(id) === membership;
    const retrying = get().providerDeleteChanges.get(id)?.phase === 'failed';
    deleteRequests.set(id, owner);
    setDeleteChange(id, { phase: 'pending', ...(retrying && { retrying: true }) });
    void (async () => {
      let accepted = false;
      try {
        const result = await apiClient.deleteProvider(id);
        if (result?.ok !== true) throw new Error('Provider removal not confirmed');
        if (!owns()) return;
        markRecord(id);
        const queue = rateQueues.get(id);
        if (queue) {
          rateQueues.delete(id);
          queue.active.settle({ status: 'superseded' });
          queue.next?.settle({ status: 'superseded' });
        }
        settledRateVersions.delete(id);
        setRateIssue(id);
        accepted = true;
        set(state => replaceProviderMembership(state, state.providers.filter(p => p.id !== id)));
      } catch {
        if (owns()) setDeleteChange(id, { phase: 'failed' });
      } finally {
        if (deleteRequests.get(id) === owner) deleteRequests.delete(id);
        settle(accepted);
      }
    })();
    return promise;
  }

  const checkedCatalogStatus = (status: CatalogStatus | null) => {
    if (status === null) return null;
    if (!CatalogStatusSchema.safeParse(status).success) throw new Error('Invalid catalog status');
    return status;
  };

  function loadResource(resource: ProviderResource): Promise<void> {
    const existing = readFlights.get(resource);
    if (existing) return existing;
    const opening = readOpening();
    const request = beginRead(resource);
    const work = (async () => {
      try {
        if (resource === 'providers') {
          const { providers } = await apiClient.listProviders();
          if (!Array.isArray(providers)) throw new Error('Invalid provider list');
          acceptRead(resource, request, state => replaceProviderMembership(state, mergeProviderRead(providers, opening)));
        } else if (resource === 'presets') {
          const { presets } = await apiClient.listProviderPresets();
          if (!Array.isArray(presets)) throw new Error('Invalid provider templates');
          acceptRead(resource, request, () => ({ presets }));
        } else {
          const { status } = await apiClient.getCatalogStatus();
          const catalogStatus = checkedCatalogStatus(status);
          acceptRead(resource, request, () => ({ catalogStatus }));
        }
      } catch {
        failRead(resource, request);
      }
    })().finally(() => { if (readFlights.get(resource) === work) readFlights.delete(resource); });
    readFlights.set(resource, work);
    return work;
  }

  return {
    providers: [],
    providerRateIssues: new Map(),
    providerEnabledChanges: new Map(),
    providerDeleteChanges: new Map(),
    getProviderMembership,
    getModelPricingMembership,
    setProviderEnabled,
    modelPricingIssues: new Map(),
    presets: [],
    catalogStatus: null,
    loading: false,
    syncingCatalog: false,
    reads: initialProviderReads(),
    retryProviderResource: loadResource,

    loadProviders: async () => {
      await Promise.all([loadResource('providers'), loadResource('presets'), loadResource('catalog')]);
    },

    syncCatalog: () => {
      if (syncFlight) return syncFlight;
      const opening = readOpening();
      // Explicit external synchronization is a separate action, not a failed
      // local GET. Its successful resource snapshots still arbitrate with reads.
      const catalogRequest = ++readSequence;
      const providerRequest = ++readSequence;
      set({ syncingCatalog: true });
      const work = (async () => {
          const { status, providers } = await apiClient.syncCatalog();
          const catalogStatus = checkedCatalogStatus(status);
          if (!catalogStatus || !Array.isArray(providers)) throw new Error('Invalid catalog sync acknowledgement');
          acceptRead('providers', providerRequest, state => replaceProviderMembership(state, mergeProviderRead(providers, opening)));
          acceptRead('catalog', catalogRequest, () => ({ catalogStatus }));
          return catalogStatus;
      })().finally(() => {
        if (syncFlight === work) { syncFlight = undefined; set({ syncingCatalog: false }); }
      });
      syncFlight = work;
      return work;
    },

    createProvider: async (input) => {
      const { provider } = await apiClient.createProvider(input);
      markRecord(provider.id);
      // A successful create is a new membership, even if an old ID is reused.
      memberships.delete(provider.id);
      // Create is an explicit new provider incarnation even if the old
      // provider was still in the list and returned the same model IDs.
      const replacedModelKeys = new Set(get().providers.find(entry => entry.id === provider.id)?.models
        .map(model => modelPricingRowKey(provider.id, model.id)));
      deleteRequests.delete(provider.id);
      setDeleteChange(provider.id);
      enabledRequests.delete(provider.id);
      enabledVersions.delete(provider.id);
      setEnabledChange(provider.id);
      for (const key of replacedModelKeys) {
        modelPricingMemberships.delete(key);
        pricingRequests.delete(key);
      }
      set(s => {
        const modelPricingIssues = new Map([...s.modelPricingIssues].filter(([key]) => !replacedModelKeys.has(key)));
        return {
          modelPricingIssues,
          ...replaceProviderMembership({ ...s, modelPricingIssues }, [...s.providers.filter(entry => entry.id !== provider.id), provider]),
        };
      });
      return provider;
    },

    updateProvider: async (id, patch, preserveModelPricing) => {
      const rateOnly = patch.priceRate !== undefined && Object.keys(patch).length === 1;
      const opening = readOpening();
      const { provider } = await apiClient.updateProvider(id, patch, preserveModelPricing);
      const refresh = patch.priceRate === undefined ? preserveSettledFields(provider, opening) : provider;
      if (rateOnly) settledRateVersions.set(id, ++rateVersion);
      else markRecord(id);
      set(state => replaceProviderMembership(state,
        state.providers.map(p => p.id !== id ? p : rateOnly ? { ...p, priceRate: provider.priceRate } : refresh),
      ));
      return provider;
    },

    commitProviderRate: (id, value) => {
      if (!ProviderPriceRateSchema.safeParse(value).success) return Promise.resolve({ status: 'failed' });
      const queue = rateQueues.get(id);
      if (queue) {
        if (queue.next?.value === value) return queue.next.promise;
        queue.next?.settle({ status: 'superseded' });
        queue.next = undefined;
        if (queue.active.value === value) return queue.active.promise;
        const next = rateIntent(value);
        queue.next = next;
        return next.promise;
      }
      const active = rateIntent(value);
      const initial = { active };
      rateQueues.set(id, initial);
      setRateIssue(id);
      void drainRateQueue(id, initial);
      return active.promise;
    },

    patchModelPricing: async (id, input) => {
      const parsed = ModelPricingMutationRequestSchema.safeParse(input);
      if (!parsed.success) throw new ModelPricingMutationError('invalid_model_pricing', 'Invalid model pricing request.');
      // Detached, validated values; never keep a live editor or its raw input.
      const request = parsed.data;
      const { modelId, operation } = request;
      const key = modelPricingRowKey(id, modelId);
      if (pricingRequests.has(key)) {
        throw new ModelPricingMutationError('pricing_in_progress', 'A pricing change for this model is already pending.');
      }
      const opening = get().providers.find(provider => provider.id === id)?.models.find(model => model.id === modelId);
      if (!opening) throw new ModelPricingMutationError('model_pricing_not_found', 'Provider or model not found.');
      const owner: ModelPricingOwner = { retainIssue: true };
      pricingRequests.set(key, owner);
      if (operation.kind === 'manual') updateModelPricingIssue(key);
      const merge = (result: ModelPricingMutationResponse, applied: boolean) => {
        if (result.modelId !== modelId || pricingRequests.get(key) !== owner) return;
        set(state => {
          const provider = state.providers.find(p => p.id === id);
          const model = provider?.models.find(m => m.id === modelId);
          if (!provider || !model) return state;
          let pricing = result.pricing ?? undefined;
          if (!sameModelPricing(model.pricing, opening.pricing)) {
            if (!applied || operation.kind !== 'manual') return state;
            const merged = mergeManualPricingResponse(opening.pricing, model.pricing, result.pricing, operation);
            if (!merged) return state;
            pricing = merged;
          }
          markPricing(id, modelId);
          return { providers: state.providers.map(p => p !== provider ? p : {
            ...p, models: p.models.map(m => m !== model ? m : { ...m, pricing }),
          }) };
        });
      };
      try {
        const result = await apiClient.patchModelPricing(id, request);
        if (result.modelId !== modelId) throw new Error('Unexpected model pricing response.');
        merge(result, true);
        if (pricingRequests.get(key) === owner) updateModelPricingIssue(key);
        return result;
      } catch (error) {
        const reason = error instanceof ModelPricingMutationError ? error.reason : 'failed';
        // The conflict's exact row updates the live authority, independent of
        // whether the editor moved or explicitly discarded its failed intent.
        if (reason === 'pricing_conflict' && error instanceof ModelPricingMutationError && error.current) {
          merge(error.current, false);
        }
        if (pricingRequests.get(key) === owner) {
          if (reason === 'model_pricing_not_found') updateModelPricingIssue(key);
          else if (owner.retainIssue && operation.kind === 'manual' &&
              get().providers.find(provider => provider.id === id)?.models.some(model => model.id === modelId)) {
            const changes: ManualModelPricingOperation['changes'] = {};
            for (const field of editableModelPricingFields) {
              const change = operation.changes[field];
              if (change && change.expected !== change.value) changes[field] = change;
            }
            if (Object.keys(changes).length) updateModelPricingIssue(key, {
              operation: { ...operation, changes },
              reason: reason === 'pricing_conflict' || reason === 'invalid_model_pricing' ? reason : 'failed',
            });
          }
        }
        throw error;
      } finally {
        if (pricingRequests.get(key) === owner) pricingRequests.delete(key);
      }
    },

    discardModelPricingIssue: (providerId, modelId) => {
      const key = modelPricingRowKey(providerId, modelId);
      const owner = pricingRequests.get(key);
      if (owner) owner.retainIssue = false;
      updateModelPricingIssue(key);
    },

    deleteProvider,

    fetchModels: async (id, override) => {
      const opening = readOpening();
      const res = await apiClient.fetchProviderModels(id, override);
      if (res.provider && !override) {
        const refresh = preserveSettledFields(res.provider, opening);
        markRecord(id);
        set(state => replaceProviderMembership(state, state.providers.map(p => p.id === id ? refresh : p)));
      }
      return res;
    },
  };
});
