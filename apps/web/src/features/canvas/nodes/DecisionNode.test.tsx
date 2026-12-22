import { NodeSchema, type GraphNode } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DecisionNode } from './DecisionNode';

const fixture = vi.hoisted(() => ({ nodes: [] as GraphNode[] }));
vi.mock('../../../stores/graphStore', () => {
  const getState = () => ({
    activeTaskId: 'fixture-task', loadingTask: false, getTaskVisit: () => 1,
    graph: { taskId: 'fixture-task', id: 'fixture-graph', createdAt: 10, nodes: fixture.nodes },
  });
  return { useGraphStore: Object.assign(
    (select: (state: ReturnType<typeof getState>) => unknown) => select(getState()), { getState },
  ) };
});
vi.mock('./NodePrimitives', () => ({
  getNodeFrameClasses: () => '',
  NodeStatusIndicator: () => null,
  OmniHandles: () => null,
}));

describe('canvas custom decision controls', () => {
  it('gives the selected native option and unselected sibling truthful pressed/disabled semantics', () => {
    const node = NodeSchema.parse({
      id: 'internal-id', title: 'Fixture decision', type: 'decision', prompt: '', position: { x: 0, y: 0 },
      decisionState: { question: 'Choose', options: [{ id: 'x', label: 'One' }, { id: 'y', label: 'Two' }],
        selectedOptionId: 'x', decidedAt: 20, allowCustom: false },
    });
    fixture.nodes = [node];
    vi.stubGlobal('navigator', { language: 'en-US' });
    try {
      const html = renderToStaticMarkup(<DecisionNode node={node} highlightState="normal" isShaking={false} />);
      expect(html).toContain('role="group" aria-label="Decision options: Fixture decision"');
      expect(html).toContain('aria-label="One" aria-pressed="true" aria-disabled="true"');
      expect(html).toContain('aria-label="Two" aria-pressed="false"');
      expect(html).not.toMatch(/<button[^>]* (?:disabled="")/);
      expect(html).toMatch(/<svg(?=[^>]*aria-hidden="true")(?=[^>]*lucide-check)[^>]*>/);
    } finally {
      fixture.nodes = [];
      vi.unstubAllGlobals();
    }
  });

  it.each(['en-US', 'zh-CN'])('names each native form, field and submit with its target while keeping short hover (%s)', language => {
    vi.stubGlobal('navigator', { language });
    try {
      const en = language === 'en-US';
      fixture.nodes = [1, 2].map(number => NodeSchema.parse({
        id: 'fixture-internal-' + number, title: 'Decision', type: 'decision', prompt: 'Fixture question',
        position: { x: 0, y: 0 },
        decisionState: { question: 'Fixture question', customAnswer: 'Fixture answer ' + number },
      }));
      const html = renderToStaticMarkup(<>{fixture.nodes.map(node =>
        <DecisionNode key={node.id} node={node} highlightState="normal" isShaking={false} />)}</>);
      const tags = Array.from(html.matchAll(/<(form|input|button)\b[^>]+>/g), m => m[0]);
      expect(tags).toHaveLength(6);
      for (const number of [1, 2]) {
        const target = en ? `Decision (node ${number})` : `Decision（节点 ${number}）`;
        const scoped = en ? `Custom decision: ${target}` : `自定义决定：${target}`;
        const submit = en ? `Submit decision: ${target}` : `提交决定：${target}`;
        const [form, input, button] = tags.slice((number - 1) * 3, number * 3);
        if (!form || !input || !button) throw new Error('Missing native controls for fixture decision ' + number);
        expect(form).toContain('aria-label="' + scoped + '"');
        expect(input).toContain('aria-label="' + scoped + '"');
        expect(button).toContain('aria-label="' + submit + '"');
        expect(button).toContain('type="submit"');
        expect(button).toContain(en ? 'data-tooltip-content="Submit decision"' : 'data-tooltip-content="提交决定"');
        expect([form, input, button].map(tag => tag.match(/aria-label="([^"]+)"/)?.[1]).join(' ')).not.toMatch(/internal|Fixture question|Fixture answer/);
      }
    } finally {
      fixture.nodes = [];
      vi.unstubAllGlobals();
    }
  });
});
