import type { AppSettings, ProviderConfig, ProviderModelEntry } from '@orkeva/shared';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';

export interface CandidateModelProfile {
  ref: string;
  providerName: string;
  modelId: string;
  displayName?: string;
  modalitiesIn: string[];
  modalitiesOut: string[];
  reasoning: boolean;
  supportedEfforts: string[];
  defaultEffort: string;
  toolCall: boolean;
  contextWindow?: number;
  priceSummary?: string;
}

/**
 * Resolves the exact candidate model pool allowed for Assistant automatic model &
 * reasoning-effort routing according to `settings.assistantRouting`.
 */
export function getAssistantCandidatePool(
  providerStore: LocalProviderStore,
  settings: AppSettings,
): CandidateModelProfile[] {
  const routing = settings.assistantRouting;
  const enabledProviders = providerStore
    .listPublic()
    .map((p) => providerStore.getRaw(p.id))
    .filter((p): p is ProviderConfig => Boolean(p && p.enabled));

  const allPicked: Array<{ provider: ProviderConfig; model: ProviderModelEntry; ref: string }> = [];
  for (const p of enabledProviders) {
    for (const m of p.models) {
      if (!m.picked) continue;
      allPicked.push({ provider: p, model: m, ref: `${p.id}/${m.id}` });
    }
  }

  if (!routing?.allowAutoModelSelection) {
    return [];
  }

  let selected = allPicked;
  if (routing.modelPoolScope === 'defaults_only') {
    const allowedRefs = new Set(
      Object.values(settings.roleModels).filter((v): v is string => Boolean(v && v.trim())),
    );
    selected = allPicked.filter((x) => allowedRefs.has(x.ref) || allowedRefs.has(x.model.id));
    if (selected.length === 0 && allPicked.length > 0) {
      selected = [allPicked[0]!];
    }
  } else if (routing.modelPoolScope === 'custom') {
    const customSet = new Set(routing.customModelPool);
    selected = allPicked.filter((x) => customSet.has(x.ref) || customSet.has(x.model.id));
  }

  return selected.map(({ provider, model, ref }) => {
    const sym = model.pricing?.currency === 'CNY' ? '¥' : '$';
    const rate = provider.priceRate ?? 1;
    const priceSummary =
      model.pricing?.input !== undefined || model.pricing?.output !== undefined
        ? `${sym}${((model.pricing?.input ?? 0) * rate).toFixed(2)}/${sym}${((model.pricing?.output ?? 0) * rate).toFixed(2)} per 1M`
        : undefined;

    return {
      ref,
      providerName: provider.name,
      modelId: model.id,
      displayName: model.displayName,
      modalitiesIn: model.modalities.input,
      modalitiesOut: model.modalities.output,
      reasoning: model.capabilities.reasoning,
      supportedEfforts: model.reasoningConfig.supportedEfforts,
      defaultEffort: model.reasoningConfig.defaultEffort,
      toolCall: model.capabilities.toolCall,
      contextWindow: model.limit.context,
      priceSummary,
    };
  });
}

export function formatCandidatePoolForPrompt(candidates: CandidateModelProfile[]): string {
  if (candidates.length === 0) return '';
  const lines = candidates.slice(0, 32).map((c) => {
    const caps: string[] = [];
    if (c.reasoning) {
      caps.push(
        c.supportedEfforts.length > 0
          ? `reasoning(${c.supportedEfforts.join('/')})`
          : 'reasoning',
      );
    }
    if (c.modalitiesIn.includes('image')) caps.push('vision');
    if (c.modalitiesIn.includes('pdf')) caps.push('pdf');
    if (c.modalitiesOut.includes('image')) caps.push('image_gen');
    if (c.toolCall) caps.push('tools');
    const ctx = c.contextWindow ? `${Math.round(c.contextWindow / 1000)}K` : '?';
    return `- ${c.ref} | ctx=${ctx} | caps=[${caps.join(',')}]${c.priceSummary ? ` | price=${c.priceSummary}` : ''}`;
  });
  return [
    '<allowed_node_models>',
    'You MAY optionally specify `model` (exact ref from list below) and `reasoningEffort` per node according to task difficulty and modality.',
    'Guideline: use fast/low-cost models with low/no reasoning for simple explore/docs/shell; use strong reasoning models with medium/high effort for complex plan/code/fix/review; match vision/image_gen modalities when needed.',
    ...lines,
    '</allowed_node_models>',
  ].join('\n');
}

/**
 * Strict engine-side whitelist validator so hallucinated model IDs or unsupported
 * reasoning efforts NEVER break execution — safely falls back to defaults.
 */
export function validateAssistantModelChoice(
  requestedModel: string | undefined,
  requestedEffort: string | undefined,
  candidates: CandidateModelProfile[],
  allowAutoSelection: boolean,
): { model: string; reasoningEffort: string } {
  if (!allowAutoSelection || candidates.length === 0) {
    return { model: '', reasoningEffort: '' };
  }

  let matched: CandidateModelProfile | undefined;
  if (requestedModel && requestedModel.trim()) {
    const q = requestedModel.trim();
    matched =
      candidates.find((c) => c.ref === q) ??
      candidates.find((c) => c.modelId === q);
  }

  let safeEffort = '';
  if (requestedEffort && requestedEffort.trim()) {
    const eff = requestedEffort.trim().toLowerCase();
    if (matched) {
      if (matched.reasoning) {
        if (matched.supportedEfforts.length === 0 || matched.supportedEfforts.includes(eff)) {
          safeEffort = eff;
        } else {
          safeEffort = matched.defaultEffort || matched.supportedEfforts[0] || '';
        }
      }
    } else if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(eff)) {
      safeEffort = eff;
    }
  }

  return {
    model: matched?.ref ?? '',
    reasoningEffort: safeEffort,
  };
}
