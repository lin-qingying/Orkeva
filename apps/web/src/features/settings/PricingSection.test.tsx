import { ProviderConfigSchema } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PricingSection } from './PricingSection';

const fixture = vi.hoisted(() => ({
  locale: 'en-US' as 'en-US' | 'zh-CN',
  providers: [] as ReturnType<typeof ProviderConfigSchema.parse>[],
}));
vi.mock('../../stores/providerStore', async importActual => ({
  ...await importActual<typeof import('../../stores/providerStore')>(),
  useProviderStore: (select: (state: unknown) => unknown) => select({
    providers: fixture.providers,
    catalogStatus: null,
    reads: { providers: { phase: 'ready', confirmed: true }, presets: { phase: 'ready', confirmed: true }, catalog: { phase: 'ready', confirmed: true } },
    syncingCatalog: false,
    providerRateIssues: new Map(),
    modelPricingIssues: new Map(),
  }),
}));
vi.mock('../../subsystems/i18n', async importActual => {
  const actual = await importActual<typeof import('../../subsystems/i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      locale: fixture.locale,
      t: (key: Parameters<typeof actual.translate>[1], vars: Parameters<typeof actual.translate>[2]) =>
        actual.translate(fixture.locale, key, vars),
      formatDateTime: String,
    }),
  };
});

fixture.providers = [ProviderConfigSchema.parse({
  id: 'synthetic-provider', name: 'Synthetic Provider QA', priceRate: 1.25,
  models: [{ id: 'model-fixture', displayName: 'Safe fixture model', pricing: {
    currency: 'CNY', input: 0, output: 5, reasoning: 9, source: 'manual', overridden: true },
  }],
})];

describe('pricing table labels', () => {
  for (const [locale, rate, input, output, read, write] of [
    ['en-US', 'Price rate', 'Input / 1M', 'Output / 1M', 'Cache Read / 1M', 'Cache Write / 1M'],
    ['zh-CN', '供应商费率倍率', '输入 / 1M', '输出 / 1M', '缓存读 / 1M', '缓存写 / 1M'],
  ] as const) {
    it(`keeps native provider rate and table headers explicit in ${locale}`, () => {
      fixture.locale = locale;
      const markup = renderToStaticMarkup(<PricingSection />);
      const id = [...markup.matchAll(/<label for="([^"]+)"[^>]*>([^<]+)<\/label>/g)]
        .find(([, , text]) => text === rate)?.[1];
      expect(id).toBeDefined();
      expect(markup.match(/<input\b[^>]*>/g)?.some(tag =>
        tag.includes(`id="${id}"`) && tag.includes('type="number"') && tag.includes('value="1.25"'))).toBe(true);
      for (const label of [input, output, read, write]) {
        expect(markup.match(/<th\b[^>]*scope="col"[^>]*>[^<]+<\/th>/g)
          ?.some(tag => tag.includes(`>${label}</th>`))).toBe(true);
      }
      expect(markup).toMatch(/<th scope="row" id="[^"]+"[^>]*><div>Safe fixture model<\/div>/);
      expect(markup).toContain('¥0.000');
      const tableName = locale === 'zh-CN' ? '模型定价：Synthetic Provider QA' : 'Model pricing: Synthetic Provider QA';
      const reset = locale === 'zh-CN' ? '恢复自动同步价' : 'Reset to synced price';
      const modelAction = locale === 'zh-CN' ? `${reset}：Synthetic Provider QA · Safe fixture model`
        : `${reset}: Synthetic Provider QA · Safe fixture model`;
      expect(markup).toContain(`<table aria-label="${tableName}"`);
      expect(markup.match(/<button\b[^>]*>/g)?.some(tag =>
        tag.includes(`aria-label="${modelAction}"`) && tag.includes(`data-tooltip-content="${reset}"`))).toBe(true);
      const edit = locale === 'zh-CN' ? '编辑：Synthetic Provider QA · Safe fixture model'
        : 'Edit: Synthetic Provider QA · Safe fixture model';
      expect(markup).toContain(`aria-label="${edit}"`);

    });
  }
});


describe('disambiguating model pricing actions', () => {
  it('separates same-name providers and models by their visible ordinals, not their internal IDs', () => {
    const savedProviders = fixture.providers;
    const oldLocale = fixture.locale;
    try {
      fixture.locale = 'en-US';
      fixture.providers = ['inert-a', 'inert-b'].map(id => ProviderConfigSchema.parse({
        id, name: 'Same provider',
        models: ['routing-code-only-a', 'routing-code-only-b'].map(modelId => ({
          id: modelId, displayName: 'Same model', pricing: { input: 1, currency: 'USD', source: 'manual', overridden: true },
        })),
      }));
      const html = renderToStaticMarkup(<PricingSection />);
      const actions = (html.match(/<button\b[^>]*>/g) ?? []).filter(tag => tag.includes('data-tooltip-content="Reset to synced price"'));
      expect(actions).toHaveLength(4);
      for (const provider of [1, 2]) {
        expect(html).toContain(`aria-label="Model pricing: Same provider (provider ${provider})"`);
        for (const model of [1, 2]) {
          const name = `Reset to synced price: Same provider (provider ${provider}) · Same model (model ${model})`;
          expect(actions.some(tag => tag.includes(`aria-label="${name}"`))).toBe(true);
          expect(html).toContain(`aria-label="Edit: Same provider (provider ${provider}) · Same model (model ${model})"`);
        }
      }
      expect(actions.join('')).not.toMatch(/routing-code-only|inert-/);
    } finally {
      fixture.providers = savedProviders;
      fixture.locale = oldLocale;
    }
  });
});
