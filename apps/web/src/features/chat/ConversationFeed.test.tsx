import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatMessageSchema } from '@orkeva/shared';
import { ConversationFeed } from './ConversationFeed';

const scenario = vi.hoisted(() => ({ busy: false }));
vi.mock('../../stores/graphStore', async (original) => {
  const mod = await original<typeof import('../../stores/graphStore')>();
  type State = ReturnType<typeof mod.useGraphStore.getState>;
  return { ...mod, useGraphStore: <T,>(select: (state: State) => T) => select({
    ...mod.useGraphStore.getInitialState(), activeTaskId: 'fixture', chatRevision: 1,
    sendingMessage: scenario.busy,
    messages: (['user', 'assistant', 'assistant'] as const).map((role, index) => ChatMessageSchema.parse({
      role, id: String(index), taskId: 'fixture', content: String(index), createdAt: index,
    })),
  }) };
});
vi.mock('./RichComposer', () => ({ RichComposer: () => null }));

function renderRows() {
  const html = renderToStaticMarkup(<ConversationFeed />);
  const actions = [...html.matchAll(/<button\b[^>]*>/g)].map(match => match[0])
    .filter(tag => tag.includes('data-action-touch-target="comfortable"'));
  return { html, actions };
}

describe('conversation message actions', () => {
  it('uses scoped contextual controls for user/old replies and discoverable controls for the latest reply', () => {
    scenario.busy = false;
    const { html, actions } = renderRows();
    expect(html.match(/data-context-actions=/g)).toHaveLength(3);
    expect(actions).toHaveLength(6);
    expect(actions.map(tag => tag.includes('data-contextual-action='))).toEqual([true, true, true, true, false, false]);
    expect(actions.every(tag => tag.includes('aria-label='))).toBe(true);
    expect(actions.some(tag => tag.includes('disabled='))).toBe(false);
  });

  it('keeps editing and regeneration disabled during send without disabling copy', () => {
    scenario.busy = true;
    try {
      expect(renderRows().actions.map(tag => tag.includes('disabled='))).toEqual([false, true, false, true, false, true]);
    } finally { scenario.busy = false; }
  });
});
