import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderConfigSchema, ProviderModelEntrySchema, type ProviderConfig } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { translate, type ResolvedLocale } from '../../subsystems/i18n';
import { ProviderChatStreamingSetting } from './ProviderChatStreamingSetting';

function provider(overrides: Partial<ProviderConfig> = {}) {
  return ProviderConfigSchema.parse({ id: 'fixture-provider', name: 'Fixture provider', ...overrides });
}

function endpoint(protocol: 'chat' | 'responses' | 'anthropic' | 'gemini') {
  return {
    ...provider().endpoints,
    [protocol]: `https://${protocol}.invalid/v1`,
  };
}

function render(draft: ProviderConfig, locale: ResolvedLocale = 'en-US') {
  const onChange = vi.fn();
  const html = renderToStaticMarkup(createElement(ProviderChatStreamingSetting, {
    draft, t: (key) => translate(locale, key), onChange,
  }));
  const button = html.match(/<button[^>]*role="switch"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  expect(onChange).not.toHaveBeenCalled();
  return { html, button: button! };
}

describe('provider routing setting text', () => {
  it('describes weighted routing as order, not proportional traffic, in both languages', () => {
    expect(translate('zh-CN', 'provider.editor.routingWeighted')).toBe('高权重优先');
    expect(translate('zh-CN', 'provider.editor.routingWeightedHint')).toMatch(/从高到低.*不按比例分流/);
    expect(translate('en-US', 'provider.editor.routingWeighted')).toBe('Higher weight first');
    expect(translate('en-US', 'provider.editor.routingWeightedHint')).toMatch(/descending weight order.*not split traffic proportionally/);
    expect(provider({ keyRoutingStrategy: 'weighted' }).keyRoutingStrategy).toBe('weighted');
  });
});

describe('Chat Completions streaming in the provider editor', () => {
  it.each(['responses', 'anthropic', 'gemini'] as const)(
    'shows a disabled switch for a %s-only destination even if a model asks for Chat',
    (protocol) => {
      const draft = provider({
        primaryProtocol: 'chat', endpoints: { ...endpoint(protocol), chat: '  ' },
        models: [ProviderModelEntrySchema.parse({ id: 'fixture-model', protocolOverride: 'chat' })],
      });

      const { html, button } = render(draft);
      expect(button).toContain('disabled=""');
      expect(html).toContain('No Chat Completions endpoint is configured.');
    },
  );

  it('does not disable a mixed draft, because another model or default can use the Chat endpoint', () => {
    const draft = ProviderConfigSchema.parse({
      id: 'mixed-fixture', name: 'Mixed fixture', primaryProtocol: 'gemini',
      endpoints: { ...endpoint('gemini'), chat: 'https://chat.invalid/v1' },
      models: [{ id: 'fixture-model', protocolOverride: 'anthropic', picked: false }],
    });

    const { html, button } = render(draft);
    expect(button).not.toContain('disabled=""');
    expect(html).toContain('Only affects Chat Completions requests.');
  });

  it('keeps a Chat endpoint editable when it is available as a protocol fallback', () => {
    const draft = provider({ primaryProtocol: 'gemini', endpoints: endpoint('chat') });
    expect(render(draft).button).not.toContain('disabled=""');
  });

  it('keeps an unfinished setup editable when no endpoint is known', () => {
    const draft = provider({ primaryProtocol: 'anthropic' });
    expect(render(draft).button).not.toContain('disabled=""');
  });

  it.each([false, true])('keeps the saved value %s when moving out of and back into Chat', (streamEnabled) => {
    const original = provider({ primaryProtocol: 'chat', endpoints: endpoint('chat'), streamEnabled });
    const switched = ProviderConfigSchema.parse({ ...original, primaryProtocol: 'gemini', endpoints: endpoint('gemini') });
    const restored = ProviderConfigSchema.parse({ ...switched, primaryProtocol: 'chat', endpoints: endpoint('chat') });

    for (const draft of [original, switched, restored]) {
      const checked = `aria-checked="${String(streamEnabled)}"`;
      expect(render(draft).button).toContain(checked);
      expect(draft.streamEnabled).toBe(streamEnabled);
    }
    expect(render(switched).button).toContain('disabled=""');
    expect(render(restored).button).not.toContain('disabled=""');
  });

  it('provides a translated name and explanation attached to the disabled switch', () => {
    const { html, button } = render(provider({ primaryProtocol: 'gemini', endpoints: endpoint('gemini') }), 'zh-CN');
    const label = button.match(/aria-labelledby="([^"]+)"/)?.[1];
    const hint = button.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(label).toBeDefined();
    expect(hint).toBeDefined();
    expect(html.match(new RegExp(`id="${label}"[^>]*>([^<]*)`))?.[1]).toBe('Chat Completions 流式输出（SSE）');
    expect(html.match(new RegExp(`id="${hint}"[^>]*>([^<]*)`))?.[1]).toContain('当前未配置 Chat Completions 地址');
    expect(html).toContain('原有的流式输出设置会保留');
  });
});
