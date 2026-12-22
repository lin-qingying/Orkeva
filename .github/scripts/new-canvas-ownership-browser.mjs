import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const secretError = 'Synthetic task service diagnostic';

export async function exerciseNewCanvasOwnership(browser, { url, projectRoot }, { legacy = false } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1330, height: 850 } });
  const original = await page.request.get(url + '/api/settings');
  assert(original.ok(), await original.text());
  const { settings } = await original.json();
  const now = Date.now();
  const project = { id: 'qa-blank-canvas-project', name: 'Canvas launch project', repoPath: projectRoot, taskCount: 1,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const common = { projectId: project.id, status: 'idle', model: '', nodeCount: 0, hasGraph: false,
    archived: false, pinned: false, createdAt: now, updatedAt: now };
  const existing = { ...common, id: 'qa-blank-canvas-existing', title: 'Task I chose later' };
  const tasks = [existing];
  const expected = [], writes = [], unexpected = [], errors = [], details = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), method = req.method(), pathname = new URL(req.url()).pathname;
    if (method === 'GET') {
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks } });
      const task = tasks.find(task => pathname === '/api/tasks/' + task.id);
      if (task) {
        details.push(task.id);
        return route.fulfill({ json: { task, project, graph: null, runs: {}, messages: [], chatRevision: 0 } });
      }
      return route.continue();
    }
    const write = { method, pathname, body: req.postDataJSON() };
    writes.push(write);
    const phase = expected.find(current => !current.consumed);
    if (!phase || method !== 'POST' || pathname !== '/api/tasks') {
      unexpected.push(write);
      return route.fulfill({ status: 409, json: { error: 'Synthetic guard blocked all unplanned task and tool writes' } });
    }
    phase.consumed = true;
    phase.arrived.resolve(write);
    const status = await phase.response.promise;
    if (status === 201) {
      const task = { ...common, id: phase.id, title: write.body.title };
      tasks.push(task);
      await route.fulfill({ status, json: { task } });
    } else {
      await route.fulfill({ status, json: { error: secretError } });
    }
  });
  const sidebar = page.locator('#workbench-sidebar');
  const projectRow = btn(sidebar, project.name);
  const newProjectTask = btn(sidebar, 'New task · ' + project.name);
  const start = btn(page, 'Open canvas');
  const currentTaskLink = btn(sidebar, existing.title);
  const draft = page.getByRole('textbox').filter({ visible: true });
  const region = page.locator('[data-canvas-workspace-surface]');
  const welcome = page.getByRole('heading', { name: 'What are we building today?', exact: true });
  async function projectWelcome() {
    await projectRow.hover();
    await newProjectTask.click();
    await welcome.waitFor();
    assert(await start.isVisible());
  }
  async function openExisting() {
    if (!(await currentTaskLink.isVisible())) await projectRow.click();
    await currentTaskLink.click();
    await welcome.waitFor({ state: 'hidden' });
    await draft.waitFor();
  }
  async function hold(id, perform) {
    const phase = { id, arrived: Promise.withResolvers(), response: Promise.withResolvers(), consumed: false };
    expected.push(phase);
    const arriving = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/tasks');
    void arriving.catch(() => {});
    await perform();
    await arriving;
    assert.deepEqual(await phase.arrived.promise, { method: 'POST', pathname: '/api/tasks',
      body: { projectId: project.id, title: 'Blank canvas' } });
    return async status => {
      const response = page.waitForResponse(result => result.request().method() === 'POST' && new URL(result.url()).pathname === '/api/tasks');
      phase.response.resolve(status);
      assert.equal((await response).status(), status);
      await paint(page);
    };
  }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await projectWelcome();
    const finishStale = await hold('qa-stale-canvas', () => legacy ? start.click() : start.dblclick());
    if (!legacy) {
      await focused(page, start);
      assert.equal(await start.getAttribute('aria-busy'), 'true');
      await page.keyboard.press('Enter');
      await paint(page);
      assert.equal(writes.length, 1, 'busy canvas starter submitted again from physical or keyboard activation');
    }
    await openExisting();
    await draft.fill('Newer unsent task draft');
    await finishStale(201);
    if (legacy) {
      await region.waitFor();
      assert(details.includes('qa-stale-canvas'));
      await projectWelcome();
      const finishDouble = await hold('qa-duplicate-old-canvas', () => start.dblclick());
      await paint(page);
      assert.equal(writes.length, 3, 'old true pointer double-click did not send two create requests');
      assert.deepEqual(unexpected.map(write => write.pathname), ['/api/tasks']);
      await finishDouble(503);
      console.log('Old exact canvas starter: genuine later sidebar task draft replaced after delayed synthetic create; a separate true pointer double-click issued two blocked create requests.');
      return;
    }
    await btn(sidebar, 'Blank canvas').waitFor(); // The explicitly created task still belongs in the sidebar.
    assert.equal(await draft.inputValue(), 'Newer unsent task draft');
    await focused(page, draft);
    assert(!details.includes('qa-stale-canvas'));
    assert.equal(await region.count(), 0);

    await projectWelcome();
    const finishABA = await hold('qa-stale-returned-canvas', () => start.click());
    await openExisting();
    await projectWelcome();
    assert.equal(await start.getAttribute('aria-busy'), null, 'a returned new-task visit inherited the previous busy control');
    await draft.fill('Current welcome draft');
    await finishABA(201);
    assert(await welcome.isVisible());
    assert.equal(await draft.inputValue(), 'Current welcome draft');
    await focused(page, draft);
    assert(!details.includes('qa-stale-returned-canvas'));

    const fail = await hold('qa-refused-canvas', () => start.click());
    await fail(503);
    await page.getByRole('alert').filter({ hasText: 'Could not open canvas' }).waitFor();
    assert.equal(await page.getByText(secretError, { exact: true }).count(), 0);
    assert.equal(await draft.inputValue(), 'Current welcome draft');
    await focused(page, start);
    assert.equal(await start.getAttribute('aria-busy'), null);

    const finishCurrent = await hold('qa-live-canvas', () => page.keyboard.press('Enter'));
    await finishCurrent(201);
    await region.waitFor();
    await welcome.waitFor({ state: 'hidden' });
    assert.equal(details.filter(id => id === 'qa-live-canvas').length, 1);
    assert.equal(writes.length, 4);
    assert.deepEqual({ unexpected, errors }, { unexpected: [], errors: [] });
    console.log('Canvas launch: actual starter double/keyboard deduped; intercepted stale task and returned welcome visits retain newer draft and focus; owning failure and one explicit retry select only confirmed canvas. No real task/tool writes.');
  } finally {
    for (const phase of expected) phase.response.resolve(409);
    await page.close();
  }
}
