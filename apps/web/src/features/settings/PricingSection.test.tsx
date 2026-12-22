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
    });
  }
});
