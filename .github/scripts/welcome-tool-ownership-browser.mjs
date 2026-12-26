import assert from 'node:assert/strict';
import { ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const privateError = 'Synthetic private create failure';

export async function exerciseWelcomeToolOwnership(browser, { url, projectRoot }, { locale = 'en-US' } = {}) {
  const zh = locale === 'zh-CN', page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 810 }, hasTouch: zh });
  const text = zh
    ? { newTask: '新建任务', canvas: '打开活图画布', welcome: '今天想构建什么？', failure: '无法打开工具工作台', browser: '内置浏览器', close: '关闭' }
    : { newTask: 'New task', canvas: 'Open canvas', welcome: 'What are we building today?', failure: 'Could not open tool workbench', browser: 'Live Browser', close: 'Close' };
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const provider = ProviderConfigSchema.parse({ id: 'qa-welcome-model', name: 'Synthetic provider', enabled: true,
    endpoints: { chat: url + '/never-dispatch' }, models: [{ id: 'fixture', displayName: 'Synthetic model', picked: true, source: 'manual' }] });
  const projects = ['A','C'].map(id => ({ id: 'qa-welcome-tool-project-' + id, name: 'Synthetic project ' + id,
    repoPath: projectRoot, description: '', instructions: '', pinnedFiles: [], detectedDocs: [], defaultModel: '',
    taskCount: 1, createdAt: 1, updatedAt: 1 }));
  const project = projects[0];
  const existing = { id: 'qa-welcome-tool-existing', projectId: projects[1].id, title: 'Later independent task B', status: 'idle', model: '',
    nodeCount: 0, hasGraph: false, archived: false, pinned: false, createdAt: 1, updatedAt: 1 };
  const tasks = [existing], details = [], writes = [], unexpected = [], errors = [], pending = [], nodePlans = new Map(), detailPlans = new Map(), graphByTask = new Map();
  const phases = [];
  const nodePath = id => '/api/tasks/' + id + '/nodes';
  const detailPath = id => '/api/tasks/' + id;
  const phase = (kind, id, held = true) => {
    const slot = { ticket: kind + '-' + id, started: Promise.withResolvers(), released: Promise.withResolvers(), consumed: false };
    pending.push(slot);
    if (!held) slot.released.resolve(201);
    return slot;
  };
  const arm = (id, { nodeHeld = false, detailHeld = false, wrongProject = false, replacementDetail = false } = {}) => {
    const task = phase('task', id), node = phase('node', id, nodeHeld), detail = phase('detail', id, detailHeld);
    const created = { ...existing, id, title: 'Created ' + id, createdAt: tasks.length + pending.length + 5, updatedAt: Date.now() };
    const item = { id, task, node, detail, created, wrongProject, replacementDetail };
    phases.push(item); nodePlans.set(id, item); detailPlans.set(id, item);
    return item;
  };
  await page.addInitScript(() => {
    window.qaToolOpenReceipts = [];
    const json = Response.prototype.json;
    Response.prototype.json = function(...args) {
      const ticket = this.headers.get('X-QA-Tool-Open'), result = json.apply(this, args);
      if (ticket) void result.then(() => setTimeout(() => window.qaToolOpenReceipts.push(ticket), 0));
      return result;
    };
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), method = req.method(), path = new URL(req.url()).pathname;
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, roleModels: { ...settings.roleModels, assistant: 'qa-welcome-model/fixture' },
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [provider] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/projects') return route.fulfill({ json: { projects } });
      const foundProject = projects.find(p => path === '/api/projects/' + p.id);
      if (foundProject) return route.fulfill({ json: { project: foundProject } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks } });
      const task = tasks.find(t => path === detailPath(t.id));
      if (task) {
        details.push(task.id);
        const item = detailPlans.get(task.id), plan = item?.detail;
        if (plan && !plan.consumed) { plan.consumed = true; plan.started.resolve(); await plan.released.promise; }
        const graph = graphByTask.get(task.id) ?? null;
        const returned = item?.replacementDetail ? { ...task, createdAt: task.createdAt + 1000 } : task;
        return route.fulfill({ headers: plan ? { 'X-QA-Tool-Open': plan.ticket } : {}, json: { task: returned, project: projects.find(p => p.id === task.projectId),
          graph: graph && item?.replacementDetail ? { ...graph, createdAt: returned.createdAt } : graph, runs: {}, messages: [], chatRevision: 0 } });
      }
      return route.continue();
    }
    const entry = { method, path, body: req.postDataJSON() };
    writes.push(entry);
    const deny = () => { unexpected.push(entry); return route.fulfill({ status: 409, json: { error: 'Synthetic guard blocks unrelated writes' } }); };
    if (method !== 'POST') return deny();
    if (path === '/api/tasks') {
      const item = phases.find(p => !p.task.consumed);
      if (!item) return deny();
      const plan = item.task;
      plan.consumed = true; plan.started.resolve(entry);
      const status = await plan.released.promise;
      if (status === 201 && !item.wrongProject) {
        item.created.projectId = entry.body.projectId;
        tasks.unshift(item.created);
      }
      const receipt = item.wrongProject ? { ...item.created, projectId: projects[1].id } : item.created;
      return route.fulfill({ status, headers: { 'X-QA-Tool-Open': plan.ticket },
        json: status === 201 ? { task: receipt } : { error: privateError } });
    }
    const item = [...nodePlans.values()].find(p => path === nodePath(p.id));
    if (!item || item.node.consumed) return deny();
    const plan = item.node; plan.consumed = true; plan.started.resolve(entry);
    const status = await plan.released.promise;
    const node = { ...entry.body, id: item.id + '-node', status: 'idle', position: { x: 160, y: 90 }, userPositioned: true,
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      activeTools: [], completedTools: [], tokensUsed: 0 };
    if (status === 201) {
      item.created.hasGraph = true; item.created.nodeCount = 1;
      graphByTask.set(item.id, { id: item.id + '-graph', taskId: item.id, title: item.created.title, rootGoal: 'Never run fixture',
        repoPath: projectRoot, status: 'idle', nodes: [node], edges: [], createdAt: item.created.createdAt, updatedAt: 1 });
    }
    return route.fulfill({ status, headers: { 'X-QA-Tool-Open': plan.ticket }, json: status === 201 ? { node } : { error: privateError } });
  });
  const welcome = page.getByRole('heading', { name: text.welcome, exact: true });
  const sidebar = page.locator('#workbench-sidebar');
  const draft = () => page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const canvas = () => button(page, text.canvas);
  const send = () => button(page, zh ? '发送' : 'Send');
  const browserDialog = page.getByRole('dialog', { name: text.browser, exact: true });
  const projectWelcome = async (p = project) => {
    const projectRow = button(sidebar, p.name);
    await projectRow.hover();
    await button(sidebar, text.newTask + ' · ' + p.name).click();
    await welcome.waitFor(); await draft().waitFor();
  };
  const visitB = async (writeDraft = true) => {
    const row = button(sidebar, existing.title), projectRow = button(sidebar, projects[1].name);
    if (await projectRow.getAttribute('aria-expanded') === 'false') await projectRow.click();
    const read = page.waitForResponse(res => new URL(res.url()).pathname === detailPath(existing.id));
    void read.catch(() => {});
    await row.scrollIntoViewIfNeeded(); await paint(page);
    const hit = await row.evaluate(el => {
      const r = el.getBoundingClientRect(), target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { hit: el.contains(target), target: target?.tagName, inspector: !!target?.closest('[data-node-inspector-region]') };
    });
    assert(hit.hit, 'visible navigation row was covered: ' + JSON.stringify(hit));
    await row.click(); assert((await read).ok()); await welcome.waitFor({ state: 'hidden' }); await draft().waitFor();
    if (writeDraft) await draft().fill('Newer B draft');
    else await draft().focus();
    await focused(page, draft());
  };
  const slash = async (command = '/browser') => {
    await draft().fill(command); await draft().press('Enter');
  };
  const awaitRequest = async (path, method, perform) => {
    const request = page.waitForRequest(req => req.method() === method && new URL(req.url()).pathname === path);
    void request.catch(() => {});
    await perform(); return request;
  };
  const create = async (item, command = '/browser') => {
    await awaitRequest('/api/tasks', 'POST', () => slash(command));
    assert.equal((await item.task.started.promise).body.projectId, project.id);
  };
  const settle = async (slot, status) => {
    slot.released.resolve(status);
    await page.waitForFunction(ticket => window.qaToolOpenReceipts.includes(ticket), slot.ticket);
    await paint(page);
  };
  const unchangedB = async () => {
    assert.equal(await draft().inputValue(), 'Newer B draft');
    await focused(page, draft()); assert.equal(await browserDialog.count(), 0);
  };
  const noSpawn = item => {
    assert(!writes.some(w => w.path === nodePath(item.id)), 'retired welcome created a tool node');
    assert(!details.includes(item.id), 'retired welcome opened its task');
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await projectWelcome();
    const stale = arm('stale-create');
    await create(stale); await visitB();
    await settle(stale.task, 201); await unchangedB(); noSpawn(stale);
    // A retired welcome can be revisited, with the very same route/project.
    await projectWelcome();
    const aba = arm('stale-aba'); await create(aba, '/terminal');
    await visitB(); await projectWelcome(); await draft().fill('Current welcome draft');
    await settle(aba.task, 201);
    assert(await welcome.isVisible()); assert.equal(await draft().inputValue(), 'Current welcome draft'); await focused(page, draft()); noSpawn(aba);
    // A project change inside the same Welcome component also retires the old
    // operation. Returning to the same project does not restore that authority.
    const staleProject = arm('stale-project'); await create(staleProject);
    const selectorLabel = zh ? '选择项目' : 'Select project';
    for (const p of [projects[1], project]) {
      await button(page, selectorLabel).click();
      await page.getByRole('dialog', { name: selectorLabel, exact: true }).getByRole('option', { name: p.name, exact: true }).click();
    }
    await draft().fill('Project A current draft'); await settle(staleProject.task, 201);
    assert(await welcome.isVisible()); assert.equal(await draft().inputValue(), 'Project A current draft');
    await focused(page, draft()); noSpawn(staleProject);
    // The same live welcome owns one shared create across slash tools and canvas.
    await draft().fill('Send is normally available');
    await button(page, 'Synthetic model').waitFor();
    await page.waitForFunction(el => !el.disabled, await send().elementHandle());
    const fail = arm('reject-task'); await create(fail);
    assert.equal(await canvas().getAttribute('aria-disabled'), 'true');
    const count = writes.length;
    await slash('/terminal'); await canvas().focus(); await page.keyboard.press('Enter'); await paint(page);
    assert.equal(writes.length, count, 'another Welcome feature bypassed the shared create lease');
    assert.equal(await draft().inputValue(), '/terminal', 'rejected duplicate erased unsent input');
    await draft().fill('Blocked send draft');
    assert(await send().isDisabled(), 'Send still advertises another task creation');
    await draft().press('Enter'); await paint(page);
    assert.equal(writes.length, count);
    assert.equal(await draft().inputValue(), 'Blocked send draft');
    await settle(fail.task, 503);
    await page.getByRole('alert').filter({ hasText: text.failure }).waitFor();
    assert.equal(await page.getByText(privateError, { exact: true }).count(), 0);
    assert.equal(await canvas().getAttribute('aria-disabled'), null);
    assert.equal(await draft().inputValue(), 'Blocked send draft');
    noSpawn(fail);
    // A weak success receipt cannot publish a task in another project.
    const malformed = arm('wrong-project', { wrongProject: true });
    const existingAlerts = await page.getByRole('alert').filter({ hasText: text.failure }).evaluateAll(items => items.map(item => item.id));
    await create(malformed); await settle(malformed.task, 201);
    await page.waitForFunction(({ message, earlier }) => [...document.querySelectorAll('[role="alert"]')]
      .some(item => item.textContent === message && !earlier.includes(item.id)), { message: text.failure, earlier: existingAlerts });
    noSpawn(malformed); assert.equal(await button(sidebar, malformed.created.title).count(), 0);
    // Node request already dispatched while current: its late acknowledgement cannot navigate.
    const retiredNode = arm('stale-node', { nodeHeld: true }); await create(retiredNode);
    await awaitRequest(nodePath(retiredNode.id), 'POST', () => settle(retiredNode.task, 201));
    assert.equal((await retiredNode.node.started.promise).body.autoRun, false);
    await visitB(); await settle(retiredNode.node, 201); await unchangedB();
    assert(!details.includes(retiredNode.id));
    // Live node creation rejection is announced without opening a wrong task.
    await projectWelcome();
    const rejectedNode = arm('reject-node', { nodeHeld: true }); await create(rejectedNode);
    await awaitRequest(nodePath(rejectedNode.id), 'POST', () => settle(rejectedNode.task, 201));
    const earlierErrors = await page.getByRole('alert').filter({ hasText: text.failure }).evaluateAll(items => items.map(item => item.id));
    await settle(rejectedNode.node, 503);
    await page.waitForFunction(({ message, earlier }) => [...document.querySelectorAll('[role="alert"]')]
      .some(item => item.textContent === message && !earlier.includes(item.id)), { message: text.failure, earlier: earlierErrors });
    assert(await welcome.isVisible()); assert(!details.includes(rejectedNode.id));
    // The subsequent task-detail read itself can be superseded by B.
    const retiredRead = arm('stale-detail', { detailHeld: true }); await create(retiredRead);
    await awaitRequest(detailPath(retiredRead.id), 'GET', () => settle(retiredRead.task, 201));
    await visitB(); await settle(retiredRead.detail, 200); await unchangedB();
    // Same task ID and node ID are not enough when the detail read confirms
    // a newer task incarnation. It must never open the old tool workbench.
    await projectWelcome();
    const replacement = arm('replacement-detail', { replacementDetail: true }); await create(replacement);
    await settle(replacement.task, 201);
    await page.waitForFunction(ticket => window.qaToolOpenReceipts.includes(ticket), replacement.detail.ticket);
    await page.getByTestId('rf__node-' + replacement.id + '-node').waitFor();
    await paint(page);
    assert.equal(await browserDialog.count(), 0, 'old create opened a workbench in a replacement task');
    // An explicit retry succeeds once: the exact confirmed node owns the workbench.
    await projectWelcome();
    const live = arm('live'); await create(live);
    await settle(live.task, 201); await browserDialog.waitFor();
    assert.equal(writes.filter(w => w.path === nodePath(live.id)).length, 1);
    assert.equal(details.filter(id => id === live.id).length, 1);
    assert.equal((await live.node.started.promise).body.toolConfig.toolKind, 'browser');
    assert.equal((await live.node.started.promise).body.autoRun, false);
    assert(await page.getByTestId('rf__node-' + live.id + '-node').count());
    await button(browserDialog, text.close).click();
    await browserDialog.waitFor({state:'hidden'});
    // The direct Welcome command owns only the tool editor, not an inspector.
    assert.equal(await page.locator('[data-node-inspector-region]').count(),0,'closing direct workbench revealed an unrequested inspector');
    await visitB(false); await unchangedB();
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log('Welcome tool ownership', locale, { creates: writes.filter(w => w.path === '/api/tasks').length,
      nodes: writes.filter(w => w.path.endsWith('/nodes')).length, details });
  } finally {
    for (const slot of pending) slot.released.resolve(503);
    await page.close();
  }
}
