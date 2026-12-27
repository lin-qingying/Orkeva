import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitPort, ToolRegistry, WorkspaceFsPort } from '@orkeva/core';
import { AppSettingsSchema } from '@orkeva/shared';
import type { NodeRunner } from '../engine/node-runner.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { createToolRoutes } from '../routes/tools.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-binding-'));
  vi.stubEnv('ORKEVA_DATA_DIR', tmp);
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  cleanups.push(() => {
    db.close();
    fs.rmSync(tmp, { force: true, recursive: true });
  });
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const graphs = new SqliteGraphRepository(db);
  for (const id of ['A', 'B']) {
    const repoPath = path.join(tmp, id);
    fs.mkdirSync(repoPath);
    projects.save({
      id, name: id, repoPath, description: '', instructions: id, defaultModel: '',
      pinnedFiles: [], detectedDocs: [], taskCount: 0, createdAt: 1, updatedAt: 1,
    });
  }
  const bus = { emit: vi.fn() };
  const runWaveLoop = vi.fn();
  const scheduler = { runWaveLoop, resolveGuard: vi.fn() } as unknown as WaveScheduler;
  const projectService = new ProjectService(
    projects, {} as WorkspaceFsPort, { getStatus: vi.fn() } as unknown as GitPort,
  );
  const getSettings = () => AppSettingsSchema.parse({});
  const graphService = new GraphService(
    graphs, tasks, bus, scheduler, getSettings, undefined, undefined, projects,
  );
  const taskService = new TaskService(tasks, graphs, projectService, graphService, bus);
  const task = await taskService.createTask({ projectId: 'A', title: 'Original' });
  const id = task.id;
  return {
    id, tasks, graphs, projects, bus, taskService, graphService, projectService, runWaveLoop, getSettings,
    a: projects.getById('A')!.repoPath, b: projects.getById('B')!.repoPath,
    // Simulate a pre-upgrade detached or moved task; normal APIs should not produce these.
    legacyBinding: (projectId: string | null) => tasks.save({ ...tasks.getById(id)!, projectId }),
  };
}

