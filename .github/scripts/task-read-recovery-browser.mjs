import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function exerciseTaskReadRecovery(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  for (const empty of [true, false]) {
    const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh,
      viewport: zh ? { width: 392, height: 810 } : { width: 1280, height: 820 } });
    const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true },
      roleModels: { defaultModel: 'fixture/model' } });
    const project = { id: 'qa-read-project', name: 'Synthetic read project', repoPath: '/synthetic/read-project',
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
    const task = (id, title) => ({ id, title, projectId: project.id, model: 'fixture/model', status: 'idle',
      pinned: false, archived: false, nodeCount: 0, hasGraph: false, createdAt: 2, updatedAt: 2 });
    const a = task('qa-read-a', 'Read fixture Alpha'), b = task('qa-read-b', 'Read fixture Beta');
    const confirmed = { messages: [{ id: 'qa-read-message', taskId: a.id, role: 'assistant', content: 'Confirmed synthetic history',
      attachments: [], actionCards: [], toolSteps: [], createdAt: 2 }], chatRevision: 1 };
    const writes = [], errors = [], sockets = [], listCalls = [], detailCalls = [];
    let listMode = empty ? 'empty' : 'error', aMode = 'error', bMode = 'ready';
    let heldList = Promise.withResolvers(), heldA = Promise.withResolvers(), heldB = Promise.withResolvers();
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/ws', socket => { sockets.push(socket); socket.onMessage(() => {}); });
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() !== 'GET') {
        writes.push({ path, method: req.method() });
        return route.fulfill({ status: 409, json: { error: 'All writes intercepted before dispatch' } });
      }
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [ProviderConfigSchema.parse({
        id: 'fixture', name: 'Fixture', enabled: true, endpoints: { chat: 'http://127.0.0.1:1/unused' },
        models: [{ id: 'model', displayName: 'Synthetic model', source: 'manual', picked: true }],
      })] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
      if (path === '/api/tasks') {
        const mode = listMode; listCalls.push(mode);
        if (mode === 'held') await heldList.promise;
        if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Synthetic list failure' } });
        return route.fulfill({ json: { tasks: mode === 'empty' ? [] : [a, b] } });
      }
      if (path === '/api/tasks/' + a.id || path === '/api/tasks/' + b.id) {
        const current = path.endsWith(a.id) ? a : b, mode = current === a ? aMode : bMode;
        detailCalls.push({ id: current.id, mode });
        if (mode === 'held') await heldA.promise;
        if (mode === 'held-error') { await heldB.promise; return route.fulfill({ status: 503, json: {} }); }
        if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Synthetic detail failure' } });
        return route.fulfill({ json: { task: current, project, graph: null, runs: {},
          messages: current === a ? confirmed.messages : [], chatRevision: current === a ? 1 : 0 } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    const activate = control => zh ? control.tap() : control.click();
    const sidebar = page.locator('#workbench-sidebar'), main = page.locator('main');
    const noTasks = sidebar.getByText(zh ? '暂无任务' : 'No tasks', { exact: true });
    const listError = zh ? '无法加载任务列表。' : 'Could not load tasks.';
    const refreshListError = zh ? '无法刷新任务，正在显示上次确认的任务列表。' : 'Could not refresh tasks. Showing the last confirmed list.';
    const retryList = zh ? '重试任务列表' : 'Retry task list';
    const detailError = zh ? '无法加载当前任务。' : 'Could not load this task.';
    const refreshDetailError = zh ? '无法刷新当前任务，已保留上次确认的内容。' : 'Could not refresh this task. The last confirmed content is retained.';
    const retryDetail = zh ? '重试当前任务' : 'Retry this task';
    const status = (scope, value) => scope.getByRole('status').filter({ hasText: value });
    const alert = (scope, value) => scope.getByRole('alert').filter({ hasText: value });
    const pending = (path, mode) => page.waitForRequest(req => new URL(req.url()).pathname === path && mode());
    const detailResponse = (id, code) => page.waitForResponse(res => new URL(res.url()).pathname === '/api/tasks/' + id && res.status() === code);
    const draft = main.locator('textarea:visible');

    try {
      await page.goto(url);
      await page.getByPlaceholder(zh ? /^描述目标/ : /^Describe your goal/).waitFor();
      const expand = button(page, zh ? '展开侧边栏' : 'Expand sidebar');
      if (await expand.isVisible()) await activate(expand);
      const projectRow = button(sidebar, project.name);
      await projectRow.waitFor();
      if (await projectRow.getAttribute('aria-expanded') !== 'true') await activate(projectRow);
      if (empty) {
        await noTasks.waitFor();
        assert.equal(await alert(sidebar, listError).count(), 0);
        assert.deepEqual(writes, []); assert.deepEqual(errors, []);
        continue;
      }
      await alert(sidebar, listError).waitFor();
      assert.equal(await noTasks.count(), 0, 'a failed list must not appear empty');
      await activate(button(sidebar, zh ? '随处搜索' : 'Search Everywhere'));
      const search = page.getByRole('dialog', { name: zh ? '随处搜索' : 'Search Everywhere', exact: true });
      const query = search.getByRole('combobox');
      await query.fill('Read fixture Alpha');
      await alert(search, listError).waitFor();
      assert.equal(await search.getByRole('option').count(), 0);
      assert.equal(await search.getByText(zh ? '无匹配项' : 'No results found', { exact: true }).count(), 0);
      listMode = 'held';
      const listRequest = pending('/api/tasks', () => listMode === 'held');
      await activate(button(search, retryList));
      await listRequest;
      await status(search, zh ? '正在加载任务' : 'Loading tasks').waitFor();
      assert.equal(await button(search, retryList).count(), 0);
      await page.keyboard.press('Escape');
      await search.waitFor({ state: 'hidden' });
      assert.equal(await noTasks.count(), 0);
      heldList.resolve(); listMode = 'ready';
      const rowA = button(sidebar, a.title), rowB = button(sidebar, b.title);
      await rowA.waitFor(); await rowB.waitFor();
      assert.equal(listCalls.filter(mode => mode === 'held').length, 1, 'one shared initial retry');

      const failedA = detailResponse(a.id, 503);
      await activate(rowA); await failedA;
      await alert(main, detailError).waitFor();
      assert.equal(await draft.count(), 0, 'failed detail is not a normal composer');
      aMode = 'held';
      const retryResponse = detailResponse(a.id, 200);
      const retryRequest = pending('/api/tasks/' + a.id, () => aMode === 'held');
      await activate(button(main, retryDetail)); await retryRequest;
      await status(main, zh ? '正在加载任务' : 'Loading task').waitFor();
      assert.equal(await draft.count(), 0);
      assert.equal(await button(main, retryDetail).count(), 0);
      heldA.resolve(); aMode = 'ready';
      await retryResponse;
      await main.getByText(confirmed.messages[0].content, { exact: true }).waitFor();
      await draft.waitFor();
      await draft.fill('Keep this confirmed task draft');
      await draft.press('ControlOrMeta+Home'); await page.keyboard.down('Shift'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift');
      const original = await draft.elementHandle();
      const selection = await original.evaluate(el => [el.selectionStart, el.selectionEnd]);
      assert.deepEqual(selection, [0, 1]);
      assert(sockets.length, 'synthetic local socket did not open');

      listMode = 'error'; aMode = 'error';
      const listFailed = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tasks' && res.status() === 503);
      const detailFailed = detailResponse(a.id, 503);
      await sockets.at(-1).close({ code: 1001, reason: 'Synthetic disconnect' });
      await Promise.all([listFailed, detailFailed]);
      await alert(sidebar, refreshListError).waitFor();
      await alert(page, refreshDetailError).waitFor();
      assert(await rowA.isVisible() && await rowB.isVisible(), 'refresh erased the confirmed list');
      assert.equal(await original.evaluate(el => el.isConnected && el.value), 'Keep this confirmed task draft');
      assert.deepEqual(await original.evaluate(el => [el.selectionStart, el.selectionEnd]), selection);
      assert(await original.evaluate(el => document.activeElement === el), 'background error stole draft focus');
      assert(await main.getByText(confirmed.messages[0].content, { exact: true }).isVisible());

      heldList = Promise.withResolvers(); listMode = 'held';
      const nextList = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tasks' && res.status() === 200);
      await activate(button(sidebar, retryList));
      await status(sidebar, zh ? '正在刷新任务' : 'Refreshing tasks').waitFor();
      assert(await rowA.isVisible() && await rowB.isVisible());
      heldList.resolve(); listMode = 'ready';
      await nextList; await alert(sidebar, refreshListError).waitFor({ state: 'hidden' });

      heldA = Promise.withResolvers(); aMode = 'held';
      const nextA = detailResponse(a.id, 200);
      await activate(button(page, retryDetail));
      await status(page, zh ? '正在刷新当前任务' : 'Refreshing this task').waitFor();
      assert.equal(await original.evaluate(el => el.isConnected && el.value), 'Keep this confirmed task draft');
      heldA.resolve(); aMode = 'ready'; await nextA;
      await alert(page, refreshDetailError).waitFor({ state:'hidden' });
      assert.equal(await original.evaluate(el => el.isConnected && el.value), 'Keep this confirmed task draft');
      assert.deepEqual(await original.evaluate(el => [el.selectionStart, el.selectionEnd]), selection);

      bMode = 'held-error';
      const bRequest = pending('/api/tasks/' + b.id, () => bMode === 'held-error');
      const badB = detailResponse(b.id, 503);
      await activate(rowB); await bRequest;
      await status(main, zh ? '正在加载任务' : 'Loading task').waitFor();
      const returnedA = detailResponse(a.id, 200);
      await activate(rowA); await returnedA;
      await draft.waitFor();
      assert.equal(await draft.inputValue(), 'Keep this confirmed task draft');
      heldB.resolve(); await badB;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      assert.equal(await alert(main, detailError).count(), 0, 'stale task failure escaped into current task');
      assert.equal(await alert(page, refreshDetailError).count(), 0);
      assert.equal(await draft.inputValue(), 'Keep this confirmed task draft');
      assert.deepEqual(writes, []); assert.deepEqual(errors, []);
      console.log('Task read recovery', locale, JSON.stringify({ listCalls, detailCalls, preserved: true, writes: 0 }));
    } finally {
      heldList.resolve(); heldA.resolve(); heldB.resolve();
      await page.close();
    }
  }
}
