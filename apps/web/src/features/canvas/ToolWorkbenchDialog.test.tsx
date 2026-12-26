import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ToolWorkbenchDialog } from './ToolWorkbenchDialog';

const graph = vi.hoisted(() => ({
  activeTaskId: 'fixture-task', activeToolWorkbenchNodeId: 'fixture', toolWorkbenchOpening: 1,
  getTaskVisit: () => 4, loadingTask: false,
  graph: { id: 'fixture-graph', taskId: 'fixture-task', createdAt: 7, nodes: [
    { id: 'fixture', title: 'Fixture', toolConfig: {
      toolKind: 'database', sql: 'SELECT 481;', command: 'synthetic first command', url: 'http://127.0.0.1/fixture',
    } },
  ] },
  closeToolWorkbench: () => {},
}));
vi.mock('../../stores/graphStore', () => ({
  useGraphStore: (select: (state: typeof graph) => unknown) => select(graph),
}));
vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../services/tool-example', () => ({
  localToolExample: () => 'http://127.0.0.1/example.json',
}));

function markup(toolKind: string) {
  graph.graph.nodes[0]!.toolConfig.toolKind = toolKind;
  return renderToStaticMarkup(<ToolWorkbenchDialog />);
}

function expectLabel(html: string, element: 'textarea' | 'input' | 'combobox', label: string) {
  const labelTag = [...html.matchAll(/<div id="([^"]+)"[^>]*>([^<]+)<\/div>/g)]
    .find(([, , text]) => text === label);
  expect(labelTag).toBeDefined();
  const controls = element === 'combobox'
    ? html.match(/<button[^>]+role="combobox"[^>]*>/g)
    : html.match(new RegExp('<' + element + '(?: |>)[^>]*>', 'g'));
  expect(controls?.some(tag => tag.includes(`aria-labelledby="${labelTag?.[1]}"`))).toBe(true);
}

describe('visible tool workbench labels', () => {
  it('renders named passive reading regions with native code or result structure', () => {
    for (const [kind, label] of [
      ['terminal', 'Terminal output'], ['http_client', 'HTTP response'], ['database', 'Database query results'],
    ]) {
      const html = markup(kind!);
      expect(html).toContain('role="region" aria-label="' + label + '" data-reading-scroll-region="" tabindex="-1"');
      if (kind !== 'database') expect(html).toContain('<pre');
    }
  });

  it('names the SQL editor and database file with their visible text', () => {
    const html = markup('database');
    expectLabel(html, 'textarea', 'SQL query');
    expectLabel(html, 'input', 'SQLite file');
    expect(html).toContain('SELECT 481;');
  });

  it('links the actual HTTP method combobox and headers editor to visible labels', () => {
    const html = markup('http_client');
    expectLabel(html, 'combobox', 'HTTP method');
    expectLabel(html, 'textarea', 'Headers (JSON)');
    expectLabel(html, 'input', 'Request URL');
  });

  it('names the command, stdin and browser address without relying on placeholders', () => {
    const terminal = markup('terminal');
    expectLabel(terminal, 'input', 'Terminal command');
    expect(terminal).toContain('value="synthetic first command"');
    const stdin = /<label for="([^"]+)"[^>]*>Terminal input<\/label>/.exec(terminal);
    expect(stdin).toBeDefined();
    expect(terminal.match(/<input[^>]+>/g)?.some(tag => tag.includes(`id="${stdin?.[1]}"`))).toBe(true);
    const browser = markup('browser');
    expectLabel(browser, 'input', 'Browser address');
    expect(browser).toContain('value="http://127.0.0.1/fixture"');
  });
});
