import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Run } from '@orkeva/shared';
import { archivedAttemptSteps } from './ArchivedAttemptSteps';
import { RunInputManifest } from './RunInputManifest';

const scope = JSON.stringify(['task', 'graph', 10, 'node']);

function sample(id = 'archive-a', tool = 'read_file'): Run {
  return {
    id, nodeId: 'node', startedAt: 100, endedAt: 150, status: 'completed',
    compiledContext: { nodeId: 'node', compiledAt: 100, slices: [], rootGoal: '', totalTokens: 0, budgetTokens: 12 },
    output: 'OUTPUT_NOT_AN_INDEX_FIELD',
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    steps: [
      { id: 'step-text', kind: 'text', timestamp: 101, content: 'TEXT_NOT_AN_INDEX_FIELD' },
      { id: 'step-call', kind: 'tool', tool, status: 'error', callId: 'call', timestamp: 102,
        argsSummary: 'ARGS_NOT_AN_INDEX_FIELD', preview: 'PREVIEW_NOT_AN_INDEX_FIELD' },
      { id: 'step-thinking', kind: 'thinking', timestamp: 103, content: 'THINKING_NOT_AN_INDEX_FIELD' },
    ],
  };
}

function render(attempts: Run[], selectedRunId: string | undefined, isZh: boolean) {
  return renderToStaticMarkup(createElement(RunInputManifest, {
    attempts, selectedRunId, latestRunId: 'archive-b', evidencePanelScope: scope,
    onSelectRun: () => {}, isZh,
  }));
}

describe('saved step index pinned to the selected attempt', () => {
  it('projects ordered step categories and statuses without touching content or borrowing a later run', () => {
    const selected = sample();
    const newer = sample('archive-b', 'other_tool');
    const read = (key: string) => { throw new Error('Read unprojected ' + key); };
    Object.defineProperty(selected.steps[0], 'content', { get: () => read('text') });
    Object.defineProperty(selected.steps[1], 'tool', { get: () => read('model tool name') });
    Object.defineProperty(selected.steps[1], 'argsSummary', { get: () => read('arguments') });
    Object.defineProperty(selected.steps[1], 'preview', { get: () => read('preview') });
    Object.defineProperty(selected.steps[2], 'content', { get: () => read('reasoning') });
    const result = archivedAttemptSteps(scope, selected.id, selected);
    expect(result.state).toBe('ready');
    expect(result.state === 'ready' && result.rows).toEqual([
      { kind: 'text' }, { kind: 'tool', status: 'error' }, { kind: 'thinking' },
    ]);
    expect(archivedAttemptSteps(scope, selected.id, newer)).toEqual({ state: 'unavailable' });
  });

  it('keeps status but never displays either a familiar or unknown model-provided name', () => {
    for (const name of ['read_file', 'project-notes.md', 'ASCII_ARCHIVE_MARKER', 'samples/menu.fixture']) {
      const selected = sample('archive-a', name);
      const result = archivedAttemptSteps(scope, selected.id, selected);
      expect(result.state === 'ready' && result.rows[1]).toEqual({ kind: 'tool', status: 'error' });
      expect(JSON.stringify(result)).not.toContain(name);
    }
  });

  it('distinguishes a legitimately empty saved run from one currently unavailable', () => {
    const selected = sample();
    expect(archivedAttemptSteps(scope, selected.id, { ...selected, steps: [] })).toEqual({ state: 'empty' });
    expect(archivedAttemptSteps(scope, selected.id, undefined)).toEqual({ state: 'unavailable' });
    expect(archivedAttemptSteps(scope, selected.id, { ...selected, endedAt: undefined })).toEqual({ state: 'unavailable' });
    expect(archivedAttemptSteps(scope, selected.id, { ...selected, endedAt: 0 })).toEqual({ state: 'unavailable' });
    expect(archivedAttemptSteps(scope, selected.id, { ...selected, status: 'running' })).toEqual({ state: 'unavailable' });
    expect(archivedAttemptSteps(scope, selected.id, {
      ...selected, compiledContext: { ...selected.compiledContext, nodeId: 'another-node' },
    })).toEqual({ state: 'unavailable' });
    const preview = { ...selected, id: 'run_preview_archive-a' };
    expect(archivedAttemptSteps(scope, preview.id, preview)).toEqual({ state: 'unavailable' });
  });

  it('invalidates the open snapshot identity on scope, timing or visible step changes only', () => {
    const selected = sample();
    const identity = (run: Run, panelScope = scope) => {
      const value = archivedAttemptSteps(panelScope, selected.id, run);
      if (value.state !== 'ready') throw new Error('Expected a saved step list');
      return value.identity;
    };
    const before = identity(selected);
    expect(identity({ ...selected, output: 'UNRELATED' })).toBe(before);
    expect(identity(sample('archive-a', 'OTHER_REQUESTED_TOOL'))).toBe(before);
    expect(identity({ ...selected, steps: selected.steps.map((step) =>
      step.kind === 'text' ? { ...step, content: 'UNRELATED' } : step) })).toBe(before);
    expect(identity(selected, JSON.stringify(['task', 'graph', 11, 'node']))).not.toBe(before);
    expect(identity({ ...selected, endedAt: 151 })).not.toBe(before);
    expect(identity({ ...selected, steps: [...selected.steps].reverse() })).not.toBe(before);
    expect(identity({ ...selected, steps: selected.steps.map((step) =>
      step.kind === 'tool' ? { ...step, status: 'ok' } : step) })).not.toBe(before);
  });

  it('gives both languages a closed, read-only control in the saved-history section', () => {
    const older = sample();
    const newer = sample('archive-b', 'other_tool');
    for (const [isZh, label] of [[false, 'View saved steps for this run'], [true, '查看这次执行的已存步骤']] as const) {
      const html = render([newer, older], older.id, isZh);
      expect(html).toContain(label);
      expect(html).toContain('data-canvas-read-only-preview="true"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('hidden=""');
      expect(html).not.toMatch(/read_file|other_tool|NOT_AN_INDEX_FIELD/);
      expect(render([newer, older], undefined, isZh)).not.toContain(label);
    }
  });

  it('keeps an unavailable selection visibly inert instead of falling through to latest', () => {
    const newer = sample('archive-b', 'other_tool');
    const html = render([newer], 'archive-a', false);
    expect(html).toContain('Selected run unavailable');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('Saved steps for this run are unavailable.');
    expect(html).not.toContain('other_tool');
    const empty = render([{ ...sample(), steps: [] }, newer], 'archive-a', true);
    expect(empty).toContain('这次执行没有已保存的步骤。');
    expect(empty).not.toContain('other_tool');
  });
});
