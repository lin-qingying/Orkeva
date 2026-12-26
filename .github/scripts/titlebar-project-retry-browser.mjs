import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** The two independently retained owners meet in one actual title bar:
 * pending title receipt, same-record project transition, failed title,
 * project retry and the selected text/focus of the shared rename field. */
export async function exerciseTitlebarProjectRetry(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, {
    locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 },
  });
  const act = control => zh ? control.tap() : control.click();
  const labels = zh
    ? { rename: '重命名', retryRename: '重试重命名', retryProject: '重试加载当前项目',
      projectSettings: '项目设置', loading: '正在加载当前任务的项目…', error: '无法加载当前任务的项目。',
      missing: '当前任务的项目不存在。', collapse: '收起侧边栏' }
    : { rename: 'Rename', retryRename: 'Retry rename', retryProject: 'Retry task project',
      projectSettings: 'Project settings', loading: 'Loading the task project…', error: 'Could not load the task project.',
      missing: 'The task project is unavailable.', collapse: 'Collapse sidebar' };
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const a = ProjectSchema.parse({ id: 'qa-rename-project-a', name: 'Synthetic Alpha', repoPath: '/synthetic/alpha', createdAt: 1, updatedAt: 1 });
  const b = ProjectSchema.parse({ id: 'qa-rename-project-b', name: 'Synthetic Beta', repoPath: '/synthetic/beta', createdAt: 2, updatedAt: 2 });
  const opening = TaskSummarySchema.parse({ id: 'qa-rename-project-task', title: 'Synthetic task',
    projectId: a.id, status: 'idle', createdAt: 100, updatedAt: 100 });
  let task = opening;
  const sockets = [], requests = [], projectReads = [], writes = [], errors = [], holds = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws', socket => { sockets.push(socket); socket.onMessage(() => {}); });
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [a] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (path === '/api/tasks/' + task.id) return route.fulfill({ json: {
        task, project: task.projectId === a.id ? a : null, graph: null, messages: [], runs: {}, chatRevision: 0,
      } });
      if (path === '/api/projects/' + b.id) {
        const reply = Promise.withResolvers(); holds.push(reply); projectReads.push({ id: b.id, reply });
        return route.fulfill(await reply.promise);
      }
      if (path === '/api/projects/' + a.id) return route.fulfill({ json: { project: a } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
      return route.fulfill({ status: 404, json: {} });
    }
    if (req.method() === 'PATCH' && path === '/api/tasks/' + task.id) {
      const reply = Promise.withResolvers(); holds.push(reply);
      requests.push({ patch: req.postDataJSON(), reply });
      return route.fulfill(await reply.promise);
    }
    writes.push([req.method(), path]);
    return route.fulfill({ status: 409, json: { error: 'No external execution or real mutation is allowed' } });
  });
  const waitCount = async (list, count) => {
    const deadline = Date.now() + 8000;
    while (list.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(list.length, count);
  };
  const header = page.locator('header.orkeva-titlebar');
  const slot = header.locator('.orkeva-titlebar-task-slot');
  const trigger = title => button(slot, labels.rename + ': ' + title);
  const editor = slot.getByRole('textbox');
  const projectRetry = button(header, labels.retryProject);
  const projectSettings = header.locator('.orkeva-titlebar-project-slot').getByRole('button');
  const draft = 'Retained title edit  ';
  const selection = [2, 8];
  const assertRetained = async handle => {
    await focused(page, editor);
    assert(await handle.evaluate(el => el.isConnected && el.ownerDocument.activeElement === el), 'rename editor was replaced by project read');
    assert.equal(await editor.inputValue(), draft);
    assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.selectionEnd]), selection);
    assert.equal(requests.length, 1, 'a project retry must not repeat a rejected title PATCH');
  };
  try {
    await page.goto(url);
    const side = page.locator('#workbench-sidebar');
    const group = button(side, a.name);
    await group.waitFor();
    if (await group.getAttribute('aria-expanded') === 'false') await act(group);
    await act(button(side, opening.title));
    await trigger(opening.title).waitFor();
    if (zh) {
      const collapse = button(page, labels.collapse);
      if (await collapse.isVisible()) await act(collapse);
    }
    await header.getByText(a.name, { exact: true }).waitFor();
    await act(trigger(opening.title)); await focused(page, editor);
    await editor.fill(draft);
    await editor.press('Home'); await editor.press('ArrowRight'); await editor.press('ArrowRight');
    for (let i = 0; i < 6; i++) await editor.press('Shift+ArrowRight');
    assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.selectionEnd]), selection);
    const handle = await editor.elementHandle();
    await editor.press('Enter'); await waitCount(requests, 1);
    assert.deepEqual(requests[0].patch, { title: draft.trim() });
    assert.equal(await editor.getAttribute('aria-busy'), 'true');

    // The saved title response from the old project is still in flight when
    // the actual newer socket moves the same task occurrence to an unknown
    // registered project. The title's owner is id+createdAt, not projectId.
    assert(sockets.length > 0);
    task = { ...opening, projectId: b.id, updatedAt: 300 };
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'task.updated', timestamp: 300, task }));
    await waitCount(projectReads, 1);
    await header.getByRole('status').filter({ hasText: labels.loading }).waitFor();
    assert.equal(await header.getByText(a.name, { exact: true }).count(), 0);
    assert.equal(await projectSettings.count(), 0);
    assert.equal(await editor.getAttribute('aria-busy'), 'true');
    await assertRetained(handle);
    // Successful HTTP, but the earlier task record cannot undo newer project
    // metadata or retire an unacknowledged title draft.
    requests[0].reply.resolve({ json: { task: { ...opening, title: draft.trim(), updatedAt: 200 } } });
    await page.waitForFunction(el => el.getAttribute('aria-invalid') === 'true', handle);
    assert.equal(await slot.getByRole('alert').count(), 1);
    await assertRetained(handle);

    projectReads[0].reply.resolve({ status: 503, json: { error: 'Synthetic failed project read' } });
    await header.getByRole('alert').filter({ hasText: labels.error }).waitFor();
    for (const [ordinal, status] of [[2, 404], [3, 200]]) {
      await projectRetry.scrollIntoViewIfNeeded(); await paint(page);
      assert.equal((await hitSamples(projectRetry)).hits, 9, 'project retry is clipped');
      await act(projectRetry);
      await waitCount(projectReads, ordinal);
      await header.getByRole('status').filter({ hasText: labels.loading }).waitFor();
      await assertRetained(handle);
      assert.equal(await editor.getAttribute('aria-invalid'), 'true');
      projectReads[ordinal - 1].reply.resolve(status === 200
        ? { json: { project: b } } : { status, json: { error: 'Synthetic absent project' } });
      if (status === 404) {
        await header.getByRole('alert').filter({ hasText: labels.missing }).waitFor();
        await assertRetained(handle);
      } else {
        await header.getByText(b.name, { exact: true }).waitFor();
        await assertRetained(handle);
      }
    }
    assert.equal(await header.getByText(a.name, { exact: true }).count(), 0);
    assert.equal(await projectSettings.count(), 1);
    // The breadcrumb uses the actual project name; Settings is its action tooltip.
    assert.equal(await button(header, b.name).count(), 1);
    assert.deepEqual(projectReads.map(read => read.id), [b.id, b.id, b.id]);
    // Now and only now, an explicit title retry goes to the same confirmed
    // task, with its new project metadata. Acceptance removes the editor.
    await act(button(slot, labels.retryRename)); await waitCount(requests, 2);
    assert.deepEqual(requests[1].patch, { title: draft.trim() });
    task = { ...task, title: draft.trim(), updatedAt: 400 };
    requests[1].reply.resolve({ json: { task } });
    await trigger(task.title).waitFor(); await editor.waitFor({ state: 'hidden' });
    await focused(page, trigger(task.title));
    await header.getByText(b.name, { exact: true }).waitFor();
    assert.equal(await header.getByText(a.name, { exact: true }).count(), 0);
    assert.deepEqual(projectReads.map(read => read.id), [b.id, b.id, b.id]);
    assert.equal(requests.length, 2); assert.deepEqual(writes, []); assert.deepEqual(errors, []);
    console.log('Titlebar project retry ownership', locale, { titleWrites: requests.map(request => request.patch),
      projectReads: projectReads.map(read => read.id), retainedSelection: selection, focusRestored: true, denied: writes, errors });
  } finally {
    for (const hold of holds) hold.resolve({ status: 503, json: {} });
    await page.close();
  }
}
