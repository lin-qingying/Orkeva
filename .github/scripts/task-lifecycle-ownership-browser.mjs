import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const hold = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function exerciseTaskLifecycleOwnership(browser, { url, projectRoot }, locale = 'en-US', scenario = 'archive') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: zh ? { width: 392, height: 735 } : { width: 1280, height: 820 }, hasTouch: zh });
  const release = deferred(), requests = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const now = Date.now();
  let stamp = now;
  let projects = ['A', 'B'].map(id => ({ id: 'qa-lifecycle-project-' + id, name: 'QA lifecycle Project ' + id,
    repoPath: projectRoot, description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [],
    createdAt: now, updatedAt: now }));
  let tasks = ['A', 'B'].map((id, i) => ({ id: 'qa-lifecycle-task-' + id, projectId: projects[i].id,
    title: 'QA lifecycle Task ' + id, status: 'idle', archived: false, pinned: false, model: '',
    nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now + i }));
  const [a, b] = tasks, [pa, pb] = projects;
  const routeA = '/api/tasks/' + a.id, projectA = '/api/projects/' + pa.id;
  let activeWrites = 0, concurrentWrites = 0;
  const sidebar = page.locator('#workbench-sidebar'), header = page.locator('header');
  const open = async task => {
    const row = btn(sidebar, task.title);
    if (!(await row.isVisible())) {
      const collapsed = btn(page, zh ? '展开侧边栏' : 'Expand sidebar');
      if (await collapsed.isVisible()) await collapsed.click();
      if (!(await row.isVisible())) await btn(sidebar, tasks.find(t => t.id === task.id)?.projectId === pa.id ? pa.name : pb.name).click();
    }
    await row.click();
    await btn(header, (zh ? '重命名' : 'Rename') + ': ' + task.title).waitFor();
  };
  const draft = () => page.getByPlaceholder(zh ? /^继续对话/ : /^Reply, /);
  try {
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'GET') {
        if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
          appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
        if (path === '/api/projects') return route.fulfill({ json: { projects } });
        if (path === '/api/tasks') return route.fulfill({ json: { tasks: tasks.filter(task => !task.archived) } });
        const task = tasks.find(task => path === '/api/tasks/' + task.id);
        if (task) return route.fulfill({ json: { task, project: projects.find(p => p.id === task.projectId) ?? null,
          graph: null, messages: [{ id: 'qa-lifecycle-message-' + task.id, taskId: task.id, role: 'assistant',
            content: 'Synthetic history ' + task.id, toolSteps: [], attachments: [], actionCards: [], eventKind: 'message', createdAt: now }], chatRevision: 1, runs: {} } });
        return route.continue();
      }
      if (path === routeA && req.method() === 'PATCH' && ['archive', 'rename', 'rename-retry'].includes(scenario)) {
        const patch = req.postDataJSON();
        assert(scenario === 'archive' ? patch.archived === true : typeof patch.title === 'string');
        requests.push(patch);
        if (scenario === 'rename-retry' && requests.length === 1) {
          return route.fulfill({ status: 503, json: { error: 'Synthetic rename failure' } });
        }
        activeWrites++; concurrentWrites = Math.max(concurrentWrites, activeWrites);
        const task = { ...tasks.find(task => task.id === a.id), ...patch, updatedAt: ++stamp };
        // Apply on request arrival, keep the first successful response delayed.
        tasks = tasks.map(t => t.id === task.id ? task : t);
        if (scenario !== 'rename-retry' && (requests.length === 1 || scenario === 'archive')) await release.promise;
        activeWrites--;
        return route.fulfill({ json: { task } });
      }
      if (req.method() === 'DELETE' && ((scenario === 'delete' && path === routeA) || (scenario === 'remove-project' && path === projectA))) {
        requests.push({ path });
        await release.promise;
        if (scenario === 'delete') tasks = tasks.filter(task => task.id !== a.id);
        else {
          projects = projects.filter(p => p.id !== pa.id);
          // Real project deletion uses the FK's SET NULL for graphless tasks.
          tasks = tasks.map(task => task.projectId === pa.id ? { ...task, projectId: null } : task);
        }
        return route.fulfill({ json: { ok: true } });
      }
      requests.push({ unexpected: req.method() + ' ' + path });
      return route.fulfill({ status: 409, json: { error: 'Unexpected local QA write; no real effects' } });
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await open(a);
    if (scenario === 'rename-retry') {
      const label = (zh ? '重命名' : 'Rename') + ': ' + a.title;
      const name = btn(header, label);
      await name.click();
      const field = header.getByRole('textbox', { name: label });
      const desired = 'Retain rejected title text';
      await field.fill(desired);
      const first = page.waitForResponse(r => new URL(r.url()).pathname === routeA && r.request().method() === 'PATCH');
      await field.press('Enter');
      assert.equal((await first).status(), 503);
      // The shared inline editor remains visible and linked to the scoped
      // failure; a rejected rename is never implicitly dismissed.
      await header.getByRole('alert').waitFor();
      assert.equal(await field.getAttribute('aria-invalid'), 'true');
      assert.equal(await field.inputValue(), desired, 'rejected rename draft disappeared before explicit retry');
      assert.equal(requests.length, 1);
      const ack = page.waitForResponse(r => new URL(r.url()).pathname === routeA && r.request().method() === 'PATCH');
      await field.press('Enter');
      assert((await ack).ok());
      await btn(header, (zh ? '重命名' : 'Rename') + ': ' + desired).waitFor();
      assert(await btn(sidebar, desired).isVisible());
      assert.deepEqual(requests, [{title:desired},{title:desired}]);
    } else if (scenario === 'rename') {
      const rename = (zh ? '重命名' : 'Rename') + ': ' + a.title;
      const titleBarRename = btn(header, rename);
      await titleBarRename.click();
      const titleField = header.getByRole('textbox', { name: rename });
      await titleField.fill('First rename');
      const first = page.waitForRequest(r => new URL(r.url()).pathname === routeA && r.method() === 'PATCH');
      void first.catch(() => {});
      await titleField.press('Enter');
      await first;
      const row = btn(sidebar, a.title);
      // The sidebar can enter its own rename while the TitleBar write is pending.
      await row.click({ button: 'right' });
      const menu = page.getByRole('menu');
      await menu.getByRole('menuitem', { name: zh ? '重命名' : 'Rename', exact: true }).click();
      const field = sidebar.getByRole('textbox', { name: rename });
      await field.fill('Second rename');
      const firstReceipt = page.waitForResponse(r => new URL(r.url()).pathname === routeA && r.request().method() === 'PATCH' && r.request().postDataJSON()?.title === 'First rename');
      void firstReceipt.catch(() => {});
      const secondReceipt = page.waitForResponse(r => new URL(r.url()).pathname === routeA && r.request().method() === 'PATCH' && r.request().postDataJSON()?.title === 'Second rename');
      void secondReceipt.catch(() => {});
      await field.press('Enter');
      await hold(200);
      release.resolve();
      // Await both actual responses (serial or concurrent).
      await Promise.all([firstReceipt, secondReceipt]);
      await hold(250);
      const finalTitle = await header.locator('.orkeva-titlebar-task-slot').innerText();
      assert.equal(finalTitle, 'Second rename', 'TitleBar displayed stale title after both valid ACKs');
      assert(await btn(sidebar, 'Second rename').isVisible(), 'late earlier response restored old title');
      assert.deepEqual(requests, [{ title: 'First rename' }, { title: 'Second rename' }]);
      assert.equal(concurrentWrites, 1, 'task writes must preserve user submission order');
    } else {
      const first = page.waitForRequest(r => (new URL(r.url()).pathname === routeA || new URL(r.url()).pathname === projectA) && r.method() !== 'GET');
      void first.catch(() => {});
      if (scenario === 'archive') {
        await btn(sidebar, a.title).hover();
        const archive = btn(sidebar, (zh ? '归档任务：' : 'Archive task: ') + a.title + ' · ' + pa.name);
        // Trusted rapid repeated activation while the first patch is deliberately held.
        await archive.dblclick();
      } else {
        const owner = scenario === 'delete' ? btn(sidebar, a.title) : btn(sidebar, pa.name);
        await owner.click({ button: 'right' });
        await page.getByRole('menu').getByRole('menuitem', { name: scenario === 'delete' ? zh ? '删除' : 'Delete' : zh ? '移除' : 'Remove', exact: true }).click();
        const confirm = page.getByRole('dialog', { name: scenario === 'delete' ? zh ? '删除此任务？' : 'Delete this task?' : zh ? '移除此项目？' : 'Remove this project?', exact: true });
        await btn(confirm, scenario === 'delete' ? zh ? '删除' : 'Delete' : zh ? '移除' : 'Remove').click();
      }
      await first;
      await open(b);
      await draft().fill('Unsent draft of task B');
      release.resolve();
      if (scenario === 'remove-project') await btn(sidebar, pa.name).waitFor({ state: 'hidden' });
      else await btn(sidebar, a.title).waitFor({ state: 'hidden' });
      await hold(200);
      assert(await btn(header, (zh ? '重命名' : 'Rename') + ': ' + b.title).isVisible(), 'late receipt replaced a different active task');
      assert.equal(await draft().inputValue(), 'Unsent draft of task B', 'late receipt lost another task draft');
      assert.equal(requests.length, 1, 'duplicate or unexpected task mutation');
    }
    assert.deepEqual(errors, []);
    console.log('Task lifecycle ' + scenario + ' ' + locale + ': protected actual task identity, no duplicate or unexpected writes');
  } finally { release.resolve(); await page.close(); }
}
