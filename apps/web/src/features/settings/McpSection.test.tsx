import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { McpSection } from './McpSection';

vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (select: (state: { settings: { mcpServers: [] }; patchSettings: () => Promise<boolean> }) => unknown) =>
    select({ settings: { mcpServers: [] }, patchSettings: async () => true }),
}));

describe('MCP settings editor', () => {
  it('uses a named native submit form with visible labels and one disabled empty-draft action', () => {
    const html = renderToStaticMarkup(<McpSection />);
    const form = html.match(/<form\b[^>]*aria-label="Add External MCP Server \(Stdio\)"[^>]*>([\s\S]*?)<\/form>/);
    expect(form).toBeDefined();
    const content = form?.[1] ?? '';
    for (const label of ['Server name', 'Command']) {
      const current = [...content.matchAll(/<div id="([^"]+)"[^>]*>([^<]+)<\/div>/g)]
        .find(([, , title]) => title === label);
      expect(current).toBeDefined();
      expect(content.match(/<input\b[^>]*>/g)?.some(input => input.includes(`aria-labelledby="${current?.[1]}"`))).toBe(true);
    }
    const submit = content.match(/<button\b[^>]*type="submit"[^>]*>/g) ?? [];
    expect(submit).toHaveLength(1);
    expect(submit[0]).toContain(' disabled=""');
  });
});
