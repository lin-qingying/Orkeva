import { type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type ResolvedLocale, translate } from '../../subsystems/i18n';
import { EdgeEndpointNavigation } from './EdgeEndpointNavigation';

type EndpointButton = ReactElement<{ children: string; disabled: boolean; onClick: () => void }>;
const getLabels = (locale: ResolvedLocale) => ({
  group: translate(locale, 'inspector.edgeEndpoints'),
  source: translate(locale, 'inspector.viewSource'),
  target: translate(locale, 'inspector.viewTarget'),
});

function setup(locale: ResolvedLocale, sourceId: string | undefined, targetId: string | undefined) {
  const selectNode = vi.fn<(nodeId: string) => void>();
  const labels = getLabels(locale);
  const navigation = EdgeEndpointNavigation({ sourceId, targetId, labels, selectNode });
  const buttons = navigation.props.children as EndpointButton[];
  return { markup: renderToStaticMarkup(navigation), buttons, labels, selectNode };
}

describe('navigation from a connection', () => {
  it.each([
    ['en-US', 'Connection endpoints', 'Open source node', 'Open target node'],
    ['zh-CN', '连线两端', '查看来源节点', '查看目标节点'],
  ] as const)('renders the two endpoint controls and routes each by exact ID in %s', (locale, group, source, target) => {
    const { markup, buttons, selectNode } = setup(locale, 'earlier-id', 'later-id');
    expect(markup).toContain(`role="group" aria-label="${group}"`);
    expect(markup).toContain('data-canvas-read-only-preview="true" class="nokey ');
    expect(markup).toContain(`>${source}</button>`);
    expect(markup).toContain(`>${target}</button>`);
    expect(buttons.map(({ props }) => [props.children, props.disabled])).toEqual([[source, false], [target, false]]);
    for (const { props } of buttons) props.onClick();
    expect(selectNode.mock.calls).toEqual([['earlier-id'], ['later-id']]);
  });

  it.each([[undefined, 'later-id'], ['earlier-id', undefined], [undefined, undefined]] as const)(
    'disables and never claims a missing endpoint (%s / %s)', (source, target) => {
      const { markup, buttons, selectNode } = setup('en-US', source, target);
      expect(buttons.map(({ props }) => props.disabled)).toEqual([source === undefined, target === undefined]);
      expect((markup.match(/ disabled=""/g) ?? []).length).toBe([source, target].filter((id) => id === undefined).length);
      for (const { props } of buttons) props.onClick();
      expect(selectNode.mock.calls.flat()).toEqual([source, target].filter((id) => id !== undefined));
    },
  );
});
