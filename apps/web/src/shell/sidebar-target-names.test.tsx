import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IconButton } from '../components/ui/ActionButton';
import { translate, type ResolvedLocale, type TranslationKey } from '../subsystems/i18n';
import { sidebarTargetNames } from './sidebar-target-names';

const t = (lang: ResolvedLocale) => (key: TranslationKey, vars?: Record<string, string | number>) => translate(lang, key, vars);

describe('Sidebar row action names', () => {
  it('distinguishes duplicate and blank titles without using IDs or paths', () => {
    expect(sidebarTargetNames(['  Shared  ', '', 'shared', 'Tests'], 'task', t('en-US')))
      .toEqual(['Shared (task 1)', 'Untitled task 2', 'shared (task 3)', 'Tests']);
    expect(sidebarTargetNames(['项目', '项目', '   ', '另一个项目'], 'project', t('zh-CN')))
      .toEqual(['项目（项目 1）', '项目（项目 2）', '未命名项目 3', '另一个项目']);
  });

  it.each([
    ['en-US', 'Archive', 'Archive task: Report · Design'],
    ['zh-CN', '归档', '归档任务：Report · Design'],
  ] as const)('keeps the %s tooltip generic while naming the specific action target', (locale, tooltip, accessible) => {
    const label = t(locale)('sidebar.archive');
    const markup = renderToStaticMarkup(<IconButton label={label} icon={<svg />}
      aria-label={t(locale)('sidebar.archiveTaskTarget', { task: 'Report', project: 'Design' })} />);
    expect(markup).toContain(`data-tooltip-content="${tooltip}"`);
    expect(markup).toContain(`aria-label="${accessible}"`);
  });
});
