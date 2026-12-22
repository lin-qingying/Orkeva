import { ProviderConfigSchema } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProviderEditor } from './ProviderEditor';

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

const provider = ProviderConfigSchema.parse({
  id: 'synthetic-fixture', name: 'Synthetic provider',
  keys: [{ id: 'first', apiKey: 'synthetic-private-a' }, { id: 'second', apiKey: 'synthetic-private-b' }],
  models: [
    { id: 'public-alpha', displayName: 'Shared display' },
    { id: 'public-beta', displayName: ' Shared display ', picked: false },
    { id: 'public-gamma', displayName: 'public-alpha' },
    { id: 'public-delta', displayName: 'Friendly $& model' },
  ],
});

const render = (locale: 'en-US' | 'zh-CN') => {
  fixture.locale = locale;
  return renderToStaticMarkup(<ProviderEditor provider={provider} onBack={vi.fn()} onSaved={vi.fn()} />);
};
const buttonTags = (html: string) => html.match(/<button\b[^>]*>/g) ?? [];
function action(html: string, name: string) {
  const buttons = buttonTags(html).filter(tag => tag.includes(`aria-label="${name}"`));
  expect(buttons, 'one distinguishable action: ' + name).toHaveLength(1);
  const button = buttons[0]!;
  expect(button).toContain('data-action-touch-target="comfortable"');
  expect(button).toContain(`data-tooltip-content="${name}"`);
  return button;
}

describe('provider editor model actions', () => {
  it('uses a unique, visible group name and names each action even when aliases collide', () => {
    const html = render('en-US');
    for (const name of ['public-alpha', 'public-beta', 'public-gamma', 'Friendly $&amp; model']) {
      expect(html).toContain(`role="group" aria-label="${name}"`);
      expect(html).toContain(`>${name}</span>`);
      expect(action(html, `Configure model: ${name}`)).toContain('aria-haspopup="dialog"');
      action(html, `Remove model: ${name}`);
    }
    expect(html).not.toContain('Configure model: Shared display');
    expect(buttonTags(html).find(button =>
      button.includes('aria-pressed="false"') && button.includes('aria-label="public-beta"'),
    )).toBeDefined();
  });

  it('keeps the persistent provider toolbar outside the focused form scroller', () => {
    const html = render('en-US');
    const toolbar = html.match(/<header\b.*?<\/header>/)?.[0];
    expect(toolbar).toContain('Save provider');
    expect(toolbar).toContain('Back to providers');
    expect(toolbar).not.toContain('sticky');
    expect(toolbar).not.toContain('Remove API key 1');
    const formStart = html.indexOf('space-y-5 overflow-y-auto', html.indexOf('</header>'));
    expect(formStart).toBeGreaterThan(html.indexOf('</header>'));
    expect(html.indexOf('Remove API key 1')).toBeGreaterThan(formStart);
  });

  it('localizes model and key actions without exposing a credential in the button name or tooltip', () => {
    const html = render('zh-CN');
    action(html, '配置模型：public-alpha');
    action(html, '移除模型：public-alpha');
    action(html, '移除 API 密钥 1');
    action(html, '移除 API 密钥 2');
    expect(buttonTags(html).join('')).not.toContain('synthetic-private-');
  });
});
