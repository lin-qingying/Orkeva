import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (host, name) => host.getByRole('button', { name, exact: true });
export async function exerciseLastTaskStartup(browser, { url }, locale) {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 } });
  const act = locator => zh ? locator.tap() : locator.click();
  const project = { id: 'resume-project', name: 'Resume fixture', repoPath: '/synthetic', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
  const a = { id: 'first', title: 'Pinned recent chat', projectId: project.id, status: 'idle', archived: false, pinned: true,
    model: '', createdAt: 100, updatedAt: 200, hasGraph: false, nodeCount: 0 };
  const b = { ...a, id: 'older', title: 'Older canvas', pinned: false, createdAt: 1, updatedAt: 2, hasGraph: true, nodeCount: 1 };
  const node = { id: 'reading', title: 'Only in the older canvas', type: 'code', nodeKind: 'process', status: 'pending',
    prompt: '', config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
    position: { x: 10, y: 20 }, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0 };
  const graph = { id: 'graph', taskId: b.id, title: 'Older graph', rootGoal: '', repoPath: '/synthetic', status: 'idle',
    createdAt: 1, updatedAt: 2, edges: [], nodes: [node] };
  let settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  let listed = [a, b], shown = b, held = null, heldSettings = null;
  const calls = [], writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === '/api/settings') {
      const patch = request.postDataJSON(); writes.push(patch);
      settings = { ...settings, appearance: { ...settings.appearance, ...patch.appearance } };
      return route.fulfill({ json: { settings } });
    }
    if (request.method() !== 'GET') { writes.push(request.method() + ' ' + path); return route.fulfill({ status: 409, json: {} }); }
    if (path === '/api/settings') { if (heldSettings) await heldSettings.promise; return route.fulfill({ json: { settings } }); }
    if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: listed } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
    if (path === '/api/tasks/' + a.id || path === '/api/tasks/' + b.id) {
      const task = path.endsWith('/' + a.id) ? a : shown; calls.push(task.id);
      if (task.id === b.id && held) await held.promise;
      return route.fulfill({ json: { task, project, graph: task.id === b.id ? graph : null, runs: {},
        messages: task.id === a.id ? [{ id: 'chat', taskId: a.id, role: 'assistant', content: 'Pinned chat only',
          createdAt: 2, attachments: [], actionCards: [], toolSteps: [] }] : [], chatRevision: 1 } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  const welcome = page.getByPlaceholder(zh ? /^描述目标/ : /^Describe your goal/);
  const card = page.getByTestId('rf__node-' + node.id);
  const visit = async task => {
    const sidebar = page.locator('#workbench-sidebar');
    const expand = button(page, zh ? '展开侧边栏' : 'Expand sidebar');
    if (await expand.isVisible()) await act(expand);
    const projectRow = button(sidebar, project.name);
    if (await projectRow.getAttribute('aria-expanded') === 'false') await act(projectRow);
    await act(button(sidebar, task.title));
    await (task.id === b.id ? card : page.locator('main').getByText('Pinned chat only', { exact: true })).waitFor();
  };
  const choose = async (label, expected) => {
    const name = zh ? '设置' : 'Settings';
    await act(button(page, name));
    const dialog = page.getByRole('dialog', { name, exact: true });
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PATCH'),
      act(button(dialog, label))]);
    assert.deepEqual(writes.at(-1), { appearance: { startupBehavior: expected } });
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
  };
  try {
    await page.goto(url); await welcome.waitFor();
    await visit(a); await visit(b);
    await choose(zh ? '恢复上次任务' : 'Resume last task', 'last_task');
    await page.reload();
    // Observe the actual first and only cold hydration (not a subsequent corrective redirect).
    await page.locator('main').locator('textarea, [data-testid="rf__node-reading"]').first().waitFor();
    assert.deepEqual(calls, [a.id, b.id, b.id], 'cold startup must request the older visited canvas, never the pinned chat');
    await card.waitFor();

    // The task list can be usable while the preference is still loading.
    // Finishing bootstrap must not replace a route the reader already chose.
    heldSettings = Promise.withResolvers();
    await Promise.all([page.waitForRequest(r => new URL(r.url()).pathname === '/api/settings'), page.reload()]);
    await visit(a);
    const prefs = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings');
    heldSettings.resolve(); heldSettings = null; await prefs;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(calls, [a.id, b.id, b.id, a.id]);
    await visit(b);

    // On a competing deliberate visit, a late successful startup detail must not undo the user's choice.
    held = Promise.withResolvers();
    await Promise.all([page.waitForRequest(r => new URL(r.url()).pathname === '/api/tasks/' + b.id), page.reload()]);
    await visit(a);
    const late = page.waitForResponse(r => new URL(r.url()).pathname === '/api/tasks/' + b.id);
    held.resolve(); held = null; await late;
    await page.reload(); await page.locator('main').getByText('Pinned chat only').waitFor();
    assert.deepEqual(calls.slice(-3), [b.id, a.id, a.id]);

    // Same ID, different creation identity: authoritative list mismatch never issues a detail GET.
    await visit(b); listed = [a, { ...b, createdAt: 99 }];
    const count = calls.length;
    await page.reload(); await welcome.waitFor();
    assert.equal(calls.length, count);
    // List matched, detail did not: no replacement content or silent first-row fallback.
    listed = [a, b]; shown = { ...b, createdAt: 99 };
    await page.reload(); await welcome.waitFor();
    assert.deepEqual(calls.slice(count), [b.id]); assert.equal(await card.count(), 0);
    // Opt-out from the visible Settings control overrides saved history.
    shown = b; await visit(b);
    await choose(zh ? '进入新任务页' : 'New task screen', 'new_task');
    const optOut = calls.length; await page.reload(); await welcome.waitFor();
    assert.equal(calls.length, optOut);
    assert.deepEqual(writes, [{ appearance: { startupBehavior: 'last_task' } }, { appearance: { startupBehavior: 'new_task' } }]);
    assert.deepEqual(errors, []);
    console.log('Last-task startup', locale, { calls, correctCanvas: true, staleAndOptOut: true });
  } finally { heldSettings?.resolve(); held?.resolve(); await page.close(); }
}
