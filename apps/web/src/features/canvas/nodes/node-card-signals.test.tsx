import { NodeSchema } from '@orkeva/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TranslationKey } from '../../../subsystems/i18n';
import { getNodeFrameClasses, NodeStatusIndicator } from './NodePrimitives';

const locale = vi.hoisted(() => ({ value: 'en-US' as 'en-US' | 'zh-CN' }));
vi.mock('../../../subsystems/i18n', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../subsystems/i18n')>();
  return {
    ...original,
    useI18n: () => ({ t: (key: TranslationKey) => original.translate(locale.value, key) }),
  };
});

describe('canvas node signals', () => {
  it.each([
    ['failed', 'border-rose-500/75'],
    ['stale', 'border-amber-500/65'],
    ['waiting_guard', 'border-amber-500/80'],
  ] as const)('keeps the %s border when a node is selected', (status, border) => {
    expect(getNodeFrameClasses({ status }, 'selected', false).split(' ')).toEqual(
      expect.arrayContaining([border, 'orkeva-node-selected', 'opacity-100']),
    );
    expect(getNodeFrameClasses({ status }, 'normal', false)).toContain(border);
    expect(getNodeFrameClasses({ status }, 'normal', false)).not.toContain('orkeva-node-selected');
  });

  it('keeps path emphasis and the running signal separate from selection', () => {
    const running = { status: 'running' } as const;
    expect(getNodeFrameClasses(running, 'dimmed', false).split(' ')).toEqual(
      expect.arrayContaining(['opacity-35', 'saturate-50', 'orkeva-breathe']),
    );
    expect(getNodeFrameClasses(running, 'direct-upstream', false)).toContain('border-sky-500/75');
    expect(getNodeFrameClasses(running, 'direct-upstream', false)).not.toContain('orkeva-node-selected');
  });

  it.each([
    ['pending', 'Pending', '等待中'],
    ['running', 'Running', '运行中'],
    ['completed', 'Completed', '已完成'],
    ['failed', 'Failed', '失败'],
    ['stale', 'Stale', '已过时'],
    ['waiting_guard', 'Needs approval', '待确认'],
  ] as const)('makes the %s indicator readable without color or motion', (status, en, zh) => {
    const node = NodeSchema.parse({
      id: 'synthetic-card', title: 'Synthetic card', type: 'verify', prompt: '',
      position: { x: 0, y: 0 }, status,
    });
    locale.value = 'en-US';
    expect(renderToStaticMarkup(createElement(NodeStatusIndicator, { node }))).toContain(
      `class="sr-only">${en}</span>`,
    );
    locale.value = 'zh-CN';
    expect(renderToStaticMarkup(createElement(NodeStatusIndicator, { node }))).toContain(
      `class="sr-only">${zh}</span>`,
    );
  });
});
