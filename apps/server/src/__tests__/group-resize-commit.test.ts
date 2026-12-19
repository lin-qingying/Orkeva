import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { AppSettingsSchema, GraphSchema, TaskDetailResponseSchema, TaskSummarySchema, type GraphNode, type WsServerEvent } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

const dispose: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const step of dispose.splice(0).reverse()) step();
});

const a = 'resize-test';
function fixture(mode: 'autopilot' | 'plan_first' = 'autopilot', withGoal = true) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-resize-commit-')));
  dispose.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv('ORKEVA_DATA_DIR', dir);
  const { db, dbPath } = openSqliteDatabase();
  vi.unstubAllEnvs();
  const reader = new DatabaseSync(dbPath);
  dispose.push(() => { reader.close(); db.close(); });

  const graphs = new SqliteGraphRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const projects = new SqliteProjectRepository(db);
  tasks.save(TaskSummarySchema.parse({ id: a, title: 'Resize test', projectId: null, status: 'paused', createdAt: 1, updatedAt: 1 }));
  graphs.saveGraph(GraphSchema.parse({
    id: 'resize-graph', taskId: a, repoPath: dir, title: 'Canvas', rootGoal: 'Test goal', status: 'paused',
    createdAt: 1, updatedAt: 1, edges: [],
    nodes: [
      ...(withGoal ? [{ id: 'goal', type: 'goal', title: 'Goal', prompt: '', status: 'completed', position: { x: 22, y: 11 },
        meta: { branchLabel: 'Keep metadata' } }] : []),
      { id: 'group', type: 'group', nodeKind: 'group', title: 'Group', prompt: '', userPositioned: true, position: { x: 55, y: 22 },
        groupSize: { width: 460, height: 300 }, meta: { branchLabel: 'Group meta' } },
      { id: 'worker', type: 'plan', title: 'Worker', prompt: '', status: 'running', position: { x: 900, y: 0 } },
    ],
  }));
  const bus = { emit: vi.fn<(event: WsServerEvent) => void>() };
  const options = () => AppSettingsSchema.parse({ canvas: { executionMode: mode } });
  const scheduler = new WaveScheduler({} as ConstructorParameters<typeof WaveScheduler>[0], graphs, tasks, bus, options, projects);
  const service = new GraphService(graphs, tasks, bus, scheduler, options);
  const route = new Hono().route('/api/tasks', createTaskRoutes(
    new TaskService(tasks, graphs, {} as ProjectService, service, bus), {} as ChatOrchestratorService, service,
  ));
  route.onError((_err, context) => context.json({ error: 'Synthetic write failed' }, 500));
  const resize = (width: number, height: number, other: Record<string, unknown> = {}) => route.request('/api/tasks/' + a + '/nodes/group', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupSize: { width, height }, ...other }),
  });
  const detail = async () => TaskDetailResponseSchema.parse(await (await route.request('/api/tasks/' + a)).json());
  const stored = () => new SqliteGraphRepository(reader).getByTaskId(a)!;
  const failGraph = () => db.exec(`CREATE TEMP TRIGGER synthetic_resize_disk_failure BEFORE INSERT ON nodes WHEN NEW.id='group'
    BEGIN SELECT RAISE(ABORT, 'synthetic graph write failure'); END`);
  const recoverGraph = () => db.exec('DROP TRIGGER synthetic_resize_disk_failure');
  return { db, dbPath, bus, service, scheduler, resize, detail, stored, failGraph, recoverGraph };
}

const group = (nodes: GraphNode[]) => nodes.find(node => node.id === 'group')!;
const size = (width: number, height: number) => ({ width, height });

