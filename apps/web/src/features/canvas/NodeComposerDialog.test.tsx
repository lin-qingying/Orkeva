import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NodeComposerRequest } from '../../stores/graphStore';
import { NodeComposerDialog } from './NodeComposerDialog';

const fixture = vi.hoisted(() => ({
  request: null as NodeComposerRequest | null,
  locale: 'en-US' as 'en-US' | 'zh-CN',
}));

vi.mock('../../stores/graphStore', () => ({
  useGraphStore: (select: (state: unknown) => unknown) => select({
    activeTaskId: 'fixture-task',
    graph: { nodes: [{ id: 'parent', title: 'Parent fixture' }] },
    nodeComposerRequest: fixture.request,
    closeNodeComposer: vi.fn(),
  }),
}));
vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../subsystems/i18n', async importActual => {
  const actual = await importActual<typeof import('../../subsystems/i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      locale: fixture.locale,
      t: (key: Parameters<typeof actual.translate>[1]) => actual.translate(fixture.locale, key),
    }),
  };
});

function render(request: NodeComposerRequest, locale: 'en-US' | 'zh-CN' = 'en-US') {
  fixture.request = request;
  fixture.locale = locale;
  return renderToStaticMarkup(<NodeComposerDialog />);
}

function expectLabel(html: string, element: 'input' | 'textarea' | 'combobox', label: string) {
  const name = [...html.matchAll(/<(?:div|span) id="([^"]+)"[^>]*>([^<]+)<\/(?:div|span)>/g)]
    .find(([, , text]) => text === label)?.[1];
  expect(name, 'visible label for ' + label).toBeDefined();
  const tags = element === 'combobox' ? html.match(/<button[^>]*role="combobox"[^>]*>/g)
    : html.match(new RegExp('<' + element + '\\b[^>]*>', 'g'));
  const control = tags?.find(tag => tag.includes('aria-labelledby="' + name + '"'));
  expect(control, 'control linked to ' + label).toBeDefined();
  return control!;
}

const pressed = (html: string) => [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/g)]
  .map(([, children]) => children!.replace(/<[^>]+>/g, ''));

describe('accessible node creation fields', () => {
  it('names tool controls from visible labels with the selected value described separately', () => {
    const html = render({ mode: 'standalone', position: { x: 0, y: 0 }, defaultType: 'tool' });
    const tool = expectLabel(html, 'combobox', 'Software tool');
    const selectedValueId = /aria-describedby="([^"]+)"/.exec(tool)?.[1];
    expect(selectedValueId).toBeDefined();
    expect(html).toContain('id="' + selectedValueId + '"');
    expect(html).toContain('>Terminal</span>');
    expectLabel(html, 'input', 'Title');
    expectLabel(html, 'input', 'Command (optional)');
    expect(html).toContain('role="group" aria-label="Node type"');
    expect(html.match(/role="group" aria-labelledby=/g)).toHaveLength(4);
    expect(pressed(html)).toEqual(['Live Tool']);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(18);
  });

  it('links distinct artifact and decision fields without depending on placeholder text', () => {
    const artifact = render({ mode: 'standalone', position: { x: 0, y: 0 }, defaultType: 'artifact' });
    expectLabel(artifact, 'combobox', 'Artifact kind');
    expectLabel(artifact, 'textarea', 'Initial content (Markdown)');
    const decision = render({ mode: 'standalone', position: { x: 0, y: 0 }, defaultType: 'decision' });
    expectLabel(decision, 'textarea', 'Options (one per line)');
    expectLabel(decision, 'textarea', 'Decision question');
  });

  it('exposes the preset choices in each append group and the separate prompt label', () => {
    const html = render({ mode: 'append', parentNodeId: 'parent', defaultType: 'code', defaultPayloadMode: 'diff' });
    expectLabel(html, 'textarea', 'Node prompt');
    expect(html).toMatch(/role="group" aria-labelledby="[^"]+"[^>]*><span id="[^"]+"[^>]*>Edge kind</);
    expect(html).toMatch(/role="group" aria-labelledby="[^"]+"[^>]*><span id="[^"]+"[^>]*>Payload mode</);
    expect(pressed(html)).toEqual(['Code', 'Context', 'diff']);
  });

  it('links the same displayed field names in Chinese', () => {
    const html = render({ mode: 'standalone', position: { x: 0, y: 0 }, defaultType: 'tool' }, 'zh-CN');
    expectLabel(html, 'input', '节点标题');
    expectLabel(html, 'combobox', '软件工具类型');
    expectLabel(html, 'input', '启动命令（可选）');
    expect(html).toContain('role="group" aria-label="节点类型"');
  });
});
