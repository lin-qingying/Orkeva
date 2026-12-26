import type { GraphNode } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { translate } from '../subsystems/i18n';
import { presentCommandMacro } from '../subsystems/keybindings/macro-presentation';
import { filterSearchItems, hasCompleteSearchCollections, nodeSearchText } from './search-everywhere-search';

const bad = { type: 'code', status: 'failed', meta: { branchLabel: 'repair-west' } } as const;
const good = { type: 'code', status: 'completed', meta: { branchLabel: 'release-east' } } as const;
const node = (id: string, data: Parameters<typeof nodeSearchText>[0], locale: 'zh-CN' | 'en-US' = 'zh-CN') => ({
  id, label: 'Twin node', group: '当前图节点', ...nodeSearchText(data, locale),
});

describe('graph nodes in search everywhere', () => {
  it('labels existing same-name branches and status in the current locale', () => {
    expect(node('failed', bad).sublabel).toBe('代码实现 · 失败 · repair-west');
    expect(node('success', good, 'en-US').sublabel).toBe('Code · Completed · release-east');
  });

  it.each(['失败', 'failed', ' CODE · failed ', '代码实现 失败', 'code failed', '代码实现失败', 'code 失败'])(
    'finds the failed node by %s without changing result order',
    (query) => {
      const items = [node('failed', bad), node('success', good)];
      expect(filterSearchItems(items, query).map(({ id }) => id)).toEqual(['failed']);
      expect(filterSearchItems(items, 'Twin node').map(({ id }) => id)).toEqual(['failed', 'success']);
    },
  );

  it('does not index branch metadata, prompts, output, or tool state', () => {
    const withPrivateData = { ...bad, prompt: 'private prompt', artifact: { summary: 'saved private output' } };
    const item = node('failed', withPrivateData);
    for (const query of ['repair-west', 'private prompt', 'saved private output']) {
      expect(filterSearchItems([item], query)).toEqual([]);
    }
    expect(item.sublabel).toContain('repair-west');
  });

  it('preserves ordering, legacy task matching, and the existing result limits', () => {
    const task = { id: 'task', label: 'Fixture task', group: 'Tasks', sublabel: '5 · failed' };
    const command = { id: 'command', label: 'Stop workflow', group: 'Commands', sublabel: undefined };
    const items = [command, task, ...Array.from({ length: 18 }, (_, i) => node('node-' + i, bad))];
    expect(filterSearchItems(items, '   ')).toEqual(items.slice(0, 14));
    expect(filterSearchItems(items, 'failed')).toEqual(items.slice(1, 17));
    expect(filterSearchItems(items, 'fixture failed')).toEqual([]);
    expect(filterSearchItems(items, 'stop workflow')).toEqual([command]);
  });
});

describe('first-class cards in node lookup', () => {
  const artifactEntity: NonNullable<GraphNode['artifactEntity']> = {
    kind: 'document', activeVersion: 1, revisions: [], content: 'do not index body',
  };
  const nodeWithArtifact = { type: 'write', nodeKind: 'artifact', status: 'completed', artifactEntity } as const;

  it('uses the rendered role for a completed write while keeping the original workflow alias', () => {
    const zh = node('morphed', nodeWithArtifact);
    const en = node('morphed', nodeWithArtifact, 'en-US');
    expect(zh.sublabel).toBe('内容实体卡 · 已完成');
    expect(en.sublabel).toBe('Asset Card · Completed');
    for (const query of ['WRITE · completed', '内容实体卡 已完成', '产物', 'asset card completed', 'artifact']) {
      expect(filterSearchItems([zh], query)).toEqual([zh]);
    }
    expect(filterSearchItems([zh], 'do not index body')).toEqual([]);
  });

  it('matches canvas priority with group, tool, decision, and artifact signals present together', () => {
    const decisionState: NonNullable<GraphNode['decisionState']> = {
      question: 'private decision question', options: [], allowCustom: true,
    };
    const tool = {
      type: 'write', status: 'failed', artifactEntity, decisionState,
      toolConfig: { toolKind: 'terminal', command: 'private tool configuration' },
    } as const;
    const display = (value: Parameters<typeof nodeSearchText>[0]) => nodeSearchText(value, 'en-US').sublabel;
    const decision = { ...tool, toolConfig: undefined };
    expect(display({ ...tool, nodeKind: 'group' })).toBe('Group · Failed');
    expect(display(tool)).toBe('Live Tool · Failed');
    expect(display(decision)).toBe('Decision · Failed');
    expect(display({ ...decision, decisionState: undefined })).toBe('Asset Card · Failed');
    for (const [value, query] of [[tool, 'private tool configuration'], [decision, 'private decision question']] as const) {
      const item = { label: 'Same title', group: 'Nodes', ...nodeSearchText(value, 'en-US') };
      expect(filterSearchItems([item], query)).toEqual([]);
    }
  });

  it('falls back to the raw text for an unknown future role without inherited property names', () => {
    for (const type of ['future-role', 'constructor']) {
      const item = { label: 'Future', group: 'Nodes', ...nodeSearchText({ type, status: 'pending' }, 'en-US') };
      expect(item.sublabel).toBe(`${type} · Pending`);
      expect(filterSearchItems([item], `${type} · pending`)).toEqual([item]);
    }
  });
});


describe('saved macro discovery', () => {
  it.each(['en-US', 'zh-CN'] as const)('keeps same-name macros distinguishable and finds an exact 18th identity in %s', locale => {
    const ids = [...Array.from({ length: 17 }, (_, i) => 'qa.shared.' + i), 'qa.shared'];
    const entries = ids.map(id => {
      const display = presentCommandMacro({ id, name: 'Same macro', steps: [{ id: 'toggleSidebar' }] },
        (key, vars) => translate(locale, key, vars));
      return { id, group: 'Commands', label: display.label, sublabel: display.identity, stableId: display.id };
    });
    expect(new Set(entries.map(item => item.label)).size).toBe(18);
    expect(filterSearchItems(entries, 'Same macro')).toEqual(entries.slice(0, 16));
    expect(filterSearchItems(entries, ids[17]!)[0]?.id).toBe(ids[17]); // otherwise the prefix cap hides it
    expect(filterSearchItems(entries, 'Same macro qa.shared.16').map(item => item.id)).toEqual(['qa.shared.16']);
  });
});


describe('search collection completeness', () => {
  it.each(['idle', 'loading', 'error', 'ready'] as const)(
    'uses the project collection receipt (%s) as well as the task collection receipt', projectStatus => {
      for (const taskStatus of ['idle', 'loading', 'retrying', 'error', 'ready', 'refreshing'] as const) {
        expect(hasCompleteSearchCollections(projectStatus, taskStatus)).toBe(projectStatus === 'ready' &&
          (taskStatus === 'ready' || taskStatus === 'refreshing'));
      }
    });
});