describe('task workspace ownership', () => {
  it('allows a move before the graph exists and uses the selected workspace', async () => {
    const { id, taskService, graphService, b } = await setup();
    expect(taskService.updateTask(id, { projectId: 'B' })?.projectId).toBe('B');
    const { graph } = graphService.ensureGraph(id, 'plan');
    expect(graph.repoPath).toBe(fs.realpathSync(b));
    expect(taskService.updateTask(id, { projectId: 'B', pinned: true })?.pinned).toBe(true);
  });

  it('rejects unknown projects on create and update, not by falling back', async () => {
    const { id, tasks, taskService } = await setup();
    await expect(taskService.createTask({ projectId: 'missing' })).rejects.toMatchObject({ status: 404 });
    expect(() => taskService.updateTask(id, { projectId: 'missing' })).toThrow();
    expect(tasks.list()).toHaveLength(1);
  });

  it('rejects an explicit workspace mismatch before creating a graph', async () => {
    const { id, graphService, b } = await setup();
    expect(() => graphService.ensureGraph(id, 'plan', b)).toThrow();
    expect(graphService.getGraph(id)).toBeNull();
  });

  it.each(['B', null])('rejects move to %s atomically after graph creation', async (projectId) => {
    const { id, tasks, taskService, graphService } = await setup();
    graphService.ensureGraph(id, 'plan');
    expect(() => taskService.updateTask(id, { projectId, title: 'Changed' })).toThrow();
    expect(tasks.getById(id)).toMatchObject({ projectId: 'A', title: 'Original' });
  });

  it.each(['B', null])('blocks stale graph execution for %s and allows reattaching the original', async (projectId) => {
    const { id, taskService, graphService, runWaveLoop, legacyBinding } = await setup();
    const node = graphService.createStandaloneNode(id, { title: 'work', type: 'code', autoRun: false })!;
    node.status = 'stale';
    legacyBinding(projectId);
    expect(() => graphService.runPendingOrStale(id)).toThrow();
    await expect(graphService.rerunNode(id, node.id)).rejects.toMatchObject({ status: 409 });
    expect(node.status).toBe('stale');
    expect(runWaveLoop).not.toHaveBeenCalled();
    expect(taskService.updateTask(id, { projectId: 'A' })?.projectId).toBe('A');
    expect(graphService.runPendingOrStale(id)).toBe(true);
    expect(runWaveLoop).toHaveBeenCalledOnce();
  });

  it('prevents deleting a project with an archived graph, but not an unused project', async () => {
    const { id, tasks, taskService, graphService, projectService } = await setup();
    graphService.ensureGraph(id, 'plan');
    taskService.updateTask(id, { archived: true });
    expect(() => projectService.deleteProject('A')).toThrow();
    expect(tasks.getById(id)?.projectId).toBe('A');
    expect(projectService.deleteProject('B')).toBe(true);
  });

  it('does not dispatch when the registered directory is no longer available', async () => {
    const { id, a, graphService, runWaveLoop } = await setup();
    graphService.createStandaloneNode(id, { type: 'code', title: 'work', autoRun: false });
    fs.renameSync(a, a + '-moved');
    expect(() => graphService.runPendingOrStale(id)).toThrow();
    expect(runWaveLoop).not.toHaveBeenCalled();
  });

  it('checks a live tool before changing its config or opening a terminal', async () => {
    const { id, taskService, graphService, legacyBinding } = await setup();
    const node = graphService.createStandaloneNode(id, {
      type: 'tool', title: 'shell', toolConfig: { toolKind: 'terminal', command: 'original' },
    })!;
    legacyBinding('B');
    const start = vi.fn();
    const routes = createTaskRoutes(taskService, {} as ChatOrchestratorService, graphService, {
      terminalManager: { start },
    } as unknown as Parameters<typeof createTaskRoutes>[3]);
    routes.onError((err, c) => c.json({ error: err.message }, 'status' in err && err.status === 409 ? 409 : 500));
    const res = await routes.request('/' + id + '/nodes/' + node.id + '/tool/run', {
      method: 'POST', body: JSON.stringify({ command: 'changed' }),
    });
    expect(res.status).toBe(409);
    expect(node.toolConfig?.command).toBe('original');
    expect(start).not.toHaveBeenCalled();
  });

  it('checks a running terminal before input while still allowing stop', async () => {
    const { id, taskService, graphService, legacyBinding } = await setup();
    const node = graphService.createStandaloneNode(id, {
      type: 'tool', title: 'shell', toolConfig: { toolKind: 'terminal' },
    })!;
    const sendInput = vi.fn(() => true);
    const stop = vi.fn();
    const routes = createTaskRoutes(taskService, {} as ChatOrchestratorService, graphService, {
      terminalManager: { sendInput, stop },
    } as unknown as Parameters<typeof createTaskRoutes>[3]);
    routes.onError((err, c) => c.json({ error: err.message }, 'status' in err && err.status === 409 ? 409 : 500));
    const post = (action: string) => routes.request('/' + id + '/nodes/' + node.id + '/tool/' + action, {
      method: 'POST', body: JSON.stringify({ sessionId: 'fixture-running-session', data: 'sample' }),
    });
    expect((await post('input')).status).toBe(200);
    legacyBinding(null);
    expect((await post('input')).status).toBe(409);
    expect(sendInput).toHaveBeenCalledExactlyOnceWith(id, node.id, 'fixture-running-session', 'sample');
    expect((await post('stop')).status).toBe(200);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('checks again before launching a later wave, not only in the HTTP handler', async () => {
    const { id, tasks, graphs, projects, bus, graphService, legacyBinding, getSettings } = await setup();
    const node = graphService.createStandaloneNode(id, { title: 'work', type: 'code', autoRun: false })!;
    const executeNode = vi.fn();
    const scheduler = new WaveScheduler(
      { executeNode } as unknown as NodeRunner, graphs, tasks, bus, getSettings, projects,
    );
    const graph = graphService.getGraph(id)!;
    legacyBinding('B');
    await scheduler.runWaveLoop(id, graph, {});
    expect(executeNode).not.toHaveBeenCalled();
    expect(node.status).toBe('failed');
    expect(graph.status).toBe('failed');
  });

  it('rejects stale chat turns before changing messages or calling a model', async () => {
    const { id, tasks, bus, graphService, legacyBinding, getSettings } = await setup();
    graphService.ensureGraph(id, 'plan');
    legacyBinding(null);
    const chat = new ChatOrchestratorService(
      tasks, graphService, {} as never, bus, undefined, {} as never, {} as never, getSettings,
    );
    const replaceHistory = vi.spyOn(tasks, 'replaceChatHistoryTail');
    await expect(chat.sendMessage(id, {
      content: 'new message', attachments: [], replaceFromMessageId: 'old',
    })).rejects.toMatchObject({ status: 409 });
    await expect(chat.regenerateMessage(id, 'old')).rejects.toMatchObject({ status: 409 });
    expect(replaceHistory).not.toHaveBeenCalled();
    expect(tasks.listMessages(id)).toEqual([]);
  });

  it('revalidates the physical directory for every manual tool selection', async () => {
    const { projectService, a, b, getSettings } = await setup();
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const routes = createToolRoutes(
      { execute } as unknown as ToolRegistry, projectService, { getSettings } as LocalSettingsStore,
    );
    routes.onError((err, c) => c.json({ error: err.message }, 'status' in err && err.status === 409 ? 409 : 500));
    const call = (selection: { projectId?: string; repoPath?: string }) => routes.request('/execute', {
      method: 'POST', body: JSON.stringify({ ...selection, tool: 'project_info' }),
    });
    expect((await call({ projectId: 'A' })).status).toBe(200);
    expect(execute).toHaveBeenCalledWith('project_info', {}, expect.objectContaining({ repoPath: fs.realpathSync(a) }));
    fs.renameSync(a, a + '-moved');
    fs.renameSync(b, b + '-moved');
    expect((await call({ projectId: 'A' })).status).toBe(409);
    expect((await call({ repoPath: b })).status).toBe(409);
    expect((await call({})).status).toBe(409);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('does not silently run a manual tool in a different project', async () => {
    const { projectService, b, getSettings } = await setup();
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const routes = createToolRoutes(
      { execute } as unknown as ToolRegistry, projectService, { getSettings } as LocalSettingsStore,
    );
    const call = (projectId: string, repoPath?: string) => routes.request('/execute', {
      method: 'POST', body: JSON.stringify({ projectId, repoPath, tool: 'project_info' }),
    });
    expect((await call('missing')).status).toBe(404);
    expect((await call('A', b)).status).toBe(409);
    expect(execute).not.toHaveBeenCalled();
    expect((await call('B', b)).status).toBe(200);
    expect(execute).toHaveBeenCalledOnce();
  });
});
