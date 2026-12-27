import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FieldRow } from './SectionCard';
import { SegmentedControl } from './SegmentedControl';

const options = [{ value: 'system', label: 'System' }, { value: 'manual', label: 'Manual' }];
const control = (ariaLabel?: string) => <SegmentedControl value="system" options={options} onChange={vi.fn()} ariaLabel={ariaLabel} />;
const visibleId = (markup: string, label: string) => [...markup.matchAll(/<div id="([^"]+)"[^>]*>([^<]+)<\/div>/g)]
  .find(([, , text]) => text === label)?.[1];

describe('segmented control field associations', () => {
  it('names identical options through their own visible localized FieldRow and description', () => {
    const fields = [
      ['界面语言', '切换整个应用的界面语言与日期时间格式'],
      ['主题外观', '同步调整窗口界面、画布背景、节点与代码变更配色'],
    ];
    const html = renderToStaticMarkup(<>{fields.map(([label, description]) => (
      <FieldRow key={label} label={label!} description={description} control={control()} />
    ))}</>);
    const groups = html.match(/<div role="group"[^>]+>/g) ?? [];
    expect(groups).toHaveLength(2);
    fields.forEach(([label, description], i) => {
      const labelledBy = visibleId(html, label!);
      const describedBy = visibleId(html, description!);
      expect(labelledBy).toBeDefined();
      expect(describedBy).toBeDefined();
      expect(groups[i]).toContain(`aria-labelledby="${labelledBy}"`);
      expect(groups[i]).toContain(`aria-describedby="${describedBy}"`);
      expect(groups[i]).not.toContain('aria-label=');
    });
    expect(new Set(groups).size).toBe(2);
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(4);
    expect(buttons.every(button => button.includes('type="button"'))).toBe(true);
    expect(buttons.filter(button => button.includes('aria-pressed="true"'))).toHaveLength(2);
    expect(buttons.filter(button => button.includes('aria-pressed="false"'))).toHaveLength(2);
  });

  it('keeps an explicit accessible name and still exposes inherited help', () => {
    const html = renderToStaticMarkup(
      <FieldRow label="Visible field" description="Useful field help" control={control('Explicit name')} />,
    );
    const group = html.match(/<div role="group"[^>]+>/)?.[0];
    expect(group).toContain('aria-label="Explicit name"');
    expect(group).not.toContain('aria-labelledby=');
    expect(group).toContain(`aria-describedby="${visibleId(html, 'Useful field help')}"`);
  });

  it('leaves standalone unnamed options as ordinary, natively focusable buttons', () => {
    const html = renderToStaticMarkup(control());
    expect(html).not.toContain('role="group"');
    expect(html).not.toContain('tabindex=');
    expect(html).not.toContain('aria-describedby=');
    expect(html).toMatch(/<button[^>]+type="button"[^>]+aria-pressed="true"/);
  });
});


describe('compact and chip selection controls', () => {
  it.each(['compact', 'chips'] as const)('retains native focusability and one explicit pressed option for %s', appearance => {
    const html = renderToStaticMarkup(<SegmentedControl value="manual" options={options}
      onChange={vi.fn()} ariaLabel="Selection group" appearance={appearance} />);
    expect(html).toContain('role="group" aria-label="Selection group"');
    expect(html).not.toContain('tabindex=');
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('aria-pressed="false"');
    expect(buttons[1]).toContain('aria-pressed="true"');
  });
});

it('uses the shared touch-target contract for wrapping toolbar options without duplicating accessible names', () => {
  const html = renderToStaticMarkup(<SegmentedControl value="manual" options={options} onChange={vi.fn()}
    ariaLabel="Model filter" wrap touchTarget="comfortable" />);
  expect(html).toContain('role="group" aria-label="Model filter"');
  expect(html).toContain('max-w-full flex-wrap');
  expect(html.match(/data-action-touch-target="comfortable"/g)).toHaveLength(2);
  expect(html.match(/>Manual</g)).toHaveLength(1);
  expect(html.match(/>System</g)).toHaveLength(1);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
});
