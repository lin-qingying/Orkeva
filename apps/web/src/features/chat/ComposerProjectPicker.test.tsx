import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProjectSchema, type Project } from '@orkeva/shared';
import { ComposerProjectPicker, composerProjectOptions } from './ComposerProjectPicker';

const state = vi.hoisted(() => ({ settings: { locale: 'en-US' } }));
vi.mock('../../stores/projectStore', async () => {
  // The picker is rendered with a confirmed collection, but downstream
  // consumers also subscribe/read the bound store. Keep the actual Zustand
  // surface instead of a selector-only function that cannot own updates.
  const { create } = await import('zustand');
  return { useProjectStore: create(() => ({
    projects: [] as Project[], loading: false, loadStatus: 'ready' as const,
    loadProjects: async () => [] as Project[],
  })) };
});
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (select: (store: typeof state) => unknown) => select(state),
}));

const project = (id: string, name: string, repoPath: string, branch = 'main'): Project =>
  ProjectSchema.parse({ id, name, repoPath, gitStatus: { isGitRepo: true, branch }, createdAt: 0, updatedAt: 0 });

const projects = [
  project('a', 'Orkeva', '/work/alpha/app'),
  project('b', 'Orkeva', '/work/beta/app', 'Release/Fix'),
  project('c', 'Notes', 'C:\\Documents\\Notes'),
];

// Inspect the native creation action, not incidental text-node placement:
// a shared ActionButton decorates its visible label and hides the adjacent icon.
function expectCreationAction(html: string, label: string) {
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter(([, attributes]) => attributes!.includes('data-tooltip-content="' + label + '"'));
  expect(buttons).toHaveLength(1);
  const [, attributes, contents] = buttons[0]!;
  expect(attributes).toContain('type="button"');
  expect(attributes).not.toContain('role="option"');
  expect(contents!.replace(/<[^>]+>/g, '')).toBe(label);
  expect(contents).toMatch(/<span\b[^>]*aria-hidden="true"[^>]*><svg\b/);
}

describe('composer project picker', () => {
  it('filters case-insensitively by words in names, paths and branches with duplicate names distinguished by path', () => {
    expect(composerProjectOptions(projects, '  OrkEVA FIX ').map(({ project, pathLabel }) => [project.id, pathLabel]))
      .toEqual([['b', 'beta/app']]);
    expect(composerProjectOptions(projects, 'documents/notes')).toEqual([{ project: projects[2] }]);
    expect(composerProjectOptions(projects, 'missing')).toEqual([]);
    expect(composerProjectOptions(projects, '').map(option => option.pathLabel)).toEqual(['alpha/app', 'beta/app', undefined]);
  });

  it('renders an accessible search and list with one indicated selection and a separate creation button', () => {
    state.settings.locale = 'en-US';
    const html = renderToStaticMarkup(<ComposerProjectPicker id="project-picker" projects={projects} selectedId="b" maxHeight={180}
      onSelect={vi.fn()} onCreate={vi.fn()} ownsKey={() => true} onTabBoundary={vi.fn()} />);
    expect(html).toContain('role="dialog" aria-label="Select project"');
    expect(html).toContain('data-popup-initial-focus=""');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-controls="project-picker-list"');
    expect(html).toContain('aria-activedescendant="project-picker-list-b"');
    expect(html).toMatch(/id="project-picker-list-b" type="button" role="option" aria-selected="true"/);
    expect(html.match(/role="option" aria-selected="(?:true|false)" tabindex="-1"/g)).toHaveLength(3);
    expectCreationAction(html, 'New project');
  });

  it('keeps project creation visible in the Chinese empty state', () => {
    state.settings.locale = 'zh-CN';
    const html = renderToStaticMarkup(<ComposerProjectPicker id="project-picker" projects={[]} selectedId={null} maxHeight={180}
      onSelect={vi.fn()} onCreate={vi.fn()} ownsKey={() => true} onTabBoundary={vi.fn()} />);
    expect(html).toContain('placeholder="搜索项目"');
    expect(html).toContain('暂无项目');
    expectCreationAction(html, '新建项目');
    expect(html).not.toContain('aria-activedescendant');
  });
});
