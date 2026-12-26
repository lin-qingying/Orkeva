import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

export async function exerciseSidebarRenameReceipts(browser, { url }, locale) {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 } });
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  let project = { id: 'rename-p', name: 'Same title', repoPath: '/synthetic', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
  let task = { id: 'rename-t', projectId: project.id, title: 'Same title', model: '', status: 'idle', pinned: false, archived: false,
    nodeCount: 0, hasGraph: false, createdAt: 1, updatedAt: 1 };
  const writes = [], errors = [];
  let mode = 'error', hold = null;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'PATCH' && ['/api/tasks/' + task.id, '/api/projects/' + project.id].includes(path)) {
      const currentMode = mode, patch = req.postDataJSON(); writes.push({ path, patch });
      if (currentMode === 'held-error') await hold.promise;
      if (currentMode !== 'ok') return route.fulfill({ status: 503, json: { error: 'synthetic rejection' } });
      if (path.endsWith(task.id)) {
        task = { ...task, ...patch, updatedAt: task.updatedAt + 1 };
        return route.fulfill({ json: { task } });
      }
      project = { ...project, ...patch, updatedAt: project.updatedAt + 1 };
      return route.fulfill({ json: { project } });
    }
    assert.equal(req.method(), 'GET', 'Unexpected write');
    if (path === '/api/settings') return route.fulfill({ json: { settings } });
    if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
    if (path === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph: null, runs: {}, messages: [], chatRevision: 0 } });
    return route.fulfill({ status: 404, json: {} });
  });
  const sidebar = page.locator('#workbench-sidebar');
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const activate = control => zh ? control.tap() : control.click();
  const row = kind => sidebar.locator('.orkeva-sidebar-' + kind + '-row');
  const rename = async kind => {
    const control = row(kind).getByRole('button', { name: kind === 'task' ? task.title : project.name, exact: true });
    if (zh) {
      const action = row(kind).getByRole('button', { name: kind === 'task' ? /^任务操作：/ : /^项目操作：/ });
      await action.tap();
    } else {
      await control.focus(); await page.keyboard.press('Shift+F10');
    }
    await activate(page.getByRole('menuitem', { name: zh ? '重命名' : 'Rename', exact: true }));
    const field = row(kind).getByRole('textbox'); await field.waitFor(); await focused(page, field);
    return { field, control };
  };

  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(url); await sidebar.waitFor();
    const header = button(row('project'), project.name);
    if (await header.getAttribute('aria-expanded') === 'false') await activate(header);
    for (const kind of ['task', 'project']) {
      mode = 'error';
      const { field, control } = await rename(kind);
      const imeDraft = 'IME candidate ' + kind;
      for (const key of ['Enter', 'Escape']) {
        const imeWrites = writes.length;
        await field.fill(imeDraft); await field.press('End');
        await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
        await page.keyboard.press(key);
        assert(await field.isVisible(), 'active IME key dismissed rename');
        assert.equal(writes.length, imeWrites);
        assert((await field.inputValue()).startsWith(key === 'Enter' ? imeDraft + '中' : imeDraft));
        await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      }
      const value = kind + ' unsaved ';
      await field.fill(value); await field.evaluate(el => el.setSelectionRange(2, 7));
      const before = writes.length;
      const failed = page.waitForResponse(res => res.request().method() === 'PATCH' && res.status() === 503);
      await field.press('Enter'); await failed;
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await field.count(), 1, '503 removed the inline editor; draft and focus lost');
      await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-invalid') === 'true',
        '.orkeva-sidebar-' + kind + '-row input', { timeout: 3000 });
      assert.equal(await field.inputValue(), value, '503 lost exact draft');
      assert.deepEqual(await field.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 2, 7]);
      assert.equal(writes.length, before + 1);
      await row(kind).getByRole('alert').waitFor();

      // Edit while a delayed explicit retry is in flight. Neither the failed
      // receipt nor an incidental blur may erase the later selection/draft.
      mode = 'held-error'; hold = Promise.withResolvers();
      const retrySent = page.waitForRequest(req => req.method() === 'PATCH');
      await activate(button(row(kind), zh ? '重试重命名' : 'Retry rename')); await retrySent;
      await field.fill(kind + ' newest draft');
      await field.evaluate(el => el.setSelectionRange(1, 4));
      const old = page.waitForResponse(res => res.request().method() === 'PATCH' && res.status() === 503);
      hold.resolve(); hold = null; await old;
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await field.inputValue(), kind + ' newest draft');
      assert.deepEqual(await field.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 1, 4]);
      mode = 'ok'; await field.press('Enter'); await field.waitFor({ state: 'hidden' });
      await button(row(kind), kind + ' newest draft').waitFor();
      assert.equal(writes.length, before + 3);
      assert.deepEqual(writes.at(-1).patch, { [kind === 'task' ? 'title' : 'name']: kind + ' newest draft' });

      const unchanged = await rename(kind);
      await unchanged.field.press('Enter'); await unchanged.field.waitFor({ state: 'hidden' });
      assert.equal(writes.length, before + 3, 'unchanged title was written');
      const again = await rename(kind);
      await again.field.fill('Cancelled name'); await again.field.press('Escape');
      await again.field.waitFor({ state: 'hidden' });
      assert.equal(writes.length, before + 3);
      assert.equal(await button(row(kind), kind + ' newest draft').count(), 1);
    }
    assert.deepEqual(errors, []);
    console.log('Sidebar acknowledged rename', locale, writes.length, 'intercepted writes; both rows preserve failed draft, selection, explicit retry and newer edits');
  } finally { hold?.resolve(); await cdp.detach(); await page.close(); }
}
