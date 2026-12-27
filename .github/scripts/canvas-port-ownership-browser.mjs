import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const port = 31871;
const taskId = 'qa-canvas-port-task';
const projectId = 'qa-canvas-port-project';
const sourceId = 'qa-port-terminal-alpine';
const targetId = 'qa-port-terminal-beach';
const browserId = 'qa-confirmed-port-browser';
const append = `/api/tasks/${taskId}/nodes/${sourceId}/append`;
const run = `/api/tasks/${taskId}/nodes/${browserId}/tool/run`;
const failDetail = 'Synthetic port backend metadata';

export async function exerciseCanvasPortOwnership(browser, { url, projectRoot }, { legacy = false } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1420, height: 910 } });
  const raw = await page.request.get(url + '/api/settings');
  assert(raw.ok(), await raw.text());
  const { settings } = await raw.json();
  const now = Date.now();
  const task = { id: taskId, projectId, title: 'Canvas port visit', status: 'idle', hasGraph: true, nodeCount: 2,
    model: '', archived: false, pinned: false, createdAt: now, updatedAt: now };
  const project = { id: projectId, name: 'Synthetic port project', repoPath: projectRoot, description: '', instructions: '',
    defaultModel: '', taskCount: 1, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const config = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };
  const tool = (id, title, toolConfig, position, ports) => ({ id, title, type: 'tool', nodeKind: 'tool', status: 'running',
    position, prompt: 'Synthetic fixture, never execute', config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    toolConfig, toolSnapshot: { status: 'running', sessionId: 'synthetic-' + id, ports, logTail: [], consoleErrors: [], networkErrors: [] } });
  const a = tool(sourceId, 'Port Alpine', { toolKind: 'terminal' }, { x: 90, y: 100 }, [port]);
  const b = tool(targetId, 'Port Beach', { toolKind: 'terminal' }, { x: 540, y: 100 }, []);
  const returned = tool(browserId, `Browser :${port}`, { toolKind: 'browser', url: `http://localhost:${port}`, viewport: 'desktop' },
    { x: 90, y: 370 }, []);
  const graph = { id: taskId + '-graph', taskId, title: task.title, rootGoal: 'Never dispatch', repoPath: projectRoot,
    status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes: [a, b] };
  const writes = [], unexpected = [], errors = [], sessions = new Map(), holds = new Map();
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
    sessions.set(socket, null);
    socket.onMessage(raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'subscribe') sessions.set(socket, event.taskId);
    });
    socket.onClose(() => sessions.delete(socket));
  });
  await page.addInitScript(() => {
    window.qaCanvasPortAcknowledged = 0;
    const json = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const result = json.apply(this, args);
      if (/\/nodes\/[^/]+\/(append|tool\/run)$/.test(this.url)) {
        void result.then(() => setTimeout(() => { window.qaCanvasPortAcknowledged++; }, 0), () => {});
      }
      return result;
    };
  });
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/projects/' + projectId) return route.fulfill({ json: { project } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (path === '/api/tasks/' + taskId) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
      return route.continue();
    }
    const record = { path, method, body: request.postDataJSON() };
    writes.push(record);
    const phase = holds.get(path);
    if (method !== 'POST' || !phase || phase.used) {
      unexpected.push(record);
      return route.fulfill({ status: 409, json: { error: 'QA intercepted unexpected runtime mutation' } });
    }
    phase.used = true;
    phase.arrived.resolve(record);
    const { status, stream } = await phase.release.promise;
    holds.delete(path);
    if (!(status >= 200 && status < 300)) return route.fulfill({ status, json: { error: failDetail } });
    if (path === append) {
      if (!graph.nodes.some(node => node.id === browserId)) graph.nodes.push(returned);
      if (stream) {
        for (const [socket, id] of sessions) if (id === taskId) socket.send(JSON.stringify({ type: 'graph.patched',
          taskId, graphId: graph.id, timestamp: Date.now(), upsertNodes: [returned] }));
      }
      return route.fulfill({ status, json: { node: returned } });
    }
    return route.fulfill({ json: { snapshot: { status: 'ok', ports: [], updatedAt: Date.now() } } });
  });
  function arm(path) {
    assert(!holds.has(path));
    const phase = { path, arrived: Promise.withResolvers(), release: Promise.withResolvers(), used: false };
    holds.set(path, phase);
    return phase;
  }
  async function arrival(phase) {
    let timer;
    try {
      return await Promise.race([phase.arrived.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Expected intercepted request did not arrive: ' + phase.path)), 10_000);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function release(path, phase, status = 200, stream = false) {
    const previous = await page.evaluate(() => window.qaCanvasPortAcknowledged);
    const response = page.waitForResponse(res => new URL(res.url()).pathname === path && res.request().method() === 'POST');
    phase.release.resolve({ status, stream });
    assert.equal((await response).status(), status);
    await page.waitForFunction(before => window.qaCanvasPortAcknowledged > before, previous);
    await paint(page);
  }
  const card = id => page.getByTestId('rf__node-' + id);
  const chip = card(sourceId).getByRole('button').filter({ hasText: `:${port}` });
  const bModal = page.getByRole('dialog', { name: b.title, exact: true });
  const newModal = page.getByRole('dialog', { name: returned.title, exact: true });
  async function enterB() {
    const opener = btn(card(targetId), 'Open workbench: ' + b.title).filter({ hasText: /^Open workbench$/ });
    await opener.click();
    await bModal.waitFor();
  }
  async function noExtra(paths) {
    assert.deepEqual(writes.map(write => write.path), paths);
    assert.deepEqual({ errors, unexpected }, { errors: [], unexpected: [] });
  }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const row = btn(sidebar, task.title);
    if (!(await row.isVisible())) await btn(sidebar, project.name).click();
    await row.click();
    await chip.waitFor();
    const first = arm(append);
    if (legacy) await chip.click();
    else await chip.dblclick();
    const firstWrite = await arrival(first);
    assert.equal(firstWrite.body.autoRun, false);
    assert.equal(firstWrite.body.toolConfig.url, `http://localhost:${port}`);
    if (!legacy) {
      await focused(page, chip);
      assert.equal(await chip.getAttribute('aria-busy'), 'true');
      await page.keyboard.press('Enter');
      await paint(page);
      await noExtra([append]);
    }
    const unexpectedRun = legacy ? arm(run) : null;
    await enterB();
    await release(append, first, 201);
    if (legacy) {
      assert(await arrival(unexpectedRun), 'old build did not issue a second synthetic POST');
      await bModal.waitFor({ state: 'hidden' });
      console.log('Old exact canvas port witness: held A append continued to fake run and discarded the visible B tool dialog.');
      return;
    }
    assert(await bModal.isVisible());
    await noExtra([append]);
    await page.keyboard.press('Escape');
    await bModal.waitFor({ state: 'hidden' });

    const refused = arm(append);
    await chip.click();
    await arrival(refused);
    await release(append, refused, 409);
    await page.getByRole('alert').filter({ hasText: `Could not view port ${port}: ${a.title}` }).waitFor();
    await focused(page, chip);
    assert.equal(await page.getByText(failDetail, { exact: true }).count(), 0);
    await noExtra([append, append]);

    const accepted = arm(append), started = arm(run);
    await page.keyboard.press('Enter');
    await arrival(accepted);
    await release(append, accepted, 201, true);
    await arrival(started);
    await release(run, started);
    await newModal.waitFor();
    assert.equal(await newModal.getByRole('textbox', { name: 'Browser address', exact: true }).inputValue(), `http://localhost:${port}`);
    await page.keyboard.press('Escape');
    await newModal.waitFor({ state: 'hidden' });
    await noExtra([append, append, append, run]);
    console.log('Canvas port viewer: genuine double/Enter in-flight deduped, committed A never runs or replaces active B; owned 409 retains focus, no raw error, and deliberate retry opens only validated synthetic browser. All external/port network blocked.');
  } finally {
    for (const phase of holds.values()) phase.release.resolve({ status: 409 });
    await page.close();
  }
}
