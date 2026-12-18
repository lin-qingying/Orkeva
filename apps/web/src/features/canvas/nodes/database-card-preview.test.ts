import { ReactFlowProvider } from '@xyflow/react';
import { NodeSchema, type ToolNodeSnapshot } from '@orkeva/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolShellNode } from './ToolShellNode';

type Result = Pick<ToolNodeSnapshot, 'columns' | 'rows' | 'rowCount' | 'rowsTruncated'>;
const columns = ['first', 'second', 'third', 'fourth', 'hidden-fifth'];
const rows = Array.from({ length: 5 }, (_, index) => [`row-${index + 1}`, 2, 3, 4, 'hidden-cell']);

function renderResult(result: Result, language = 'en-US') {
  vi.stubGlobal('navigator', { language });
  const node = NodeSchema.parse({
    id: 'database-fixture', title: 'Database fixture', prompt: '', type: 'tool', nodeKind: 'tool',
    position: { x: 0, y: 0 }, toolConfig: { toolKind: 'database' },
    toolSnapshot: { status: 'ok', ...result },
  });
  return renderToStaticMarkup(createElement(ReactFlowProvider, {
    children: createElement(ToolShellNode, { node, highlightState: 'normal', isShaking: false }),
  }));
}

describe('canvas database card preview disclosure', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('labels the visible rows and columns without treating the available page as the total', () => {
    const html = renderResult({ columns, rows, rowCount: 12 });
    expect(html).toContain('<figcaption');
    expect(html).toContain('Showing 3 of 12 rows');
    expect(html).toContain('4 of 5 columns');
    expect(html).toContain('row-3');
    expect(html).not.toContain('row-4');
    expect(html).not.toContain('hidden-fifth');
    expect(html).not.toContain('hidden-cell');
  });

  it('does not invent a total when the server capped its preview', () => {
    const html = renderResult({ columns, rows, rowCount: 999, rowsTruncated: true });
    expect(html).toContain('Showing 3 preview rows; total not counted');
    expect(html).toContain('4 of 5 columns');
    expect(html).not.toContain('999');
  });

  it('can show a true empty result, but distinguishes a first row over the limit', () => {
    expect(renderResult({ columns: ['only'], rows: [], rowCount: 0 })).toContain('No rows returned');
    const capped = renderResult({ columns: ['only'], rows: [], rowsTruncated: true });
    expect(capped).toContain('No preview rows. Row exceeds preview limit; total not counted');
    expect(capped).not.toContain('No rows returned');
  });

  it('treats a legacy snapshot without a count as unknown and falls back in Chinese', () => {
    expect(renderResult({ columns: ['only'], rows: [[1]] })).toContain('Showing 1 preview row; total unknown');
    expect(renderResult({ columns: ['only'], rows: [] })).toContain('No rows available to preview; total unknown');
    const chinese = renderResult({ columns, rows, rowsTruncated: true }, 'zh-CN');
    expect(chinese).toContain('预览前 3 行，未统计总行数');
    expect(chinese).toContain('前 4 列，共 5 列');
    expect(renderResult({ columns: ['only'], rows: [], rowsTruncated: true }, 'zh-CN')).toContain('单行超出预览上限，未统计总行数');
    expect(renderResult({ columns: ['only'], rows: [], rowCount: 0 }, 'zh-CN')).toContain('结果为空（0 行）');
  });

  it('does not claim there is a result when only table metadata is present', () => {
    const html = renderResult({});
    expect(html).not.toContain('<figcaption');
    expect(html).toContain('Double-click to inspect schema');
  });
});
