import { describe, expect, it } from 'vitest';
import { GraphSchema } from '@orkeva/shared';
import { configuredComposerModels, isTaskPlayback, resolveComposerModel, resolveTaskProject } from './composer-model';

const first = { value: 'local/first' };
const chosen = { value: 'local/chosen' };
const preferred = { value: 'local/preferred' };
const otherProvider = { value: 'alternate/preferred' };
const catalog = [
  { id: 'local', models: [{ id: 'first' }, { id: 'chosen' }, { id: 'preferred' }, { id: 'maker/full' }] },
  { id: 'alternate', models: [{ id: 'preferred' }] },
];

describe('composer model availability', () => {
  it('offers only providers with a configured endpoint, without bypassing a saved choice', () => {
    const empty = { chat: '  ', anthropic: '', gemini: '', responses: '' };
    const a = { ...first, providerId: 'local' };
    const b = { ...otherProvider, providerId: 'alternate' };
    const available = configuredComposerModels([a, b], [
      { id: a.providerId, endpoints: empty },
      { id: b.providerId, endpoints: { ...empty, gemini: 'https://example.invalid/v1' } },
    ]);
    expect(available).toEqual([b]);
    expect(resolveComposerModel(available, { defaults: [] }, catalog)).toBe(b);
    expect(resolveComposerModel(available, { defaults: [a.value] }, catalog)).toBeUndefined();
    expect(resolveComposerModel(available, { selected: a.value, defaults: [b.value] }, catalog)).toBeUndefined();
    expect(resolveComposerModel(available, { task: 'preferred', defaults: [] }, catalog)).toBeUndefined();
    expect(configuredComposerModels([a], [{ id: a.providerId, endpoints: empty }])).toEqual([]);
  });

  it('does not use a saved role model when the last provider is disabled', () => {
    const preferences = { defaults: [preferred.value] };
    expect(resolveComposerModel([first, preferred], preferences, catalog)).toBe(preferred);
    expect(resolveComposerModel([], preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel([first, preferred], preferences, catalog)).toBe(preferred);
  });

  it('preserves an explicit choice across catalog refreshes instead of silently replacing it', () => {
    const options = [first, chosen, preferred];
    const preferences = { selected: chosen.value, task: first.value, defaults: [preferred.value] };
    expect(resolveComposerModel(options, preferences, catalog)).toBe(chosen);
    expect(resolveComposerModel([first, preferred], preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel(options, preferences, catalog)).toBe(chosen);
  });

  it('does not skip a missing project or role preference in favor of another provider', () => {
    const options = [first, otherProvider];
    for (const defaults of [
      [preferred.value, first.value],
      [undefined, ' ', preferred.value, first.value],
      ['unknown/provider-model'],
    ]) {
      expect(resolveComposerModel(options, { defaults }, catalog)).toBeUndefined();
      expect(resolveComposerModel(options, { selected: first.value, defaults }, catalog)).toBe(first);
    }
    expect(resolveComposerModel(options, { defaults: ['', otherProvider.value] }, catalog)).toBe(otherProvider);
    expect(resolveComposerModel(options, { defaults: [undefined, ' '] }, catalog)).toBe(first);
  });

  it('only resolves legacy bare IDs that are unique in the full catalog, not just enabled choices', () => {
    const options = [first, otherProvider, preferred, chosen];
    const preferences = { task: 'preferred', defaults: [first.value] };
    expect(resolveComposerModel(options, preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel([first, otherProvider], preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel([first, otherProvider], { defaults: ['preferred'] }, catalog)).toBeUndefined();
    expect(resolveComposerModel(options, { ...preferences, task: 'chosen' }, catalog)).toBe(chosen);
    expect(resolveComposerModel([first], { ...preferences, task: 'chosen' }, catalog)).toBeUndefined();
    expect(resolveComposerModel(options, { ...preferences, selected: preferred.value }, catalog)).toBe(preferred);
  });

  it('treats a slash as a provider boundary and preserves qualified vendor model IDs', () => {
    const vendorModel = { value: 'local/maker/full' };
    const preferences = { task: 'maker/full', defaults: [first.value] };
    expect(resolveComposerModel([vendorModel], preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel([vendorModel], { ...preferences, task: vendorModel.value }, catalog)).toBe(vendorModel);
  });

  it('does not silently switch an existing task to another provider during outages', () => {
    const preferences = { task: preferred.value, defaults: [otherProvider.value] };
    const alias = { value: 'alternate/local/preferred' };
    expect(resolveComposerModel([otherProvider, alias], preferences, catalog)).toBeUndefined();
    expect(resolveComposerModel([otherProvider, preferred], preferences, catalog)).toBe(preferred);
    expect(resolveComposerModel([otherProvider], { ...preferences, selected: otherProvider.value }, catalog)).toBe(otherProvider);
  });

  it('waits for role settings when no project or task choice is known', () => {
    expect(resolveComposerModel([first], { defaults: [], defaultsReady: false }, catalog)).toBeUndefined();
    expect(resolveComposerModel([first], { defaults: [], defaultsReady: true }, catalog)).toBe(first);
    expect(resolveComposerModel([first, preferred], {
      defaults: [preferred.value], defaultsReady: false,
    }, catalog)).toBe(preferred);
  });

  it('uses the bound task project before the startup catalog and ignores other projects', () => {
    const detail = { id: 'project', defaultModel: preferred.value, updatedAt: 2 };
    const other = { id: 'other', defaultModel: first.value, updatedAt: 3 };
    expect(resolveTaskProject('project', detail, undefined)).toBe(detail);
    expect(resolveTaskProject('project', detail, other)).toBe(detail);
    expect(resolveTaskProject('project', other, undefined)).toBeUndefined();
    expect(resolveTaskProject(null, other, detail)).toBeUndefined();
    const latest = { ...detail, defaultModel: first.value, updatedAt: 4 };
    expect(resolveTaskProject('project', detail, latest)).toBe(latest);
  });

  it('keeps exact local graph controls available without a model, not ordinary prompts', () => {
    const graph = GraphSchema.parse({
      id: 'graph', taskId: 'current', title: 'Task', repoPath: '.', rootGoal: 'Test',
      nodes: [{ id: 'n', type: 'explore', title: 'Explore', prompt: 'test', position: { x: 0, y: 0 } }],
      edges: [], createdAt: 1, updatedAt: 1,
    });
    for (const input of ['/stop', '/resume', '/pause', '暂停', '  继续  ', 'STOP']) {
      expect(isTaskPlayback(input, 'current', graph)).toBe(true);
    }
    expect(isTaskPlayback('/stop now', 'current', graph)).toBe(false);
    expect(isTaskPlayback('/stop', 'other', graph)).toBe(false);
    expect(isTaskPlayback('/stop', undefined, graph)).toBe(false);
    expect(isTaskPlayback('/stop', 'current', null)).toBe(false);
    expect(isTaskPlayback('/stop', 'current', { ...graph, nodes: [] })).toBe(false);
  });
});
