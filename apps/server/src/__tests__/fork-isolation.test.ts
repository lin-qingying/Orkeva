import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphRepository, ProjectRepository, TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import type { Graph, GraphNode } from '@orkeva/shared';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { NodeRunner } from '../engine/node-runner.js';
import { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { GraphService } from '../services/graph-service.js';

const execute = promisify(execFile);
const taskId = 'task';
const settings = () => AppSettingsSchema.parse({});
let tmp: string;
let main: string;
let manager: WorktreeManager;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-fork-service-'));
  main = path.join(tmp, 'project');
  manager = new WorktreeManager(path.join(tmp, 'data'));
  await fs.mkdir(main);
  await execute('git', ['init', '-q'], { cwd: main });
  await execute('git', [
    '-c', 'user.name=Orkeva Test', '-c', 'user.email=orkeva@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'initial',
  ], { cwd: main });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

function fixture() {
  const project = ProjectSchema.parse({
    id: 'p', name: 'project', repoPath: main, createdAt: 1, updatedAt: 1,
  });
  const task = TaskSummarySchema.parse({
    id: taskId, projectId: 'p', title: 'test', status: 'idle', createdAt: 1, updatedAt: 1,
  });
  let stored: Graph | null = null;
  const graphs: GraphRepository = {
    getByTaskId: () => stored, saveGraph: (graph) => { stored = graph; },
    listRuns: () => ({}), saveRun: vi.fn(), deleteByTaskId: vi.fn(),
  };
  const tasks: TaskRepository = {
    list: () => [task], getById: () => task, save: vi.fn(), delete: () => true,
    listMessages: () => [], appendMessage: vi.fn(),
  };
  const projects: ProjectRepository = {
    list: () => [project], getById: () => project, getByRepoPath: () => project,
    save: vi.fn(), delete: () => false,
  };
  const bus = { emit: vi.fn() };
  const runWaveLoop = vi.fn();
  const service = new GraphService(
    graphs, tasks, bus, { runWaveLoop } as unknown as WaveScheduler,
    settings, manager, undefined, projects,
  );
  const { graph } = service.ensureGraph(taskId, 'Build');
  const fork = async () => {
    const node = await service.forkNode(taskId, 'n_goal');
    if (!node?.meta?.worktreePath) throw new Error('expected isolated fork');
    return { node, root: node.meta.worktreePath };
  };
  const append = (parent: GraphNode) => service.appendNode(taskId, parent.id, {
    type: 'code', title: 'next', payloadMode: 'summary', autoRun: false,
  });
  return { graph, service, fork, append, runWaveLoop, projects, tasks, graphs, bus };
}

function makeScheduler(
  run: NodeRunner['executeNode'], graphs: GraphRepository, tasks: TaskRepository,
  bus: { emit: () => void }, projects: ProjectRepository,
) {
  const Scheduler: new (
    runner: NodeRunner, graphs: GraphRepository, tasks: TaskRepository, bus: { emit: () => void },
    getSettings: typeof settings, projects: ProjectRepository,
  ) => WaveScheduler = WaveScheduler;
  return new Scheduler({ executeNode: run } as NodeRunner, graphs, tasks, bus, settings, projects);
}

describe('fork workspace lifecycle', () => {
  it('does not publish or schedule a fork when checkout creation fails', async () => {
    const { service, graph, runWaveLoop } = fixture();
    vi.spyOn(manager, 'createWorktree').mockResolvedValue(null);
    await expect(service.forkNode(taskId, 'n_goal')).rejects.toThrow();
    expect(graph.nodes).toHaveLength(1);
    expect(graph.edges).toHaveLength(0);
    expect(runWaveLoop).not.toHaveBeenCalled();
  });

  it('preserves disabled input edges and isolates even a read-only fork with a later writer', async () => {
    const { service, graph, append } = fixture();
    const parent = service.createStandaloneNode(taskId, { type: 'review', title: 'review' })!;
    const edge = service.createEdge(taskId, 'n_goal', parent.id, 'summary', 'context', 'input');
    if (!('edge' in edge)) throw new Error(edge.error);
    service.updateEdge(taskId, edge.edge.id, { enabled: false });
    const node = (await service.forkNode(taskId, parent.id))!;
    expect(node.meta?.worktreePath).toBeTruthy();
    expect(graph.edges.find((e) => e.source === 'n_goal' && e.target === node.id))
      .toMatchObject({ enabled: false, label: 'input' });
    const child = (await append(node))!;
    expect(child.meta?.worktreePath).toBe(node.meta?.worktreePath);
    expect((await append(child))!.meta?.worktreePath).toBe(node.meta?.worktreePath);
  });

  it('binds an out-of-order batch to the fork, never to the main workspace', async () => {
    const { service, fork } = fixture();
    const { node, root } = await fork();
    const batch = service.batchCreateNodes(taskId, {
      nodes: [{ tempId: 'last', type: 'code', title: 'last' }, { tempId: 'first', type: 'plan', title: 'first' }],
      edges: [{ source: 'first', target: 'last' }, { source: node.id, target: 'first' }],
    });
    expect(batch.createdNodes.map((n) => n.meta?.worktreePath)).toEqual([root, root]);
  });

  it('rejects ambiguous convergence without leaving a runnable batch behind', async () => {
    const { graph, service, fork } = fixture();
    const a = await fork();
    const b = await fork();
    const before = structuredClone(graph);
    expect(() => service.batchCreateNodes(taskId, {
      nodes: [{ tempId: 'both', type: 'merge', title: 'ambiguous' }],
      edges: [a, b].map(({ node }) => ({ source: node.id, target: 'both' })),
    })).toThrow();
    expect(graph).toEqual(before);
  });

  it('refuses a nested fork instead of branching from main', async () => {
    const { service, fork, runWaveLoop } = fixture();
    const { node } = await fork();
    await expect(service.forkNode(taskId, node.id)).rejects.toThrow();
    expect(runWaveLoop).toHaveBeenCalledOnce();
  });

  it('retains a shared worktree when its original node is removed', async () => {
    const { service, fork, append } = fixture();
    const { node, root } = await fork();
    const child = (await append(node))!;
    expect(await service.deleteNode(taskId, node.id)).toEqual({ ok: true });
    expect((await fs.stat(root)).isDirectory()).toBe(true);
    expect((await append(child))?.meta?.worktreePath).toBe(root);
  });

  it('refuses adoption while a sibling is running; marks the shared fork only after success', async () => {
    const { service, fork, append } = fixture();
    const { node, root } = await fork();
    const child = (await append(node))!;
    node.status = 'completed';
    child.status = 'running';
    await fs.writeFile(path.join(root, 'result.txt'), 'branch');
    await expect(service.applyWorktree(taskId, node.id)).rejects.toThrow();
    await expect(fs.stat(path.join(main, 'result.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(node.meta?.worktreeApplied).toBeFalsy();
    child.status = 'completed';
    await service.applyWorktree(taskId, child.id);
    expect(await fs.readFile(path.join(main, 'result.txt'), 'utf8')).toBe('branch');
    expect(node.meta?.worktreeApplied).toBe(true);
    expect(child.meta?.worktreeApplied).toBe(true);
  });

  it('preserves the fork for children proposed by a running node', async () => {
    const { graph, fork, graphs, tasks, bus, projects } = fixture();
    const { node, root } = await fork();
    const run: NodeRunner['executeNode'] = async ({ node: current, hooks }) => {
      if (current.id === node.id) {
        hooks.onProposeSubnodes(current.id, [
          { title: 'generated', type: 'code', prompt: 'work', payloadMode: 'summary' },
        ]);
      }
      current.status = 'completed';
      return 'completed';
    };
    const scheduler = makeScheduler(run, graphs, tasks, bus, projects);
    await scheduler.runWaveLoop(taskId, graph, {});
    const child = graph.nodes.find((n) => n.spawnedBy === node.id);
    expect(child?.meta).toMatchObject({ forkRootId: node.id, worktreePath: root });
  });

  it('serializes writers in a shared fork but keeps separate forks parallel', async () => {
    const { graph, fork, append, graphs, tasks, bus, projects } = fixture();
    const first = await fork();
    const second = await fork();
    first.node.status = second.node.status = 'completed';
    await append(first.node);
    const external = (await append(first.node))!;
    external.type = 'external';
    external.config.toolPermissions = 'workspace-write';
    await append(second.node);
    const active = new Set<string>();
    let peak = 0;
    let overlaps = 0;
    const executed: string[] = [];
    const run: NodeRunner['executeNode'] = async ({ node }) => {
      const root = node.meta!.worktreePath!;
      if (active.has(root)) overlaps += 1;
      active.add(root);
      executed.push(root);
      peak = Math.max(peak, active.size);
      await Promise.resolve();
      active.delete(root);
      node.status = 'completed';
      return 'completed';
    };
    await makeScheduler(run, graphs, tasks, bus, projects).runWaveLoop(taskId, graph, {});
    expect(executed).toHaveLength(3);
    expect(overlaps).toBe(0);
    expect(peak).toBe(2);
  });

  it('refuses incomplete legacy bindings before a runner starts a turn', async () => {
    const { graph, fork, bus, append } = fixture();
    const { node } = await fork();
    const child = (await append(node))!;
    child.meta = undefined;
    const legacy = graph.edges.find((e) => e.target === child.id)!;
    Reflect.deleteProperty(legacy, 'enabled');
    const runner = new NodeRunner({} as never, {} as never, bus, undefined, undefined, manager);
    const run = (target: GraphNode) => runner.executeNode({
      taskId, graph, node: target, settings: settings(), runs: {},
      hooks: {
        waitIfPaused: async () => true, waitForGuard: async () => false,
        onProposeSubnodes: vi.fn(), onPersist: vi.fn(), abortSignal: { aborted: false },
      },
    });
    await expect(run(child)).rejects.toThrow(/分叉/);
    node.meta = { branchLabel: 'Fork B' };
    await expect(run(node)).rejects.toThrow(/分叉/);
  });

  it('does not label an unsuccessful adoption as applied', async () => {
    const { service, fork } = fixture();
    const { node, root } = await fork();
    node.status = 'completed';
    await fs.writeFile(path.join(root, 'same.txt'), 'fork');
    await fs.writeFile(path.join(main, 'same.txt'), 'mine');
    await expect(service.applyWorktree(taskId, node.id)).rejects.toThrow(/冲突/);
    expect(node.meta?.worktreeApplied).toBeFalsy();
    expect(await fs.readFile(path.join(main, 'same.txt'), 'utf8')).toBe('mine');
  });

  it('routes a live terminal to the fork and refuses to start it after the checkout disappears', async () => {
    const { service, fork } = fixture();
    const { node, root } = await fork();
    const child = (await service.appendNode(taskId, node.id, {
      type: 'tool', title: 'terminal', toolConfig: { toolKind: 'terminal' }, payloadMode: 'summary',
    }))!;
    const start = vi.fn(() => ({}));
    const routes = createTaskRoutes({} as never, {} as never, service, {
      terminalManager: { start },
    } as unknown as Parameters<typeof createTaskRoutes>[3]);
    const post = () => routes.request('/task/nodes/' + child.id + '/tool/run', { method: 'POST' });
    expect((await post()).status).toBe(200);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ repoPath: await fs.realpath(root) }));
    await fs.rename(root, root + '-moved');
    expect((await post()).status).toBe(409);
    expect(start).toHaveBeenCalledOnce();
  });
});