describe('ordinary group resize commits before becoming visible', () => {
  it('does not expose a rolled-back size in the live detail; preserves references and permits a legitimate retry', async () => {
    const f = fixture();
    expect((await f.resize(720, 420)).status).toBe(200);
    const cached = f.service.getGraph(a)!;
    const cachedNode = group(cached.nodes);
    const old = (await f.detail()).graph!;
    const eventsBefore = f.bus.emit.mock.calls.length;
    f.failGraph();
    expect((await f.resize(1050, 550)).status).toBe(500);
    expect(group(f.stored().nodes).groupSize).toEqual(size(720, 420));
    expect(f.bus.emit).toHaveBeenCalledTimes(eventsBefore);
    expect((await f.detail()).graph).toEqual(old);
    expect(f.service.getGraph(a)).toBe(cached);
    expect(group(cached.nodes)).toBe(cachedNode);

    f.recoverGraph();
    let storedAtTaskEvent;
    f.bus.emit.mockImplementation((event) => {
      if (event.type === 'task.updated') storedAtTaskEvent = {
        disk: group(f.stored().nodes).groupSize, cache: cachedNode.groupSize,
      };
    });
    const ok = await f.resize(900, 500);
    expect(ok.status).toBe(200);
    expect((await ok.json() as { node: GraphNode }).node.groupSize).toEqual(size(900, 500));
    expect(f.service.getGraph(a)).toBe(cached);
    expect(group(cached.nodes)).toBe(cachedNode);
    expect(storedAtTaskEvent).toEqual({ disk: size(900, 500), cache: size(900, 500) });
    const events = f.bus.emit.mock.calls.slice(eventsBefore).map(([event]) => event);
    expect(events).toEqual([
      expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: a, title: 'Resize test', projectId: null, status: 'paused', nodeCount: 3, hasGraph: true }) }),
      { type: 'graph.patched', taskId: a, graphId: 'resize-graph', timestamp: expect.any(Number), staleEdgeIds: [],
        upsertNodes: [expect.objectContaining({ id: 'group', groupSize: size(900, 500), position: { x: 55, y: 22 } })] },
    ]);
    const reopen = new DatabaseSync(f.dbPath);
    try {
      expect(group(new SqliteGraphRepository(reopen).getByTaskId(a)!.nodes).groupSize).toEqual(size(900, 500));
    } finally {
      reopen.close();
    }
  });

  it.each([true, false])('pins the Plan First anchor and wakes only after commit (separate goal: %s)', async (hasGoal) => {
    const f = fixture('plan_first', hasGoal);
    const cached = f.service.getGraph(a)!;
    const anchor = cached.nodes[0]!;
    const before = reviewedRevision(cached);
    const wake = vi.spyOn(f.scheduler, 'wakeInvalidReview').mockImplementation(() => {
      expect(cached.nodes[0]).toBe(anchor);
      expect(anchor.meta?.planReviewRequired).toBe(true);
      expect(f.stored().nodes[0]?.meta?.planReviewRequired).toBe(true);
      expect(group(f.stored().nodes).groupSize).toEqual(size(900, 500));
    });
    f.failGraph();
    expect((await f.resize(1050, 550)).status).toBe(500);
    expect(wake).not.toHaveBeenCalled();
    expect(anchor.meta?.planReviewRequired).toBeUndefined();
    expect(group(cached.nodes).groupSize).toEqual(size(460, 300));
    f.recoverGraph();
    expect((await f.resize(900, 500)).status).toBe(200);
    expect(wake).toHaveBeenCalledExactlyOnceWith(a);
    expect(anchor.meta?.branchLabel).toBe(hasGoal ? 'Keep metadata' : 'Group meta');
    expect(reviewedRevision(cached)).toBe(before);
  });

  it('keeps the actual committed size when a separate task summary write fails after the graph commit', async () => {
    const f = fixture();
    f.db.exec(`CREATE TEMP TRIGGER synthetic_task_failure BEFORE UPDATE ON tasks
      BEGIN SELECT RAISE(ABORT, 'synthetic task write failure'); END`);
    expect((await f.resize(900, 500)).status).toBe(500);
    expect(group(f.stored().nodes).groupSize).toEqual(size(900, 500));
    expect(group((await f.detail()).graph!.nodes).groupSize).toEqual(size(900, 500));
    expect(f.bus.emit).not.toHaveBeenCalled();
  });

  it('keeps existing mixed PATCH and ordinary no-op event behavior', async () => {
    const f = fixture('plan_first');
    expect((await f.resize(900, 500, { title: 'Renamed group' })).status).toBe(200);
    expect(group(f.stored().nodes)).toMatchObject({ title: 'Renamed group', groupSize: size(900, 500) });
    expect((await f.resize(900, 500)).status).toBe(200);
    expect(f.bus.emit.mock.calls.map(([e]) => e.type)).toEqual(['task.updated', 'graph.patched', 'task.updated', 'graph.patched']);
  });
});
