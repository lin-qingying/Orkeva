import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function exerciseSidebarVisibility(browser, { url }, locale) {
  const zh = locale === 'zh-CN', l = (en, cn) => zh ? cn : en;
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 } });
  const { settings: original } = await (await page.request.get(url + '/api/settings')).json();
  // This isolated receipt fixture exercises the default Toggle Sidebar
  // gesture, not the keymap imported by an earlier shared-server scenario.
  const { keybindings, keymap } = AppSettingsSchema.parse({});
  const settings = {
    ...original, locale, keybindings, keymap,
    appearance: { ...original.appearance, startupBehavior: 'new_task', reduceMotion: true },
  };
  const project = (id, name) => ({ id, name, repoPath: '/synthetic/' + id, description: '', instructions: '',
    pinnedFiles: [], detectedDocs: [], defaultModel: '', createdAt: 1, updatedAt: 1 });
  const task = (id, projectId, title) => ({ id, projectId, title, model: '', status: 'idle', pinned: false, archived: false,
    nodeCount: 0, hasGraph: false, createdAt: 1, updatedAt: 1 });
  let projects = [project('alpha', 'Alpha'), project('beta', 'Beta'),
    ...Array.from({ length: 30 }, (_, index) => project('fixture-' + index, 'Fixture project ' + (index + 1)))];
  let tasks = [task('notebook', 'alpha', 'Notebook'), task('ledger', 'beta', 'Ledger')];
  const writes = [], errors = [], unexpected = [], sockets = [], held = new Set();
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', socket => { sockets.push(socket); });
  let nextReceipt = { mode: 'reject' };
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
    const pi = projects.findIndex(p => path === '/api/projects/' + p.id);
    const ti = tasks.findIndex(t => path === '/api/tasks/' + t.id);
    if (method === 'PATCH' && (pi >= 0 || ti >= 0)) {
      const kind = pi >= 0 ? 'project' : 'task', opening = pi >= 0 ? projects[pi] : tasks[ti];
      const patch = request.postDataJSON(), receipt = nextReceipt;
      writes.push({ method, path, patch, record: opening.createdAt });
      if (receipt.gate) await receipt.gate.promise;
      if (receipt.mode === 'reject') return route.fulfill({ status: 503, json: { error: 'Synthetic rejection' } });
      const result = { ...opening, ...patch, updatedAt: opening.updatedAt + 1 };
      if (kind === 'project') projects = projects.map(p => p.id === opening.id && p.createdAt === opening.createdAt ? result : p);
      else tasks = tasks.map(t => t.id === opening.id && t.createdAt === opening.createdAt ? result : t);
      return route.fulfill({ json: { [kind]: result } });
    }
    if (method === 'DELETE' && ti >= 0) {
      writes.push({ method, path, record: tasks[ti].createdAt });
      tasks = tasks.filter((_, index) => index !== ti);
      return route.fulfill({ json: { ok: true } });
    }
    if (method === 'DELETE' && pi >= 0) {
      writes.push({ method, path, record: projects[pi].createdAt });
      projects = projects.filter((_, index) => index !== pi);
      return route.fulfill({ json: { ok: true } });
    }
    if (method !== 'GET') {
      unexpected.push({ method, path });
      return route.fulfill({ status: 409, json: { error: 'Only isolated synthetic rename/delete receipts are permitted' } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings } });
    if (path === '/api/projects') return route.fulfill({ json: { projects } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: new URL(request.url()).searchParams.has('archived') ? [] : tasks } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
    if (pi >= 0) return route.fulfill({ json: { project: projects[pi] } });
    if (ti >= 0) {
      const t = tasks[ti];
      return route.fulfill({ json: { task: t, project: projects.find(p => p.id === t.projectId), graph: null, messages: [],
        runs: {}, chatRevision: 0, chatActivity: { taskId: t.id, taskCreatedAt: t.createdAt, epoch: 'a'.repeat(32), revision: 0, turn: null, endedTurnId: null } } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  const sidebar = page.locator('#workbench-sidebar');
  const collapse = btn(sidebar, l('Collapse sidebar', '收起侧边栏'));
  const expand = btn(page, l('Expand sidebar', '展开侧边栏'));
  const pointer = control => zh ? control.tap() : control.click();
  const row = (kind, name) => sidebar.locator('.orkeva-sidebar-' + kind + '-row').filter({
    has: page.getByRole('button', { name, exact: true, includeHidden: true }),
  });
  const field = title => sidebar.getByRole('textbox', { name: l('Rename: ', '重命名: ') + title, exact: true });
  // Open the real shared row actions, not a call to the store or component.
  const openMenu = async (kind, title) => {
    const target = row(kind, title), control = btn(target, title);
    if (zh) await target.getByRole('button', { name: kind === 'task' ? /^任务操作：/ : /^项目操作：/ }).tap();
    else { await control.focus(); await page.keyboard.press('Shift+F10'); }
    return page.getByRole('menu');
  };
  const rename = async (kind, title) => {
    const menu = await openMenu(kind, title);
    await pointer(menu.getByRole('menuitem', { name: l('Rename', '重命名'), exact: true }));
    const input = field(title);
    await input.waitFor(); await focused(page, input);
    return { input, original: await input.elementHandle(), row: row(kind, title) };
  };
  const receipt = (status, path) => page.waitForResponse(response => response.request().method() === 'PATCH' &&
    new URL(response.url()).pathname === path && response.status() === status);
  const request = path => page.waitForRequest(req => req.method() === 'PATCH' && new URL(req.url()).pathname === path);
  const pending = mode => {
    const gate = Promise.withResolvers();
    held.add(gate); nextReceipt = { mode, gate };
    return () => { gate.resolve(); held.delete(gate); };
  };
  const expectDraft = async (editor, text, phase, range) => {
    await editor.input.waitFor();
    assert(await editor.input.evaluate((el, original) => el === original, editor.original), 'layout replaced the exact rename input');
    assert.equal(await editor.input.inputValue(), text);
    assert.equal(await editor.input.getAttribute('aria-invalid'), phase === 'failed' ? 'true' : null);
    assert.equal(await editor.input.getAttribute('aria-busy'), phase === 'pending' ? 'true' : null);
    if (range) assert.deepEqual(await editor.input.evaluate(el => [el.selectionStart, el.selectionEnd]), range);
  };
  const expansion = async () => {
    for (const name of ['Alpha', 'Beta']) {
      const projectRow = row('project', name);
      assert.equal(await projectRow.locator('[data-row-navigation]').getAttribute('aria-expanded'), 'true', 'layout discarded expanded project ' + name);
    }
  };
  const toggle = async (open, method) => {
    if (method === 'key') await page.keyboard.press('Control+b');
    else await pointer(open ? expand : collapse);
    await sidebar.waitFor({ state: open ? 'visible' : 'hidden' });
    await paint(page);
  };
  const hidden = async editor => {
    assert.equal(await sidebar.evaluate(el => el.getClientRects().length), 0);
    assert(await sidebar.evaluate(el => el.hidden && el.inert && el.getAttribute('aria-hidden') === 'true'));
    assert.equal(await sidebar.getByRole('textbox').count(), 0);
    assert.equal(await sidebar.getByRole('button').count(), 0);
    if (editor) assert(await editor.original.evaluate(el => el.isConnected && el.getClientRects().length === 0));
    const ax = await page.locator('body').ariaSnapshot();
    assert(!ax.includes('Notebook') && !ax.includes('Ledger'), 'hidden Sidebar remains in AX');
    await focused(page, expand);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      assert(await sidebar.evaluate(el => !el.contains(document.activeElement)), 'Tab entered hidden navigation');
    }
    // Reopening from an affected control may hand off to Collapse. Reopening
    // while an unrelated editor owns focus must not steal its focus.
    await expand.focus();
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    for (const name of ['Alpha', 'Beta']) await pointer(btn(sidebar, name));
    await btn(sidebar, 'Notebook').waitFor(); await btn(sidebar, 'Ledger').waitFor();
    const sidebarDOM = await sidebar.locator('aside').elementHandle();
    const note = await rename('task', 'Notebook');
    const notebookPath = '/api/tasks/notebook';
    const rejectedText = 'Unsaved notebook heading ';
    await note.input.fill(rejectedText);
    await note.input.evaluate(el => el.setSelectionRange(2, 7));
    const refused = receipt(503, notebookPath); await note.input.press('Enter'); await refused;
    await note.row.getByRole('alert').waitFor();
    assert.deepEqual(writes, [{ method: 'PATCH', path: notebookPath, patch: { title: rejectedText.trim() }, record: 1 }]);
    const scrollport = sidebar.locator('#workbench-sidebar-navigation .overflow-y-auto');
    const scrollStart = await scrollport.evaluate(el => el.scrollTop);
    const wheelPoint = await scrollport.evaluate(el => {
      const r = el.getBoundingClientRect(), x = r.left + 5, y = (r.top + r.bottom) / 2;
      return { x, y, hit: el.contains(document.elementFromPoint(x, y)), max: el.scrollHeight - el.clientHeight };
    });
    assert(wheelPoint.hit && wheelPoint.max > scrollStart + 24, 'fixture lacks a real overflowing Sidebar');
    await page.mouse.move(wheelPoint.x, wheelPoint.y); await page.mouse.wheel(0, 24);
    await page.waitForFunction(({ node, old }) => node.scrollTop >= old + 24, { node: await scrollport.elementHandle(), old: scrollStart });
    const savedScroll = await scrollport.evaluate(el => el.scrollTop);
    await focused(page, note.input);
    assert.equal(await collapse.getAttribute('aria-keyshortcuts'), 'Control+B',
      'the default Toggle Sidebar gesture must be eligible while the failed name editor is focused');
    // This first pair reproduces the independent R88 failure with its real
    // default Toggle Sidebar binding before testing the strengthened contract.
    await toggle(false, 'key'); await toggle(true, 'key');
    await expansion();
    await expectDraft(note, rejectedText, 'failed', [2, 7]);
    assert.equal(await scrollport.evaluate(el => el.scrollTop), savedScroll, 'collapse lost navigation scroll position');
    await focused(page, collapse);
    assert(await sidebar.locator('aside').evaluate((el, old) => el === old, sidebarDOM));

    // Explicit click/tap hide must also preserve the failed draft and retire
    // every interactive/AX descendant. An in-flight retry remains real.
    await note.input.focus(); await toggle(false, 'pointer'); await hidden(note);
    assert.equal(writes.length, 1);
    await toggle(true, 'pointer'); await expansion(); await focused(page, collapse);
    await expectDraft(note, rejectedText, 'failed', [2, 7]);
    const releaseFailure = pending('reject'), retry = request(notebookPath);
    await pointer(btn(note.row, l('Retry rename', '重试重命名'))); await retry;
    await expectDraft(note, rejectedText, 'pending');
    await toggle(false, 'key'); await hidden(note);
    const failure = receipt(503, notebookPath); releaseFailure(); await failure; await paint(page);
    assert.equal(writes.length, 2); await focused(page, expand);
    await toggle(true, 'pointer'); await expectDraft(note, rejectedText, 'failed');

    // Ordinary edited (not submitted/failed) text must *not* blur-save when
    // the user hides the visual surface, even with a real touch activation.
    const fresh = 'Notebook deliberately revised ';
    await note.input.fill(fresh); await note.input.evaluate(el => el.setSelectionRange(3, 8));
    await toggle(false, 'pointer'); await hidden(note);
    assert.equal(writes.length, 2, 'layout-only collapse implicitly submitted an ordinary draft');
    await toggle(true, 'pointer'); await expectDraft(note, fresh, 'editing', [3, 8]);
    const releaseSuccess = pending('ok'), sending = request(notebookPath);
    await note.input.press('Enter'); await sending;
    await toggle(false, 'key'); await hidden(note);
    const accepted = receipt(200, notebookPath); releaseSuccess(); await accepted; await paint(page);
    await focused(page, expand);
    await toggle(true, 'key');
    await btn(sidebar, fresh.trim()).waitFor();
    assert.equal(await field('Notebook').count(), 0);
    assert.equal(writes.length, 3);
    assert.deepEqual(writes.at(-1).patch, { title: fresh.trim() });

    // Project edits use the same lifetime and exact record ownership. Leave
    // Alpha failed while editing/cancelling Beta; neither object can overwrite
    // or absorb the other's draft and neither is submitted by view switches.
    const alpha = await rename('project', 'Alpha');
    const alphaPath = '/api/projects/alpha', aText = 'Alpha retained name ';
    nextReceipt = { mode: 'reject' };
    await alpha.input.fill(aText);
    const aFail = receipt(503, alphaPath); await alpha.input.press('Enter'); await aFail;
    await alpha.row.getByRole('alert').waitFor();
    await toggle(false, 'key'); await hidden(alpha); await toggle(true, 'key');
    await expectDraft(alpha, aText, 'failed');
    const beta = await rename('project', 'Beta');
    await beta.input.fill('Beta never submitted'); await beta.input.evaluate(el => el.setSelectionRange(1, 6));
    await toggle(false, 'pointer'); await hidden(beta); await toggle(true, 'pointer');
    await expectDraft(alpha, aText, 'failed');
    await expectDraft(beta, 'Beta never submitted', 'editing', [1, 6]);
    assert.equal(writes.length, 4);
    await beta.input.press('Escape'); await btn(row('project','Beta'), 'Beta').waitFor();
    assert.equal(writes.length, 4); await expectDraft(alpha, aText, 'failed');
    const releaseAlpha = pending('ok'), alphaSent = request(alphaPath);
    await pointer(btn(alpha.row,l('Retry rename','重试重命名'))); await alphaSent;
    await expectDraft(alpha, aText, 'pending');
    await toggle(false, 'pointer'); await hidden(alpha);
    const aOK = receipt(200, alphaPath); releaseAlpha(); await aOK; await paint(page);
    await focused(page, expand); await toggle(true, 'key');
    await btn(sidebar,aText.trim()).waitFor();
    assert.equal(writes.length, 5); assert.deepEqual(writes.at(-1).patch, { name: aText.trim() });

    // A late receipt for a retired incarnation cannot resurrect its draft or
    // apply the old title to the replacement. Real synthetic WS authority
    // changes while Sidebar is hidden, not through a direct store mutation.
    const oldTitle = fresh.trim(), retiring = await rename('task', oldTitle);
    await retiring.input.fill('Old incarnation draft');
    const releaseOld = pending('ok'), sentOld = request(notebookPath); await retiring.input.press('Enter'); await sentOld;
    await toggle(false, 'pointer'); await hidden(retiring);
    tasks = tasks.map(t => t.id === 'notebook' ? { ...t, createdAt: 2, updatedAt: 100, title: 'Notebook replacement' } : t);
    assert(sockets.length);
    for (const socket of sockets) socket.send(JSON.stringify({ type: 'task.updated', timestamp: 100, task: tasks.find(t => t.id === 'notebook') }));
    await page.waitForFunction(el => !el.isConnected, retiring.original);
    const stale = receipt(200, notebookPath); releaseOld(); await stale; await paint(page);
    await focused(page, expand); await toggle(true, 'pointer');
    await btn(sidebar, 'Notebook replacement').waitFor();
    assert.equal(await sidebar.getByRole('textbox').count(), 0);
    assert.equal(await btn(sidebar, 'Old incarnation draft').count(), 0);
    assert.equal(writes.length, 6);

    // Explicitly cancelled draft cannot return, and confirmed synthetic
    // deletion removes its exact row even across a subsequent layout switch.
    const removed = await rename('task', 'Ledger');
    await removed.input.fill('Cancelled Ledger'); await removed.input.press('Escape');
    await btn(sidebar, 'Ledger').waitFor(); assert.equal(writes.length, 6);
    const menu = await openMenu('task', 'Ledger');
    await pointer(menu.getByRole('menuitem', { name: l('Delete', '删除'), exact: true }));
    const confirmation = page.getByRole('dialog', { name: l('Delete this task?', '删除此任务？'), exact: true });
    const deletion = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname === '/api/tasks/ledger');
    await pointer(btn(confirmation, l('Delete', '删除'))); await deletion;
    await btn(sidebar, 'Ledger').waitFor({ state: 'detached' });
    await toggle(false, 'pointer'); await hidden(); await toggle(true, 'key');
    assert.equal(await sidebar.getByRole('textbox').count(), 0);
    assert.equal(await btn(sidebar, 'Ledger').count(), 0);
    assert.equal(writes.length, 7);
    assert.deepEqual(writes.at(-1), { method: 'DELETE', path: '/api/tasks/ledger', record: 1 });

    // A portaled row menu belongs to the disappearing navigation too. It
    // must not survive collapse as an active independent surface.
    const openProjectMenu = await openMenu('project', aText.trim()); await openProjectMenu.waitFor();
    await toggle(false, 'pointer'); await openProjectMenu.waitFor({ state: 'detached' });
    await toggle(true, 'pointer');
    const projectsHeading = btn(sidebar, l('Projects','项目'));
    await pointer(projectsHeading); assert.equal(await projectsHeading.getAttribute('aria-expanded'), 'false');
    await toggle(false, 'pointer'); await toggle(true, 'pointer');
    assert.equal(await projectsHeading.getAttribute('aria-expanded'), 'false', 'collapsed Projects section was reset');
    await pointer(projectsHeading);
    for (const name of [aText.trim(), 'Beta']) assert.equal(await btn(sidebar, name).getAttribute('aria-expanded'), 'true');
    assert.equal(writes.length, 7);

    // A shortcut from the unrelated new-task composer does not steal focus
    // even when reopening; its value and selection remain untouched.
    const composer = page.getByPlaceholder(l(/^Describe your goal/, /^描述目标/));
    await composer.fill('Independent composer draft'); await composer.evaluate(el => el.setSelectionRange(2, 6));
    await toggle(false, 'key'); await focused(page, composer); await toggle(true, 'key'); await focused(page, composer);
    assert.deepEqual(await composer.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), ['Independent composer draft', 2, 6]);

    // Project removal must retire its own expansion/editor ownership too.
    // Beta was explicitly cancelled earlier and its only task was removed.
    const removeMenu = await openMenu('project', 'Beta');
    await pointer(removeMenu.getByRole('menuitem', { name: l('Remove', '移除'), exact: true }));
    const removeProject = page.getByRole('dialog', { name: l('Remove this project?', '移除此项目？'), exact: true });
    const removedProject = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname === '/api/projects/beta');
    await pointer(btn(removeProject, l('Remove', '移除'))); await removedProject;
    await btn(sidebar, 'Beta').waitFor({ state: 'detached' });
    await toggle(false, 'pointer'); await toggle(true, 'pointer');
    assert.equal(await btn(sidebar, 'Beta').count(), 0);
    assert.equal(await btn(sidebar, aText.trim()).getAttribute('aria-expanded'), 'true');
    assert.equal(writes.length, 8);
    assert.deepEqual(writes.at(-1), { method: 'DELETE', path: '/api/projects/beta', record: 1 });

    // The same layout-only controls also exist in the task TitleBar, where an
    // inline rename remains mounted and visible. Do not commit that draft
    // simply because the user reveals or hides a neighbouring surface.
    await pointer(btn(sidebar, 'Notebook replacement'));
    const titleBar = page.locator('.orkeva-titlebar');
    const renameTitle = l('Rename: ', '重命名: ') + 'Notebook replacement';
    await pointer(btn(titleBar, renameTitle));
    const titleDraft = titleBar.getByRole('textbox', { name: renameTitle, exact: true });
    await titleDraft.fill('TitleBar ordinary draft');
    const titleDOM = await titleDraft.elementHandle();
    await titleDraft.evaluate(el => el.setSelectionRange(2, 5));
    await toggle(false, 'pointer'); await focused(page, expand);
    assert(await titleDraft.isVisible());
    assert.equal(await titleDraft.inputValue(), 'TitleBar ordinary draft');
    assert.equal(writes.length, 8);
    await toggle(true, 'pointer'); await focused(page, collapse);
    assert.deepEqual(await titleDraft.evaluate((el, old) => [el === old, el.value, el.selectionStart, el.selectionEnd], titleDOM),
      [true, 'TitleBar ordinary draft', 2, 5]);
    await titleDraft.press('Escape'); await btn(titleBar, renameTitle).waitFor();
    assert.equal(writes.length, 8);
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log('Sidebar visibility', locale, 'preserved mounted project tree, exact failed/ordinary/pending rename sessions, layout focus and replacement authority; intercepted writes', JSON.stringify(writes));
  } finally {
    for (const gate of held) gate.resolve();
    await page.close();
  }
}
