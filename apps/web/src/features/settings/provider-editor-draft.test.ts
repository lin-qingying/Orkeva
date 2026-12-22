import { ProviderConfigSchema } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { equalProviderDraft, hasInvalidProviderNumbers, prepareProviderDraft, rebaseProviderDraft } from './provider-editor-draft';

const provider = ProviderConfigSchema.parse({
  id: 'temporary-provider', name: 'Synthetic provider',
  endpoints: { chat: 'http://127.0.0.1:1/v1', responses: 'http://127.0.0.1:2/v1' },
  keys: [
    { id: 'edited-key', label: 'Submitted label', apiKey: 'synthetic-previous-secret' },
    { id: 'other-key', label: 'Other key', apiKey: 'synthetic-other-secret' },
  ],
  models: [{ id: 'private-model', displayName: 'Original name', pricing: { input: 2 } }],
});

const raw = { timeoutInput: '60000', concurrencyInput: '4', retriesInput: '2', weightInputs: {} };

describe('provider Save draft ownership', () => {
  it('does not turn empty or incomplete raw field text into a value to commit', () => {
    const invalid = { ...raw, timeoutInput: '', weightInputs: { 'removed-key': '' } };
    expect(hasInvalidProviderNumbers(provider, invalid)).toBe(true);
    expect(prepareProviderDraft(provider, invalid).timeoutMs).toBe(provider.timeoutMs);
    expect(hasInvalidProviderNumbers(provider, { ...raw, weightInputs: { 'edited-key': '1e' } })).toBe(true);
    expect(hasInvalidProviderNumbers(provider, { ...raw, weightInputs: { 'removed-key': '1e' } })).toBe(false);
    expect(prepareProviderDraft(provider, { ...raw, timeoutInput: '150000' }).timeoutMs).toBe(150000);
    expect(prepareProviderDraft(provider, { ...raw, timeoutInput: '900000' }).timeoutMs).toBe(300000);
  });

  it('rebases new edits over normalized, redacted acknowledgement and adopts the returned ID', () => {
    const saved = ProviderConfigSchema.parse({
      ...provider, id: 'assigned-final-provider', name: 'Normalized name', priceRate: 6,
      endpoints: { ...provider.endpoints, chat: 'http://127.0.0.1:1' },
      keys: provider.keys.map(key => ({ ...key, apiKey: '', hasApiKey: true })),
      models: [ { ...provider.models[0], pricing: { input: 9 } } ],
    });
    const next = {
      ...provider, name: 'More recent local name',
      endpoints: { ...provider.endpoints, responses: 'http://127.0.0.1:3/more-recent' },
      keys: provider.keys.map(key => key.id === 'edited-key' ? { ...key, label: 'New label' }
        : { ...key, apiKey: 'synthetic-newer-secret' }),
      models: provider.models.map(model => ({ ...model, displayName: 'New local model name' })),
    };
    const rebased = rebaseProviderDraft(provider, next, saved);
    expect(rebased).toMatchObject({
      id: 'assigned-final-provider', name: 'More recent local name', priceRate: 6,
      endpoints: { chat: 'http://127.0.0.1:1', responses: 'http://127.0.0.1:3/more-recent' },
      keys: [
        { id: 'edited-key', label: 'New label', apiKey: '', hasApiKey: true },
        { id: 'other-key', apiKey: 'synthetic-newer-secret', hasApiKey: true },
      ],
      models: [{ id: 'private-model', displayName: 'New local model name', pricing: { input: 9 } }],
    });
    expect(provider.keys[0]?.apiKey).toBe('synthetic-previous-secret');
  });

  it('keeps newly added rows, never revives deliberate deletion, and ignores JSON key order', () => {
    const saved = { ...provider, keys: provider.keys.map(key => ({ ...key, apiKey: '' })) };
    const added = { ...provider.keys[0]!, id: 'later-new-key', label: 'New key', apiKey: 'synthetic-newer' };
    const latest = { ...provider, keys: [provider.keys[1]!, added] };
    expect(rebaseProviderDraft(provider, latest, saved).keys)
      .toEqual([{ ...provider.keys[1], apiKey: '' }, added]);
    expect(equalProviderDraft({ count: 2, label: 'x', optional: undefined }, { label: 'x', count: 2 })).toBe(true);
  });
});
