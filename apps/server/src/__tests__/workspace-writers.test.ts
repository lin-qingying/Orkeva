import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphRepository, ProjectRepository, TaskRepository } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import type { Graph, GraphNode } from '@orkeva/shared';
import type { NodeRunner } from '../engine/node-runner.js';
import { ReviewedWave, reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';

let temp: string;
let root: string;

beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-workspace-writers-')));
  root = path.join(temp, 'project');
  fs.mkdirSync(root);
});
afterEach(() => { fs.rmSync(temp, { recursive: true, force: true }); });

function graph(taskId: string, repoPath = root, type: GraphNode['type'] = 'code',
  toolPermissions: GraphNode['config']['toolPermissions'] = 'workspace-write'): Graph {
  return GraphSchema.parse({
    id: 'g-' + taskId, taskId, title: taskId, rootGoal: 'test', repoPath, createdAt: 1, updatedAt: 1,
    nodes: [{
      id: 'n-' + taskId, type, title: taskId, prompt: 'test', position: { x: 0, y: 0 },
      config: { toolPermissions },
    }],
    edges: [],
  });
}

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { release, wait };
}

function schedulerHarness(onRun: (taskId: string) => Promise<void>) {
  const graphs = new Map<string, Graph>();
  const graphRepo: GraphRepository = {
    getByTaskId: (id) => graphs.get(id) ?? null, saveGraph: vi.fn(),
    listRuns: () => ({}), saveRun: vi.fn(), deleteByTaskId: vi.fn(),
  };
  const tasks: TaskRepository = {
    list: () => [], save: vi.fn(), delete: () => true, listMessages: () => [], appendMessage: vi.fn(),
    getById: (id) => TaskSummarySchema.parse({
      id, projectId: id, title: id, status: 'idle', createdAt: 1, updatedAt: 1,
    }),
  };
  const projects: ProjectRepository = {
    list: () => [], save: vi.fn(), delete: () => false, getByRepoPath: () => null,
    getById: (id) => ProjectSchema.parse({
      id, name: id, repoPath: graphs.get(id)!.repoPath, createdAt: 1, updatedAt: 1,
    }),
  };
  const executeNode: NodeRunner['executeNode'] = async ({ taskId, node }) => {
    await onRun(taskId);
    node.status = 'completed';
    return 'completed';
  };
  const settings = () => AppSettingsSchema.parse({ guardrails: { autoGitCheckpoint: true } });
  const scheduler = new WaveScheduler(
    { executeNode } as NodeRunner, graphRepo, tasks, { emit: vi.fn() }, settings, projects,
  );
  return {
    scheduler,
    projects,
    settings,
    run(g: Graph, grant?: ReviewedWave) {
      graphs.set(g.taskId, g);
      return scheduler.runWaveLoop(g.taskId, g, {}, undefined, undefined, grant);
    },
  };
}

function holdFirst(owner = 'held') {
  const held = deferred();
  const seen: string[] = [];
  const harness = schedulerHarness(async id => {
    seen.push(id);
    if (id === owner) await held.wait;
  });
  const first = graph(owner);
  const active = harness.run(first);
  return { ...harness, first, active, held, seen };
}

