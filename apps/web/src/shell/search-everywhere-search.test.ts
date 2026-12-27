import { ProjectSchema, TaskSummarySchema, type GraphNode } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { translate, type TranslationKey } from '../subsystems/i18n';
import { presentCommandMacro } from '../subsystems/keybindings/macro-presentation';
import { filterSearchItems, hasCompleteSearchCollections, nodeSearchText, taskSearchText } from './search-everywhere-search';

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

describe('task lookup with visible project ownership', () => {
  const project = (id: string, name: string, repoPath: string) => ({ id, name, repoPath, createdAt: 1, updatedAt: 1 });
  const projects = [
    project('alpha','Alpha','/synthetic/alpha'),
    project('beta','Beta','/synthetic/beta'),
    project('east','Atlas','/synthetic/east/app'),
    project('west','Atlas','/synthetic/west/app'),
  ].map(value => ProjectSchema.parse(value));
  const task = (id: string,title: string,projectId: string | null) => TaskSummarySchema.parse({
    id,title,projectId,status:'idle',createdAt:1,updatedAt:1,
  });
  const tasks = [
    task('a','Release checklist','alpha'),task('b','Release checklist','beta'),
    task('e','Weekly note','east'),task('w','Weekly note','west'),
    task('loose','Context task',null),task('missing','Context task','not-loaded'),
    task('unique','Unique title','alpha'),
  ];
  it.each(['en-US','zh-CN'] as const)('shows and matches project-qualified same-title options in %s', locale => {
    const t = (key: TranslationKey, vars?: Record<string,string|number>) => translate(locale,key,vars);
    const items = taskSearchText(tasks,projects,'ready',t).map((text,i)=>({...text,id:tasks[i]!.id}));
    expect(items[0]!.label).toBe(locale==='zh-CN'?'Release checklist · 项目：Alpha':'Release checklist · Project: Alpha');
    expect(items[1]!.label).toBe(locale==='zh-CN'?'Release checklist · 项目：Beta':'Release checklist · Project: Beta');
    expect(items[2]!.taskProjectLabel).toContain('Atlas · east/app');
    expect(items[3]!.taskProjectLabel).toContain('Atlas · west/app');
    expect(filterSearchItems(items,'beta release checklist').map(x=>x.id)).toEqual(['b']);
    expect(filterSearchItems(items,'Release beta checklist').map(x=>x.id)).toEqual(['b']);
    expect(filterSearchItems(items,'Atlas west/app Weekly note').map(x=>x.id)).toEqual(['w']);
    expect(filterSearchItems(items,'Release checklist').map(x=>x.id)).toEqual(['a','b']);
    expect(filterSearchItems(items,'0 · idle')).toHaveLength(7);
    expect(filterSearchItems(items,'not-loaded')).toEqual([]); // not an exposed identifier
    expect(items[6]!.label).toBe('Unique title'); // existing unique AX name and actual project description
    expect(items[6]!.projectInName).toBe(false);
    expect(items[6]!.taskProjectLabel).toContain('Alpha');
  });
  it('never conflates missing assigned projects with null ownership or changes labels merely by filtering', () => {
    const t = (key: TranslationKey, vars?: Record<string,string|number>) => translate('en-US',key,vars);
    const cold = taskSearchText(tasks,[],'loading',t);
    expect(cold[0]!.taskProjectLabel).toBe('Project not yet confirmed');
    expect(cold[1]!.taskProjectLabel).toBe('Project not yet confirmed');
    expect(cold[0]!.label).not.toBe(cold[1]!.label);
    expect(cold[4]!.taskProjectLabel).toBe('Unassigned');
    expect(cold[5]!.taskProjectLabel).toBe('Project not yet confirmed');
    const ready = taskSearchText(tasks,projects,'ready',t);
    expect(ready[5]!.taskProjectLabel).toBe('Project unavailable');
    expect(ready[4]!.taskProjectLabel).toBe('Unassigned');
    expect(filterSearchItems(ready,'Beta Release checklist')[0]!.label).toBe(ready[1]!.label);
  });
  it('distinguishes multiple same-title tasks in one identical visible project context', () => {
    const t = (key: TranslationKey, vars?: Record<string,string|number>) => translate('en-US',key,vars);
    const items = taskSearchText([task('one','Same','alpha'),task('two','Same','alpha')],projects,'ready',t);
    expect(items.map(item=>item.taskTitle)).toEqual(['Same (task 1)','Same (task 2)']);
    expect(new Set(items.map(item=>item.label)).size).toBe(2);
    expect(items.every(item=>item.taskProjectLabel==='Project: Alpha')).toBe(true);
  });
});

describe('project context fallback does not invent distinct paths', () => {
  it('uses the existing visible ordinal when duplicate project names/paths coincide', () => {
    const projects = ['one','two'].map(id=>ProjectSchema.parse({id,name:'Same',repoPath:'/synthetic/app',createdAt:1,updatedAt:1}));
    const tasks = projects.map(p=>TaskSummarySchema.parse({id:'task-'+p.id,title:'Repeated',projectId:p.id,status:'idle',createdAt:1,updatedAt:1}));
    const t = (key: TranslationKey, vars?: Record<string,string|number>) => translate('en-US',key,vars);
    const texts = taskSearchText(tasks,projects,'ready',t);
    expect(new Set(texts.map(item=>item.taskProjectLabel)).size).toBe(2);
    expect(texts.every(item=>item.taskProjectLabel.includes('synthetic/app'))).toBe(true);
  });
});
