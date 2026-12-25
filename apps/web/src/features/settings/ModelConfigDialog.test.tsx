import { ProviderConfigSchema } from '@orkeva/shared';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ModelConfigDialog } from './ModelConfigDialog';

const fixture = vi.hoisted(() => ({ locale: 'en-US' as 'en-US' | 'zh-CN' }));
vi.mock('../../subsystems/i18n', async importActual => {
  const actual = await importActual<typeof import('../../subsystems/i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      locale: fixture.locale,
      t: (key: Parameters<typeof actual.translate>[1], vars: Parameters<typeof actual.translate>[2]) =>
        actual.translate(fixture.locale, key, vars),
    }),
  };
});

vi.mock('../../components/ui/Dialog', () => ({
  // The real Dialog portals to document.body. Render its first frame as markup
  // to prove that the chosen model does not rely on a post-commit effect.
  Dialog: ({ open, description, children }: { open: boolean; description: string; children: ReactNode }) =>
    open && <section data-model={description}>{children}</section>,
}));

const provider = ProviderConfigSchema.parse({
  id: 'inert-provider',
  name: 'Inert provider',
  models: [
    {
      id: 'fixture-model-a', displayName: 'Display A', limit: { context: 12345 },
      modalities: { input: ['text', 'image'], output: ['text'] },
      capabilities: { reasoning: true },
      reasoningConfig: { supportedEfforts: ['low', 'ultra'], defaultEffort: 'low', budgetTokens: 1024 },
    },
    { id: 'fixture-model-b', displayName: 'Display B', limit: { context: 23456 } },
  ],
});

describe('model configuration editor identity', () => {
  it('renders only the chosen model and its draft fields from the first render', () => {
    for (const [index, model] of provider.models.entries()) {
      const other = provider.models[1 - index]!;
      const html = renderToStaticMarkup(
        <ModelConfigDialog key={model.id} provider={provider} model={model} onClose={vi.fn()} onApply={vi.fn()} />,
      );
      expect(html).toContain(`data-model="${model.id}"`);
      expect(html).toContain(`value="${model.displayName}"`);
      expect(html).toContain(`value="${model.limit.context}"`);
      expect(html).not.toContain(other.id);
      expect(html).not.toContain(other.displayName);
      expect(html).not.toContain(`value="${other.limit.context}"`);
    }
  });
});


const renderFirstModel = (locale: typeof fixture.locale) => {
  fixture.locale = locale;
  return renderToStaticMarkup(
    <ModelConfigDialog provider={provider} model={provider.models[0]!} onClose={vi.fn()} onApply={vi.fn()} />,
  );
};

function fieldset(html: string, label: string) {
  const group = html.match(/<fieldset\b.*?<\/fieldset>/g)
    ?.find(tag => tag.includes('>' + label + '</legend>'));
  expect(group, 'visible fieldset legend: ' + label).toBeDefined();
  return group!;
}

function expectLinkedInput(html: string, label: string) {
  const id = [...html.matchAll(/<div id="([^"]+)"[^>]*>([^<]+)<\/div>/g)]
    .find(([, , text]) => text === label)?.[1];
  expect(id, 'visible input label: ' + label).toBeDefined();
  expect(html.match(/<input\b[^>]*>/g)?.some(input => input.includes(`aria-labelledby="${id}"`))).toBe(true);
}

describe('accessible model capability settings', () => {
  it('distinguishes input and output state and gives effort settings their own visible group and input labels', () => {
    const html = renderFirstModel('en-US');
    expect(fieldset(html, 'Input modalities')).toContain('aria-label="Image input" aria-pressed="true"');
    expect(fieldset(html, 'Output modalities')).toContain('aria-label="Image output" aria-pressed="false"');
    const effort = fieldset(html, 'Supported effort levels');
    const byText = (label: string) => effort.match(/<button\b.*?<\/button>/g)?.find(tag => tag.includes(`>${label}</span>`));
    expect(byText('low')).toContain('aria-pressed="true"');
    expect(byText('high')).toContain('aria-pressed="false"');
    expect(byText('ultra')).toContain('aria-hidden="true"');
    expectLinkedInput(html, 'Custom effort level');
  });

  it('localizes input and output choices independently', () => {
    const html = renderFirstModel('zh-CN');
    expect(fieldset(html, '输入模态（Input）')).toContain('aria-label="输入：图像" aria-pressed="true"');
    expect(fieldset(html, '输出模态（Output）')).toContain('aria-label="输出：图像生成" aria-pressed="false"');
    expectLinkedInput(html, '自定义思考强度');
  });
});


describe('native model fields', () => {
  for (const [locale, labels] of [
    ['en-US', ['Display name', 'Maker', 'Context window', 'Max input', 'Max output', 'Thinking budget tokens (optional)']],
    ['zh-CN', ['显示别名', '厂商分组', '总上下文窗口', '最大输入 Token', '最大输出 Token', '思考 Token 预算（可选）']],
  ] as const) {
    it(`connects visible captions to their real editable controls in ${locale}`, () => {
      const html = renderFirstModel(locale);
      for (const label of labels) {
        const caption = [...html.matchAll(/<label\b[^>]* for="([^"]+)"[^>]*>([^<]+)<\/label>/g)]
          .find(([, , text]) => text === label);
        expect(caption, 'native label for ' + label).toBeDefined();
        const input = html.match(/<input\b[^>]*>/g)
          ?.find(tag => tag.includes(`id="${caption?.[1]}"`));
        expect(input, 'focusable input for ' + label).toBeDefined();
        if (label === 'Thinking budget tokens (optional)' || label === '思考 Token 预算（可选）') {
          expect(input).toContain('type="number"');
          expect(input).toContain('value="1024"');
        }
      }
    });
  }
});
