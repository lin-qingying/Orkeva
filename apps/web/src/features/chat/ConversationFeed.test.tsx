import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatMessageSchema } from '@orkeva/shared';
import { ConversationFeed } from './ConversationFeed';
import { MarkdownView } from '../../components/ui/MarkdownView';

const scenario = vi.hoisted(() => ({ busy: false }));
vi.mock('../../stores/graphStore', async (original) => {
  const mod = await original<typeof import('../../stores/graphStore')>();
  type State = ReturnType<typeof mod.useGraphStore.getState>;
  return { ...mod, useGraphStore: Object.assign(<T,>(select: (state: State) => T) => select({
    ...mod.useGraphStore.getInitialState(), activeTaskId: 'fixture', chatRevision: 1,
    sendingMessage: scenario.busy,
    messages: (['user', 'assistant', 'system', 'user', 'assistant'] as const).map((role, index) => ChatMessageSchema.parse({
      role, id: 'fixture-id-' + index, taskId: 'fixture', createdAt: index,
      content: role === 'assistant' ? ['fixture body', '```ts', 'fixture A', '```', 'later', '```ts', 'fixture B', '```'].join('\n') : 'fixture body ' + index,
      eventKind: role === 'system' ? 'orchestration' : 'message',
    })),
  }), { subscribe: mod.useGraphStore.subscribe }) };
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
    expect(html.match(/data-context-actions=/g)).toHaveLength(4);
    expect(actions).toHaveLength(8);
    expect(actions.map(tag => tag.includes('data-contextual-action='))).toEqual([true, true, true, true, true, true, false, false]);
    expect(actions.every(tag => tag.includes('aria-label='))).toBe(true);
    expect(actions.some(tag => tag.includes('disabled='))).toBe(false);
  });

  it.each(['en-US', 'zh-CN'])('identifies each action by its displayed turn, but never echoes the content or ID (%s)', locale => {
    vi.stubGlobal('navigator', { language: locale });
    try {
      const { actions } = renderRows();
      const short = locale === 'en-US' ? ['Copy', 'Edit &amp; resend', 'Copy reply', 'Regenerate']
        : ['复制', '编辑并重发', '复制回复', '重新生成'];
      for (let turn = 1; turn <= 2; turn++) {
        const names = locale === 'en-US'
          ? [`Copy message ${turn}`, `Edit &amp; resend message ${turn}`, `Copy reply ${turn}`, `Regenerate reply ${turn}`]
          : [`复制第 ${turn} 条消息`, `编辑并重发第 ${turn} 条消息`, `复制第 ${turn} 条回复`, `重新生成第 ${turn} 条回复`];
        names.forEach((name, i) => {
          const action = actions[(turn - 1) * 4 + i];
          expect(action).toContain('aria-label="' + name + '"');
          expect(action).toContain('data-tooltip-content="' + short[i] + '"');
          expect(action).not.toMatch(/fixture-id|fixture body/);
        });
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(['en-US', 'zh-CN'])('names code-copy controls by actual reply and fenced block order (%s)', language => {
    vi.stubGlobal('navigator', { language });
    try {
      const { html } = renderRows();
      const en = language === 'en-US';
      for (const reply of [1, 2]) {
        for (const block of [1, 2]) {
          const name = en ? `Copy code block ${block} in reply ${reply}` : `复制第 ${reply} 条回复中的第 ${block} 个代码块`;
          expect(html).toContain('aria-label="' + name + '"');
        }
      }
      const other = renderToStaticMarkup(<MarkdownView content={['Heading', '```', 'fixture A', '```'].join('\n')} />);
      expect(other).toContain('aria-label="' + (en ? 'Copy code block 1' : '复制第 1 个代码块') + '"');
      expect(other).toContain('data-tooltip-content="' + (en ? 'Copy' : '复制') + '"');
      expect(other).not.toMatch(/aria-label="[^"]*fixture/);
    } finally { vi.unstubAllGlobals(); }
  });

  it('keeps editing and regeneration disabled during send without disabling copy', () => {
    scenario.busy = true;
    try {
      expect(renderRows().actions.map(tag => tag.includes('disabled='))).toEqual([false, true, false, true, false, true, false, true]);
    } finally { scenario.busy = false; }
  });
});
