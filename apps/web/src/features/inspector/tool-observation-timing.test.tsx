import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunSchema, type NodeInputManifest } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { RunInputManifest } from './RunInputManifest';
import { ToolObservationTiming } from './ToolObservationTiming';
import { recordedToolObservationTiming } from './tool-observation-timing';

type Handoff = NodeInputManifest['handoffs'][number];

const text = (turn: number, adapterReturned = true): Handoff => ({
  turn, adapterReturned, adapter: 'text', edgeFormat: 'xml',
  roleInstruction: true, projectInstructions: false, taskGoal: false,
});

const unknown = { state: 'unknown' };

function markup(recordedAfterTurn: number | undefined, handoffs: Handoff[], isZh: boolean) {
  return renderToStaticMarkup(createElement(ToolObservationTiming, { recordedAfterTurn, handoffs, isZh }));
}

describe('local timing of saved tool observations', () => {
  it('does not call the last tool result delivered when the producer could stop after turn 16', () => {
    // The runner appends a tool result after the reply, including after its 16th and last permitted turn.
    const handoffs = Array.from({ length: 16 }, (_, index) => text(index + 1));
    expect(recordedToolObservationTiming(16, handoffs)).toEqual({ state: 'anchored', afterTurn: 16 });
    const en = markup(16, handoffs, false);
    const zh = markup(16, handoffs, true);
    expect(en).toContain('Added to the local working messages after the turn 16 reply');
    expect(en).toContain('No later local adapter record is saved');
    expect(zh).toContain('第 16 轮本地返回后写入工作消息');
    expect(zh).toContain('无后续已保存的本地适配器记录');
  });

  it('selects the earliest saved later text turn by number, not list order or length', () => {
    const handoffs = [text(8), text(1), text(5)];
    expect(recordedToolObservationTiming(1, handoffs)).toEqual({
      state: 'anchored', afterTurn: 1, nextSaved: { turn: 5, adapterReturned: true },
    });
    for (const [isZh, later, caveat] of [
      [false, 'Saved local adapter record for turn 5 (local reply recorded)', 'does not verify that the request included this material or that the model received or used it'],
      [true, '有第 5 轮的本地适配器记录（有本地返回）', '无法证实后续请求携带此材料、模型收到或使用了它'],
    ] as const) {
      const html = markup(1, handoffs, isZh);
      expect(html).toContain(later);
      expect(html).toContain(caveat);
    }
  });

  it('does not promote a later local record with no saved reply into a send or adoption claim', () => {
    const handoffs = [text(2, false), text(1)];
    expect(recordedToolObservationTiming(1, handoffs)).toEqual({
      state: 'anchored', afterTurn: 1, nextSaved: { turn: 2, adapterReturned: false },
    });
    expect(markup(1, handoffs, false)).toContain('turn 2 (no reply recorded)');
    expect(markup(1, handoffs, true)).toContain('第 2 轮的本地适配器记录（未记录返回）');
  });

  it('keeps missing, ambiguous, inconsistent or invalid anchors unknown', () => {
    expect(recordedToolObservationTiming(undefined, [text(1), text(2)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, undefined)).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(5)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(1, false)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(1), text(1), text(2)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(1), text(2, false), text(3)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(1), { ...text(2), adapter: 'image', edgeFormat: '1200-character-prefix' }])).toEqual(unknown);
    expect(recordedToolObservationTiming(0.5, [text(1)])).toEqual(unknown);
    expect(recordedToolObservationTiming(1, [text(1), text(Number.MAX_SAFE_INTEGER + 1)])).toEqual(unknown);
    expect(markup(undefined, [text(2)], false)).toContain('turn and any later local calls could not be verified');
    expect(markup(1, [text(5)], true)).toContain('无法核实此结果的轮次或后续本地调用');
  });

  it('wires the read receipt to its own local attempt and leaves an older unrecorded run alone', () => {
    const observationManifest: NodeInputManifest = {
      version: 1, declared: { nodeInstruction: true, inheritGoal: false, edges: [] }, resolved: [],
      handoffs: [text(3), text(4)], sent: 'not-instrumented', observations: [{
        stepId: 'step-inert', stepIndex: 0, recordedAfterTurn: 3, result: 'ok', truncatedBeforeAppend: true,
        readFile: { outcome: 'returned-items', resourceVersion: 'not-recorded', items: [{ item: 1, outcome: 'text' }] },
      }],
      unlistedObservationCount: 0,
    };
    const saved = RunSchema.parse({
      id: 'fixture-run', nodeId: 'fixture-node', status: 'completed', startedAt: 1, endedAt: 3,
      compiledContext: { nodeId: 'fixture-node', compiledAt: 2, rootGoal: '', slices: [], totalTokens: 0, budgetTokens: 1 },
      steps: [{
        id: 'step-inert', callId: 'inert', kind: 'tool', tool: 'read_file', timestamp: 2, status: 'ok',
        argsSummary: 'ORDINARY_FIXTURE_HIDDEN_PATH', preview: 'ORDINARY_FIXTURE_HIDDEN_TEXT',
      }],
      inputManifest: observationManifest, output: '', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    });
    const legacy = { ...saved, id: 'legacy-without-manifest', inputManifest: undefined };
    const render = (selectedRunId: string) => renderToStaticMarkup(createElement(RunInputManifest, {
      attempts: [saved, legacy], selectedRunId, latestRunId: saved.id, isZh: false, onSelectRun() {},
    }));
    const html = render(saved.id);
    expect(html).toContain('after the turn 3 reply');
    expect(html).toContain('Saved local adapter record for turn 4');
    expect(html).toContain('Working message clipped');
    expect(html).toContain('individual retention in the working message is unverified');
    expect(html).not.toMatch(/ORDINARY_FIXTURE_HIDDEN|received by the model/);
    const old = render(legacy.id);
    expect(old).toContain('This older run saved a compiled packet');
    expect(old).not.toContain('Added to the local working messages');
  });
});
