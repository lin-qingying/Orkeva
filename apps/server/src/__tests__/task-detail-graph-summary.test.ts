import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { AppSettingsSchema, GraphSchema, ProjectSchema, TaskDetailResponseSchema, TaskSummarySchema } from '@orkeva/shared';
import type { GitPort, WorkspaceFsPort } from '@orkeva/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of cleanups.splice(0).reverse()) close();
});

const taskId = 'fixture-task';
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => { resolve = release; });
  return { promise, resolve };
}

function fixture(nodeCount: number | null) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-detail-summary-')));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'workspace');
  fs.mkdirSync(root);
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(dir, 'data'));
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  cleanups.push(() => db.close());
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const graphs = new SqliteGraphRepository(db);
  projects.save(ProjectSchema.parse({ id: 'p', name: 'Test project', repoPath: root, createdAt: 1, updatedAt: 1 }));
  tasks.save(TaskSummarySchema.parse({ id: taskId, title: 'Test task', projectId: 'p', status: 'idle', createdAt: 1, updatedAt: 1 }));
  if (nodeCount !== null) graphs.saveGraph(GraphSchema.parse({
    id: 'fixture-graph', taskId, title: 'Test graph', repoPath: root, status: 'idle', rootGoal: '',
    nodes: Array.from({ length: nodeCount }, (_, i) => ({
      id: 'g' + i, type: 'group', nodeKind: 'group', title: 'Test group', prompt: '', position: { x: 20 + i * 500, y: 0 }, groupSize: { width: 460, height: 300 },
    })), edges: [], createdAt: 1, updatedAt: 1,
  }));

  let waitForGit: (() => Promise<void>) | undefined;
  const git = { getStatus: async () => { const wait = waitForGit; waitForGit = undefined; await wait?.(); return undefined; } };
  const projectService = new ProjectService(projects, {} as WorkspaceFsPort, git as unknown as GitPort);
  const settings = () => AppSettingsSchema.parse({});
  const bus = { emit: vi.fn() };
  const scheduler = new WaveScheduler({} as ConstructorParameters<typeof WaveScheduler>[0], graphs, tasks, bus, settings, projects);
  const graphService = new GraphService(graphs, tasks, bus, scheduler, settings, undefined, undefined, projects);
  const taskService = new TaskService(tasks, graphs, projectService, graphService, bus);
  const app = new Hono().route('/api/tasks', createTaskRoutes(taskService, {} as ChatOrchestratorService, graphService));
  const request = async (suffix = '', method = 'GET', body?: unknown) => app.request('/api/tasks/' + taskId + suffix, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const detail = async (response: Response) => {
    expect(response.status).toBe(200);
    return TaskDetailResponseSchema.parse(await response.json());
  };
  const afterHydration = async (change: () => Promise<Response>) => {
    const entered = deferred();
    const continueRead = deferred();
    waitForGit = () => { entered.resolve(); return continueRead.promise; };
    const reading = request();
    await entered.promise;
    try {
      expect((await change()).ok).toBe(true);
    } finally {
      continueRead.resolve();
    }
    return reading;
  };
  const addGroup = () => request('/nodes', 'POST', { type: 'group', title: 'New group', position: { x: 500, y: 80 } });
  return { request, detail, afterHydration, addGroup };
}

describe('task detail graph summary', () => {
  it('counts the new group returned by a detail read already awaiting project hydration', async () => {
    const f = fixture(3);
    const response = await f.detail(await f.afterHydration(f.addGroup));
    expect(response.graph?.nodes.map(node => node.title)).toContain('New group');
    expect(response.graph?.nodes).toHaveLength(4);
    expect(response.task.nodeCount).toBe(4);
    expect(response.task.hasGraph).toBe(true);
  });

  it('does not count a group removed while the detail read was awaiting project hydration', async () => {
    const f = fixture(3);
    const response = await f.detail(await f.afterHydration(() => f.request('/nodes/g0', 'DELETE')));
    expect(response.graph?.nodes.map(node => node.id)).toEqual(['g1', 'g2']);
    expect(response.task.nodeCount).toBe(2);
    expect(response.task.hasGraph).toBe(true);
  });

  it('reports a graph initialized while an empty task detail was opening', async () => {
    const f = fixture(null);
    const response = await f.detail(await f.afterHydration(f.addGroup));
    expect(response.graph?.nodes).toHaveLength(2); // Goal plus the new group.
    expect(response.task.nodeCount).toBe(2);
    expect(response.task.hasGraph).toBe(true);
  });

  it.each([null, 0, 2])('keeps established graph presence semantics on a normal read (node count %s)', async (count) => {
    const f = fixture(count);
    const response = await f.detail(await f.request());
    expect(response.task.title).toBe('Test task');
    expect(response.project?.name).toBe('Test project');
    expect(response.graph?.nodes.length ?? null).toBe(count);
    expect(response.task.nodeCount).toBe(count ?? 0);
    expect(response.task.hasGraph).toBe(count !== null); // An existing zero-node graph is still a graph.
  });

  it('continues to return not found when a task is deleted during hydration', async () => {
    const f = fixture(1);
    expect((await f.afterHydration(() => f.request('', 'DELETE'))).status).toBe(404);
  });
});
