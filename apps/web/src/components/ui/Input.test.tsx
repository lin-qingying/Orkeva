import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Input } from './Input';
import { FieldRow } from './SectionCard';

const buttonOf = (html: string) => html.match(/<button\b[^>]+>/)?.[0] ?? '';

describe('shared password visibility action', () => {
  it.each([
    ['en-US', 'Show password', 'API key 2 value', 'Show password: API key 2 value'],
    ['zh-CN', '显示密码', 'API 密钥 2 值', '显示密码：API 密钥 2 值'],
  ])('names the target independently of the concise tooltip in %s', (language, short, field, full) => {
    vi.stubGlobal('navigator', { language });
    try {
      const button = buttonOf(renderToStaticMarkup(<Input type="password" aria-label={field}
        defaultValue="synthetic-only" placeholder="placeholder-only" />));
      expect(button).toContain('aria-label="' + full + '"');
      expect(button).toContain('data-tooltip-content="' + short + '"');
      expect(button).not.toMatch(/synthetic-only|placeholder-only|aria-labelledby/);
    } finally { vi.unstubAllGlobals(); }
  });

  it('shares the visible field name with the eye, excluding values and help text', () => {
    const html = renderToStaticMarkup(<FieldRow label="Fixture credential" description="Example help"
      control={<Input type="password" defaultValue="synthetic-only" />} />);
    const button = buttonOf(html);
    const actionId = button.match(/\sid="([^"]+)"/)?.[1];
    const labelId = html.match(/<input\b[^>]*aria-labelledby="([^"]+)"/)?.[1];
    expect(actionId).toBeTruthy();
    expect(labelId).toBeTruthy();
    expect(button).toContain('aria-labelledby="' + actionId + ' ' + labelId + '"');
    expect(html).toContain('id="' + labelId + '"');
    expect(button).not.toMatch(/synthetic-only|Example help/);
  });

  it('honors explicit label references first and does not infer a name from an unnamed field', () => {
    const button = buttonOf(renderToStaticMarkup(<Input type="password"
      aria-labelledby="visible-title visible-field" aria-label="Overridden" />));
    const actionId = button.match(/\sid="([^"]+)"/)?.[1];
    expect(button).toContain('aria-labelledby="' + actionId + ' visible-title visible-field"');
    expect(button).not.toContain('Overridden');
    const anonymous = buttonOf(renderToStaticMarkup(<Input type="password" placeholder="Do not borrow" />));
    expect(anonymous).not.toMatch(/aria-labelledby|Do not borrow/);
    expect(anonymous.match(/aria-label="([^"]+)"/)?.[1]).toBe(anonymous.match(/data-tooltip-content="([^"]+)"/)?.[1]);
    expect(buttonOf(renderToStaticMarkup(<Input aria-label="Normal text" />))).toBe('');
  });
});