describe('workspace writers across tasks', () => {
  it('serializes external and ordinary writers in FIFO order on one physical worktree', async () => {
    const order: string[] = [];
    const { run } = schedulerHarness(async id => {
      order.push('start:' + id);
      await setImmediate();
      order.push('end:' + id);
    });
    const alias = path.join(temp, 'alias');
    fs.symlinkSync(root, alias, 'junction');
    const viaAlias = graph('alias', root, 'external', 'full');
    viaAlias.nodes[0]!.meta = { worktreePath: alias };
    await Promise.all([run(graph('code')), run(viaAlias), run(graph('external', root, 'external'))]);
    expect(order).toEqual([
      'start:code', 'end:code', 'start:alias', 'end:alias', 'start:external', 'end:external',
    ]);
  });

  it('permits independent checkouts and read-only work while a writer is active', async () => {
    const checkout = path.join(temp, 'separate');
    fs.mkdirSync(checkout);
    // The temp directory itself may live inside a checkout.
    for (const cwd of [root, checkout]) execFileSync('git', ['init', '-q'], { cwd });
    const { run, held, seen, active } = holdFirst();
    const parallel = [run(graph('other', checkout)), run(graph('read', root, 'review', 'read-only'))];
    await setImmediate();
    const beforeRelease = seen.slice();
    held.release();
    await Promise.all([active, ...parallel]);
    expect(beforeRelease.sort()).toEqual(['held', 'other', 'read']);
  });

  it('releases a failed writer, then grants the next writer after the failure', async () => {
    const order: string[] = [];
    const { run } = schedulerHarness(async id => {
      order.push(id);
      if (id === 'first') {
        await setImmediate();
        order.push('throw');
        throw new Error('first writer failed');
      }
    });
    const first = graph('first');
    const second = graph('second');
    await Promise.all([run(first), run(second)]);
    expect(order).toEqual(['first', 'throw', 'second']);
    expect(first.status).toBe('failed');
    expect(second.status).toBe('completed');
  });

  it('removes a stopped waiter immediately without unlocking the current writer', async () => {
    const { scheduler, run, held, seen, active } = holdFirst();
    const second = graph('stopped');
    let stopped = false;
    const pending = run(second).then(() => { stopped = true; });
    const third = run(graph('third'));
    scheduler.stop(second.taskId, second);
    await setImmediate();
    const beforeRelease = { seen: seen.slice(), stopped };
    held.release();
    await Promise.all([active, pending, third]);
    expect(beforeRelease).toEqual({ seen: ['held'], stopped: true });
    expect(seen).toEqual(['held', 'third']);
    expect(second.nodes[0]!.status).toBe('stale');
    expect(second.status).toBe('idle');
  });

  it('does not run a suspended waiter or block another task; it resumes exactly once', async () => {
    const { scheduler, run, held, seen, active } = holdFirst();
    const second = graph('paused');
    const pending = run(second);
    scheduler.pause(second.taskId, second);
    const third = run(graph('third'));
    held.release();
    await setImmediate();
    const beforeResume = seen.slice();
    scheduler.resume(second.taskId, second, {});
    await Promise.all([active, pending, third]);
    expect(beforeResume).toEqual(['held', 'third']);
    expect(seen).toEqual(['held', 'third', 'paused']);
  });

  it('refuses a queued write if the physical directory changed before dispatch', async () => {
    const { run, held, seen, active } = holdFirst();
    const second = graph('changed');
    const pending = run(second);
    await setImmediate();
    fs.renameSync(root, path.join(temp, 'original'));
    fs.mkdirSync(root);
    held.release();
    await Promise.all([active, pending]);
    expect(seen).toEqual(['held']);
    expect(second.nodes[0]!.status).toBe('failed');
  });

  it('keeps a stopped owner locked until its in-flight checkpoint actually settles', async () => {
    const { scheduler, run, held, seen, active, first } = holdFirst('owner');
    const pending = run(graph('next'));
    scheduler.stop(first.taskId, first);
    await setImmediate();
    const beforeRelease = seen.slice();
    held.release();
    await Promise.all([active, pending]);
    expect(beforeRelease).toEqual(['owner']);
    expect(seen).toEqual(['owner', 'next']);
  });

  it('drops a superseded waiting generation, but allows the replacement to run', async () => {
    const { scheduler, run, held, seen, active } = holdFirst();
    const stale = run(graph('same'));
    scheduler.startNewGeneration('same');
    const replacement = run(graph('same'));
    held.release();
    await Promise.all([active, stale, replacement]);
    expect(seen).toEqual(['held', 'same']);
  });

  it('skips a node removed from its graph while waiting for another writer', async () => {
    const { run, held, seen, active } = holdFirst();
    const next = graph('removed');
    const pending = run(next);
    next.nodes.splice(0, 1);
    held.release();
    await Promise.all([active, pending]);
    expect(seen).toEqual(['held']);
  });

  it('shares the lock with project subdirectories of a single Git worktree', async () => {
    const nested = path.join(root, 'src');
    fs.mkdirSync(nested);
    execFileSync('git', ['init', '-q'], { cwd: root });
    const seen: string[] = [];
    const { run } = schedulerHarness(async id => {
      seen.push(id);
      await setImmediate();
      seen.push('finished:' + id);
    });
    await Promise.all([run(graph('parent')), run(graph('nested', nested))]);
    expect(seen).toEqual(['parent', 'finished:parent', 'nested', 'finished:nested']);
  });

  it('waits for a code node with read-only tools because it still creates a Git checkpoint', async () => {
    const { run, held, seen, active } = holdFirst();
    const pending = run(graph('code', root, 'code', 'read-only'));
    await setImmediate();
    const beforeRelease = seen.slice();
    held.release();
    await Promise.all([active, pending]);
    expect(beforeRelease).toEqual(['held']);
    expect(seen).toEqual(['held', 'code']);
  });

  it('checks project registration again when the queued node can actually run', async () => {
    const { run, held, seen, active, projects } = holdFirst();
    const second = graph('unregistered');
    const pending = run(second);
    vi.spyOn(projects, 'getById').mockReturnValueOnce(null);
    held.release();
    await Promise.all([active, pending]);
    expect(seen).toEqual(['held']);
    expect(second.nodes[0]!.status).toBe('failed');
  });

  it('consumes a reviewed node only after an actual writer slot is available', async () => {
    const { scheduler, run, held, seen, active, settings } = holdFirst();
    const second = graph('reviewed');
    const node = second.nodes[0]!;
    node.meta = { planReviewRequired: true };
    const grant = ReviewedWave.request(second, settings(), reviewedRevision(second))!;
    const pending = run(second, grant);
    scheduler.pause(second.taskId, second);
    held.release();
    await setImmediate();
    const reserved = grant.available(node.id);
    scheduler.resume(second.taskId, second, {}, undefined, undefined, grant);
    await Promise.all([active, pending]);
    expect(reserved).toBe(true);
    expect(grant.available(node.id)).toBe(false);
    expect(seen).toEqual(['held', 'reviewed']);
    expect(second.status).toBe('completed');
  });

  it('retires a queued approval immediately when its reviewed input changes', async () => {
    const { scheduler, run, held, seen, active, settings } = holdFirst();
    const second = graph('changed-plan');
    const node = second.nodes[0]!;
    node.meta = { planReviewRequired: true };
    const grant = ReviewedWave.request(second, settings(), reviewedRevision(second))!;
    let exited = false;
    const pending = run(second, grant).then(() => { exited = true; });
    node.prompt = 'revised';
    scheduler.wakeInvalidReview(second.taskId);
    await setImmediate();
    const beforeRelease = exited;
    held.release();
    await Promise.all([active, pending]);
    expect(beforeRelease).toBe(true);
    expect(seen).toEqual(['held']);
    expect(second.status).toBe('paused');
    expect(node.status).toBe('stale');
  });

  it('checks a queued plan again even when no early invalidation was emitted', async () => {
    const { run, held, seen, active, settings } = holdFirst();
    const second = graph('old-plan');
    const node = second.nodes[0]!;
    node.meta = { planReviewRequired: true };
    const grant = ReviewedWave.request(second, settings(), reviewedRevision(second))!;
    const pending = run(second, grant);
    node.prompt = 'edited';
    held.release();
    await Promise.all([active, pending]);
    expect(seen).toEqual(['held']);
    expect(second.status).toBe('paused');
    expect(node.status).toBe('stale');
  });
});
