import { describe, expect, it } from 'vitest';
import { GraphSchema, type EdgePayloadMode } from '@orkeva/shared';
import { compileNodeContext, estimateTokens, formatCompiledContextXml } from '../context/compiler.js';

const MARKER = '... [已按上下文预算裁剪]';

function graphFor(
  budget: number,
  inputs: Array<{ id: string; mode?: EdgePayloadMode; content: string }>,
  rootGoal = 'Preserve the inherited goal',
) {
  const graph = GraphSchema.parse({
    id: 'g', taskId: 't', title: 'Compile fixture', repoPath: '/fixture',
    rootGoal, createdAt: 1, updatedAt: 1,
    nodes: [
      { id: 'target', type: 'code', title: 'Consumer', prompt: '', position: { x: 0, y: 0 } },
      ...inputs.map((input) => ({
        id: input.id, type: 'code', title: '来源<&"'.repeat(30), prompt: '',
        position: { x: 0, y: 0 }, artifact: { summary: input.content },
      })),
    ],
    edges: inputs.map((input) => ({
      id: input.id, source: input.id, target: 'target', payloadMode: input.mode ?? 'summary',
    })),
  });
  // Exercise the compiler's defensive zero budget even though settings require a positive value.
  graph.nodes[0]!.config.budgetTokens = budget;
  return graph;
}

function expectWithinBudget(ctx: ReturnType<typeof compileNodeContext>) {
  for (const slice of ctx.slices) expect(slice.tokens).toBe(estimateTokens(slice.content));
  expect(ctx.totalTokens).toBe(ctx.slices.reduce((sum, slice) => sum + slice.tokens, 0));
  expect(ctx.totalTokens).toBeLessThanOrEqual(ctx.budgetTokens);
}

describe('compiled upstream payload budget', () => {
  it.each([
    ['Chinese without word separators', '仓颉编译器的测试输出'.repeat(500), 1000],
    ['English with a small budget', 'Repeat the build on every supported target. '.repeat(200), 24],
    ['mixed long input', '混排 build output 👋🏽\n'.repeat(24_000), 1_113],
  ] as const)('bounds %s with the same estimator and counts the cutoff marker', (_label, content, budget) => {
    const graph = graphFor(budget, [{ id: 'result', content }]);
    const ctx = compileNodeContext(graph, 'target');
    expectWithinBudget(ctx);
    expect(ctx.slices).toHaveLength(1);
    const slice = ctx.slices[0]!;
    expect(slice.truncated).toBe(true);
    expect(slice.content).toContain(MARKER);
    expect(slice.content.startsWith(content.slice(0, 4))).toBe(true);
    expect(formatCompiledContextXml(ctx)).toContain('truncated="true"');
    expect(graph.nodes[1]!.artifact!.summary).toBe(content);
  });

  it('does not split emoji joined by modifiers or a zero-width joiner', () => {
    const emoji = '👩🏽‍💻';
    const ctx = compileNodeContext(graphFor(21, [{ id: 'emoji', content: emoji.repeat(500) }]), 'target');
    expectWithinBudget(ctx);
    const clipped = ctx.slices[0]!.content;
    const prefix = clipped.slice(0, clipped.indexOf('\n' + MARKER));
    expect(prefix).toMatch(/^(?:👩🏽‍💻)+$/u);
  });

  it('keeps existing priority, original output order and useful prefixes when possible', () => {
    const content = [
      { id: 'summary', content: '重要结论'.repeat(200) },
      { id: 'full', mode: 'full' as const, content: '其他补充'.repeat(200) },
    ];
    const moderate = compileNodeContext(graphFor(172, content), 'target');
    expectWithinBudget(moderate);
    expect(moderate.slices.map((s) => s.edgeId)).toEqual(['summary', 'full']);
    expect(moderate.slices.every((s) => s.content.includes(MARKER))).toBe(true);

    const tiny = compileNodeContext(graphFor(21, content), 'target');
    expectWithinBudget(tiny);
    expect(tiny.slices.map((s) => s.edgeId)).toEqual(['summary']);
    expect(tiny.slices[0]!.content.startsWith('重要结论')).toBe(true);
  });

  it.each([0, 1, 5])('omits long payload when even the marker cannot fit (%d)', (budget) => {
    const ctx = compileNodeContext(graphFor(budget, [{ id: 'large', content: '输出'.repeat(500) }]), 'target');
    expectWithinBudget(ctx);
    expect(ctx.slices).toEqual([]);
    expect(ctx.totalTokens).toBe(0);
    expect(formatCompiledContextXml(ctx)).toBe('<upstream_context root_goal="Preserve the inherited goal" />\n');
  });

  it('keeps an exact-fit slice and leaves XML metadata and inherited root outside the payload count', () => {
    const graph = graphFor(1, [{ id: 'source&node', content: 'ok' }], '<目标&root>'.repeat(300));
    const ctx = compileNodeContext(graph, 'target');
    expectWithinBudget(ctx);
    expect(ctx.slices[0]).toMatchObject({ content: 'ok', tokens: 1, truncated: false });
    expect(ctx.rootGoal).toBe(graph.rootGoal);
    const xml = formatCompiledContextXml(ctx);
    expect(xml).toContain('node="source&amp;node"');
    expect(xml).toContain('root_goal="&lt;目标&amp;root&gt;');
    expect(estimateTokens(xml)).toBeGreaterThan(ctx.totalTokens);
  });
});
