import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';

const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });

/** The two real task-action sources share one dialog/menu/lease. The Sidebar
 * deliberately shows only six recent rows, so Search must lead to the same
 * actions for a task outside that compact collection or assigned to no project. */
export async function exerciseTaskActions(browser, { url, projectRoot }, locale) {
  const zh = locale === 'zh-CN', l = (en, cn) => zh ? cn : en;
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 } });
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true },
    keymap: { version: 1, user: [
      { op: 'bind', binding: { id: 'toggleSidebar', commandId: 'toggleSidebar', scope: 'global', combo: 'Mod+B', allowWhileTyping: true, allowWithModal: true } },
      { op: 'bind', binding: { id: 'searchEverywhere', commandId: 'searchEverywhere', scope: 'global', combo: 'F8', allowWhileTyping: true, allowWithModal: true } },
    ] } });
  const project = (id, name, repoPath) => ProjectSchema.parse({ id, name, repoPath, createdAt: 100, updatedAt: 101 });
  const unassigned = l('Unassigned', '未归类');
  const projects = [
    project('P', 'Sandbox project', projectRoot + '/sandbox'),
    project('Q', 'Second project', projectRoot + '/second'),
    project('R', unassigned, projectRoot + '/actual-project'),
    project('E', 'Atlas', projectRoot + '/east/app'),
    project('W', 'Atlas', projectRoot + '/west/app'),
  ];
  const title = index => 'Sample task ' + index;
  let tasks = Array.from({ length: 8 }, (_, index) => TaskSummarySchema.parse({
    id: 'T' + (index + 1), projectId: 'P', title: title(index + 1), status: 'idle',
    createdAt: 1000 + index, updatedAt: 2000 - index,
  }));
  const task = index => tasks.find(t => t.id === 'T' + index);
  const writes = [], unexpected = [], errors = [], reads = [], sockets = [], held = new Set();
  let tick = 4000, planned;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws', socket => { sockets.push(socket); socket.onMessage(() => {}); });
  await page.route('**/api/**', async route => {
    const request = route.request(), address = new URL(request.url()), path = address.pathname, method = request.method();
    const target = tasks.find(t => path === '/api/tasks/' + t.id);
    if (method === 'PATCH' && target) {
      const patch = request.postDataJSON(), opening = { ...target }, plan = planned;
      planned = undefined;
      writes.push({ method, path, patch, createdAt: opening.createdAt });
      if (!plan || path !== plan.path || JSON.stringify(patch) !== JSON.stringify(plan.patch)) {
        unexpected.push({ method, path, patch });
        return route.fulfill({ status: 409, json: { error: 'Synthetic gate only permits an explicitly planned exact write' } });
      }
      plan.arrived.resolve();
      if (plan.gate) await plan.gate.promise;
      if (plan.status !== 200) return route.fulfill({ status: plan.status, json: { error: 'Synthetic rejection' } });
      const receipt = { ...opening, ...patch, updatedAt: ++tick };
      tasks = tasks.map(t => t.id === opening.id && t.createdAt === opening.createdAt ? receipt : t);
      return route.fulfill({ json: { task: receipt } });
    }
    if (method !== 'GET') {
      unexpected.push({ method, path });
      return route.fulfill({ status: 409, json: { error: 'No real mutation or provider/tool execution in this fixture' } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings } });
    if (path === '/api/projects') return route.fulfill({ json: { projects } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: tasks.filter(t => t.archived === address.searchParams.has('archived'))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt) } });
    const projectTarget = projects.find(p => path === '/api/projects/' + p.id);
    if (projectTarget) return route.fulfill({ json: { project: projectTarget } });
    if (target) {
      reads.push(target.id);
      return route.fulfill({ json: { task: target, project: projects.find(p => p.id === target.projectId) ?? null, graph: null,
        messages: [], runs: {}, chatRevision: 0, chatActivity: { taskId: target.id, taskCreatedAt: target.createdAt,
          epoch: 'a'.repeat(32), revision: 0, turn: null, endedTurnId: null } } });
    }
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
    return route.fulfill({ status: 404, json: {} });
  });

  const sidebar = page.locator('#workbench-sidebar'), header = page.locator('.orkeva-titlebar');
  const row = index => button(sidebar, title(index));
  const menu = page.getByRole('menu'), move = page.getByRole('dialog', { name: l('Move to project', '移至项目'), exact: true });
  const deletion = page.getByRole('dialog', { name: l('Delete this task?', '删除此任务？'), exact: true });
  const collapse = button(sidebar, l('Collapse sidebar', '收起侧边栏')), expand = button(page, l('Expand sidebar', '展开侧边栏'));
  const actionName = name => l('Active task actions: ', '当前任务操作：') + name;
  const headerAction = name => button(header, actionName(name));
  const pointer = async target => {
    await target.scrollIntoViewIfNeeded();
    assert((await hitSamples(target)).center, 'actual pointer target is covered: ' + target);
    await (zh ? target.tap() : target.click());
  };
  const sidebarOpen = async () => {
    if (!await sidebar.isVisible()) { await page.keyboard.press('Control+b'); await sidebar.waitFor(); }
  };
  const navigate = async index => {
    await page.keyboard.press('F8');
    const palette = page.getByRole('dialog', { name: l('Search Everywhere', '随处搜索'), exact: true });
    const input = palette.getByRole('combobox'); await input.waitFor(); await input.fill(title(index));
    const option = palette.getByRole('option').filter({ hasText: title(index) }); await option.waitFor();
    assert.equal(await palette.getByRole('option').count(), 1);
    await page.keyboard.press('ArrowDown');
    assert((await input.evaluate(el => document.getElementById(el.getAttribute('aria-activedescendant'))?.textContent)).includes(title(index)));
    await page.keyboard.press('Enter');
    await palette.waitFor({ state: 'hidden' });
    await button(header, l('Rename: ', '重命名: ') + title(index)).waitFor();
    await page.locator('main textarea').waitFor();
  };
  const openRowMenu = async (index, keyboard = false) => {
    const target = row(index);
    if (keyboard) { await target.focus(); await page.keyboard.press('Shift+F10'); }
    else {
      if (!zh) await target.hover();
      await pointer(target.locator('xpath=ancestor::*[contains(@class,"orkeva-sidebar-task-row")][1]')
        .getByRole('button', { name: new RegExp('^' + l('Task actions: ', '任务操作：') + title(index)) }));
    }
    await menu.waitFor(); assert.equal(await menu.count(), 1);
  };
  const openHeaderMenu = async (name, keyboard = false) => {
    const target = headerAction(name);
    if (keyboard) { await target.focus(); await page.keyboard.press('Enter'); }
    else await pointer(target);
    await menu.waitFor(); assert.equal(await menu.count(), 1);
    assert.equal(await target.getAttribute('aria-expanded'), 'true');
    assert.equal(await target.getAttribute('aria-controls'), await menu.getAttribute('id'));
  };
  const choose = async name => {
    const item = menu.getByRole('menuitem', { name, exact: true });
    await item.waitFor();
    const handle = await item.elementHandle();
    await page.keyboard.press('Home');
    for (let attempt = 0; attempt < 10; attempt++) {
      if (await handle.evaluate(el => el === document.activeElement)) {
        assert(!await item.isDisabled()); await page.keyboard.press('Enter'); return;
      }
      await page.keyboard.press('ArrowDown');
    }
    throw new Error('Could not reach real task menu item: ' + name);
  };
  const askMove = async () => { await choose(l('Move to project', '移至项目')); await move.waitFor(); };
  const issue = (index, patch, { status = 200, pending = false } = {}) => {
    assert(!planned, 'previous planned operation did not reach the server');
    const path = '/api/tasks/T' + index;
    const gate = pending ? Promise.withResolvers() : undefined;
    if (gate) held.add(gate);
    const arrived = Promise.withResolvers();
    planned = { path, patch, status, gate, arrived };
    const response = page.waitForResponse(r => r.request().method() === 'PATCH' &&
      new URL(r.url()).pathname === path && r.status() === status);
    return { arrived: arrived.promise, done: async () => {
      if (gate) { gate.resolve(); held.delete(gate); }
      await response; await paint(page);
    } };
  };
  const relocate = async (index, label, destination) => {
    await askMove();
    const operation = issue(index, { projectId: destination });
    await pointer(button(move, label)); await move.waitFor({ state: 'hidden' });
    await operation.arrived; await operation.done();
    assert.equal(task(index).projectId, destination);
  };
  const hideOwned = async portal => {
    const old = await portal.elementHandle();
    assert(await old.evaluate(el => el.contains(document.activeElement)), 'fixture did not own the portal keyboard focus');
    await page.keyboard.press('Control+b');
    await sidebar.waitFor({ state: 'hidden' }); await page.waitForFunction(el => !el.isConnected, old);
    await focused(page, expand);
    assert(await sidebar.evaluate(el => el.hidden && el.inert && el.getAttribute('aria-hidden') === 'true' && !el.getClientRects().length));
    await page.keyboard.press('Tab');
    assert(await sidebar.evaluate(el => !el.contains(document.activeElement)));
    await expand.focus(); await page.keyboard.press('Control+b'); await sidebar.waitFor(); await focused(page, collapse);
  };
  const keepTitlebar = async portal => {
    const old = await portal.elementHandle(), active = await page.evaluateHandle(() => document.activeElement);
    assert(await old.evaluate((el, focusedElement) => el.contains(focusedElement), active));
    await page.keyboard.press('Control+b'); await sidebar.waitFor({ state: 'hidden' });
    await paint(page);
    assert(await portal.evaluate((el, original) => el === original, old), 'Sidebar hide destroyed a TitleBar-origin portal');
    assert(await active.evaluate(el => document.activeElement === el), 'TitleBar-origin focus was stolen by Sidebar hide');
    await page.keyboard.press('Escape'); await portal.waitFor({ state: 'hidden' });
    await focused(page, headerAction(title(1)));
    await sidebarOpen(); await focused(page, headerAction(title(1)));
  };

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await pointer(button(sidebar, 'Sandbox project'));
    await pointer(row(1)); await headerAction(title(1)).waitFor();
    // Source: Sidebar. Request null, not the real project named Unassigned.
    await openRowMenu(1);
    await relocate(1, unassigned, null);
    await row(1).waitFor({ state: 'detached' });
    await navigate(1);
    assert.equal(await headerAction(title(1)).count(), 1);
    // Source: active title. A real named project and the null destination are
    // distinguishable, plus equal project titles use actual shared path context.
    await openHeaderMenu(title(1)); await askMove();
    assert.equal(await button(move, unassigned).count(), 1);
    assert.equal(await button(move, unassigned).getAttribute('aria-pressed'), 'true');
    const actualUnassigned = l('Unassigned (project 3)', '未归类（项目 3）');
    assert.equal(await button(move, actualUnassigned).count(), 1);
    assert.equal(await button(move, actualUnassigned).getAttribute('aria-pressed'), 'false');
    for (const name of ['Atlas · east/app', 'Atlas · west/app']) assert.equal(await button(move, name).count(), 1);
    // Already in null: explicit no-op, never a second PATCH.
    await pointer(button(move, unassigned)); await move.waitFor({ state: 'hidden' }); await paint(page);
    assert.equal(writes.length, 1);
    await openHeaderMenu(title(1)); await relocate(1, actualUnassigned, 'R');
    await openHeaderMenu(title(1)); await relocate(1, 'Atlas · west/app', 'W');
    await openHeaderMenu(title(1)); await relocate(1, 'Second project', 'Q');
    assert.equal(writes.length, 4);

    // A task outside the compact six must expose the same menu without
    // adding a separate task list or a different set of action handlers.
    await sidebarOpen(); await navigate(8);
    assert.equal(await row(8).count(), 0);
    await openHeaderMenu(title(8), true);
    const pin = issue(8, { pinned: true }); await choose(l('Pin', '置顶')); await pin.arrived; await pin.done();
    assert(task(8).pinned);
    await openHeaderMenu(title(8)); const unpin = issue(8, { pinned: false });
    await choose(l('Unpin', '取消置顶')); await unpin.arrived; await unpin.done();
    assert(!task(8).pinned);
    assert.equal(writes.length, 6);

    // Same actual source semantics for all three transient Sidebar overlays.
    await navigate(1); await sidebarOpen();
    const projectQ = button(sidebar, 'Second project');
    if (await projectQ.getAttribute('aria-expanded') === 'false') await pointer(projectQ);
    await row(1).waitFor();
    await openRowMenu(1, true); await hideOwned(menu);
    await openRowMenu(1, true); await askMove(); await hideOwned(move);
    await openRowMenu(1, true); await choose(l('Delete', '删除')); await deletion.waitFor(); await hideOwned(deletion);
    assert.equal(await projectQ.getAttribute('aria-expanded'), 'true', 'provider overlay hide reset the project');
    assert.equal(writes.length, 6, 'retiring unsubmitted Sidebar actions attempted a write');
    await openHeaderMenu(title(1)); await keepTitlebar(menu);
    await openHeaderMenu(title(1)); await askMove(); await keepTitlebar(move);
    await openHeaderMenu(title(1)); await choose(l('Delete', '删除')); await deletion.waitFor(); await keepTitlebar(deletion);
    assert.equal(writes.length, 6, 'canceling title actions attempted a write');

    // One pending exact record lease across BOTH entry points.
    await openHeaderMenu(title(1));
    const delayedPin = issue(1, { pinned: true }, { pending: true });
    await choose(l('Pin', '置顶')); await delayedPin.arrived;
    await openRowMenu(1, true);
    for (const label of [l('Pin','置顶'),l('Move to project','移至项目'),l('Archive','归档'),l('Delete','删除')]) {
      assert(await menu.getByRole('menuitem',{name:label,exact:true}).isDisabled(), 'pending task action is not shared across entry points');
    }
    await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); await focused(page, row(1));
    await navigate(2);
    const draft = page.locator('main textarea').first(); await draft.fill('Independent draft B');
    await draft.evaluate(el => el.setSelectionRange(2, 7)); await focused(page, draft);
    await delayedPin.done(); await focused(page, draft);
    assert.deepEqual(await draft.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), ['Independent draft B', 2, 7]);
    assert(task(1).pinned); assert.equal(writes.length, 7);

    // Failed archive does not navigate away. Accepted archive exits only its
    // own current task, and the now archived task is absent from Search.
    await navigate(8); await openHeaderMenu(title(8));
    const rejected = issue(8, { archived: true }, { status: 503 }); await choose(l('Archive','归档'));
    await rejected.arrived; await rejected.done();
    assert(!task(8).archived); await headerAction(title(8)).waitFor();
    await openHeaderMenu(title(8)); const archived = issue(8, { archived: true });
    await choose(l('Archive','归档')); await archived.arrived; await archived.done();
    await header.waitFor({ state: 'detached' }); assert(task(8).archived);
    await page.keyboard.press('F8');
    const search = page.getByRole('dialog', { name: l('Search Everywhere', '随处搜索'), exact: true });
    await search.getByRole('combobox').fill(title(8)); await paint(page);
    assert.equal(await search.getByRole('option').count(), 0);
    await page.keyboard.press('Escape'); await search.waitFor({ state: 'hidden' });

    await navigate(3); await openHeaderMenu(title(3));
    const lateArchive = issue(3, { archived: true }, { pending: true }); await choose(l('Archive','归档')); await lateArchive.arrived;
    await navigate(4); const laterDraft = page.locator('main textarea').first();
    await laterDraft.fill('Task four independent draft'); await laterDraft.evaluate(el => el.setSelectionRange(1, 4));
    await lateArchive.done(); await headerAction(title(4)).waitFor(); await focused(page, laterDraft);
    assert.deepEqual(await laterDraft.evaluate(el => [el.value,el.selectionStart,el.selectionEnd]), ['Task four independent draft',1,4]);
    assert(task(3).archived); assert.equal(writes.length, 10);

    // A Delete confirmation never grants authority over a replacement with
    // the same id. This is a real scoped WS receipt, not a store/test hook.
    await navigate(2); await openHeaderMenu(title(2)); await choose(l('Delete','删除')); await deletion.waitFor();
    const oldDialog = await deletion.elementHandle();
    const replacement = { ...task(2), createdAt: 99999, updatedAt: 100000, title: 'Replacement task' };
    tasks = tasks.map(t => t.id === replacement.id ? replacement : t);
    assert(sockets.length);
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'task.updated', timestamp: replacement.updatedAt, task: replacement }));
    await headerAction(replacement.title).waitFor();
    await page.waitForFunction(el => !el.isConnected, oldDialog);
    assert.equal(writes.length, 10);

    // Preserve the original Sidebar Move unavailable receipt on replacement,
    // without retaining a single actionable destination or a stale authority.
    await sidebarOpen(); await openRowMenu(5, true); await askMove();
    const oldMove = await move.elementHandle();
    await button(move, 'Sandbox project').focus();
    const replacementMove = { ...task(5), createdAt: 99998, updatedAt: 99999, title: 'Replacement move task' };
    tasks = tasks.map(t => t.id === replacementMove.id ? replacementMove : t);
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'task.updated', timestamp: replacementMove.updatedAt, task: replacementMove }));
    await move.getByRole('alert').waitFor();
    assert(await move.evaluate((el, previous) => el === previous, oldMove), 'replacement discarded the move-unavailable explanation');
    assert.equal(await move.getByRole('alert').innerText(), l('This task is no longer available. The move could not be confirmed.', '该任务已不可用，未能确认任务移动。'));
    assert.equal(await move.getByRole('button').count(), 1, 'unavailable Move retained an actionable destination');
    await focused(page, move.locator('[data-dialog-initial-focus]'));
    await page.keyboard.press('Enter'); await paint(page); assert.equal(writes.length, 10);
    await pointer(button(move, l('Close', '关闭'))); await move.waitFor({ state: 'detached' });
    await focused(page, button(sidebar, l('New task', '新建任务')));
    assert.equal(writes.length, 10);
    assert.deepEqual(writes.map(({path,patch}) => [path,patch]), [
      ['/api/tasks/T1',{projectId:null}], ['/api/tasks/T1',{projectId:'R'}], ['/api/tasks/T1',{projectId:'W'}], ['/api/tasks/T1',{projectId:'Q'}],
      ['/api/tasks/T8',{pinned:true}], ['/api/tasks/T8',{pinned:false}], ['/api/tasks/T1',{pinned:true}],
      ['/api/tasks/T8',{archived:true}], ['/api/tasks/T8',{archived:true}], ['/api/tasks/T3',{archived:true}],
    ]);
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log('Shared task actions', locale, 'moves exact null/reserved/same-name projects, active task outside compact list, both source focus/lease, archive rejection/late receipt and replacement retirement', JSON.stringify({writes,reads}));
  } finally {
    for (const gate of held) gate.resolve();
    await page.close();
  }
}
