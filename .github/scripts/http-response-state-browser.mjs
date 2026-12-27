import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const target = tag => 'http://127.0.0.1:1/synthetic-' + tag + '?fixture=not-a-secret';
const base = { ports: [], logTail: [], consoleErrors: [], networkErrors: [] };
const snapshot = (status, patch = {}) => ({ ...base, status, ...patch });
const ok = (httpStatus, responsePreview, updatedAt) => snapshot('ok', {
  httpStatus, latencyMs: 3, responseHeaders: {}, responsePreview, updatedAt,
});
const jsonBody = '{\n  "synthetic": true,\n  "count": 0\n}';

export async function exerciseHttpResponseState(browser, { url }, { legacy = false } = {}) {
  for (const [locale, width] of [['en-US', 1280], ['zh-CN', 392]]) {
    const zh = locale === 'zh-CN', t = (en, cn) => zh ? cn : en;
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width, height: 820 }, hasTouch: zh, deviceScaleFactor: 1 });
    const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
    const stamp = Date.now(), project = { id: 'qa-http-project', name: 'Synthetic HTTP project', repoPath: '/synthetic/http',
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2, createdAt: stamp, updatedAt: stamp };
    const details = ['A', 'B'].map((name, i) => {
      const task = { id: 'qa-http-task-' + i, title: 'Synthetic HTTP task ' + name, projectId: project.id, model: '', status: 'idle',
        nodeCount: 1, hasGraph: true, pinned: false, archived: false, createdAt: stamp+i, updatedAt: stamp+i };
      const node = { id: 'shared-http-node', title: 'Synthetic HTTP ' + name, type: 'tool', nodeKind: 'tool',
        status: i ? 'pending' : 'completed', position: { x: 90, y: 90 }, userPositioned: true, prompt: 'Never execute',
        config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
        activeTools: [], completedTools: [], tokensUsed: 0, toolConfig: { toolKind: 'http_client', method: 'HEAD', url: target(name), headers: {}, body: '' },
        toolSnapshot: i ? snapshot('idle') : ok(204, '', stamp) };
      return { task, project, graph: { id: task.id + '-graph', taskId: task.id, title: task.title, repoPath: project.repoPath,
        rootGoal: 'Never execute', status: 'idle', nodes: [node], edges: [], createdAt: stamp+i, updatedAt: stamp+i }, messages: [], runs: {}, chatRevision: 0 };
    });
    const [a, b] = details, node = detail => detail.graph.nodes[0];
    const requests = [], unexpected = [], errors = [], sockets = new Map(), plans = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.routeWebSocket('**/ws', socket => {
      sockets.set(socket, null);
      socket.onMessage(raw => { const event = JSON.parse(String(raw)); if (event.type === 'subscribe') sockets.set(socket, event.taskId); });
      socket.onClose(() => sockets.delete(socket));
    });
    const publish = async (detail, value = node(detail).toolSnapshot) => {
      node(detail).toolSnapshot = value;
      node(detail).status = value.status === 'running' ? 'running' : value.status === 'error' ? 'failed' : value.status === 'idle' ? 'pending' : 'completed';
      for (let i=0; i<100 && ![...sockets.values()].includes(detail.task.id); i++) await page.waitForTimeout(20);
      assert([...sockets.values()].includes(detail.task.id), 'actual graph subscription missing');
      for (const [socket, active] of sockets) if (active === detail.task.id) socket.send(JSON.stringify({
        type: 'graph.patched', taskId: active, graphId: detail.graph.id, timestamp: Date.now(), upsertNodes: [node(detail)],
      }));
      await paint(page);
    };
    const nodePath = detail => '/api/tasks/' + detail.task.id + '/nodes/' + node(detail).id;
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname, method = req.method();
      if (method === 'GET') {
        const detail = details.find(d => path === '/api/tasks/' + d.task.id);
        const json = detail || (path === '/api/settings' ? { settings } : path === '/api/projects' ? { projects: [project] } :
          path === '/api/projects/' + project.id ? { project } : path === '/api/tasks' ? { tasks: details.map(d => d.task) } :
          path.endsWith('/messages') ? { messages: [], revision: 0 } : path === '/api/providers' ? { providers: [] } :
          path === '/api/providers/presets' ? { presets: [] } : path === '/api/catalog/status' ? { status: null } : {});
        return route.fulfill({ json });
      }
      const entry = { method, path, body: req.postDataJSON() };
      requests.push(entry);
      const plan = plans.find(p => method === 'PATCH' && path === nodePath(p.detail) && !p.patchStarted ||
        method === 'POST' && path === nodePath(p.detail) + '/tool/run' && p.patchStarted && !p.runStarted);
      if (!plan) {
        unexpected.push([method, path]);
        return route.fulfill({ status: 409, json: { error: 'Synthetic fixture denies unplanned operations' } });
      }
      const { detail, expected } = plan;
      if (method === 'PATCH') {
        plan.patchStarted = true; plan.patchArrive.resolve(entry);
        const disposition = await plan.patchRelease.promise;
        if (disposition !== 'accept') return route.fulfill({ status: 503, json: { error: 'Synthetic private failure' } });
        node(detail).toolConfig = { ...entry.body.toolConfig };
        // Exactly the server's full cloned config-PATCH event with prior response.
        await publish(detail);
        return route.fulfill({ json: { node: node(detail) } });
      }
      plan.runStarted = true;
      plan.runArrive.resolve(entry);
      const reply = await plan.runRelease.promise;
      if (reply.status !== 200) return route.fulfill({ status: reply.status, json: { error: 'Synthetic private failure' } });
      // Deliver just the terminal HTTP acknowledgement; deliberately no WS
      // event to establish that the current owner sees a confirmed receipt.
      if (reply.snapshot && !reply.retain) node(detail).toolSnapshot = reply.snapshot;
      return route.fulfill({ json: { snapshot: reply.snapshot } });
    });
    const act = async control => {
      await control.scrollIntoViewIfNeeded(); await paint(page);
      assert((await hitSamples(control)).center, 'real action center is covered');
      if (zh) await control.tap(); else await control.click();
    };
    const open = async detail => {
      const sidebar = page.locator('#workbench-sidebar'), expand = button(page, t('Expand sidebar', '展开侧边栏'));
      if (!await sidebar.isVisible()) await act(expand);
      const row = button(sidebar, detail.task.title);
      if (!await row.isVisible()) await act(button(sidebar, project.name));
      await act(row);
      const card = page.getByTestId('rf__node-' + node(detail).id);
      await card.getByText(node(detail).title, { exact: true }).waitFor();
      if (zh) {
        const collapse = button(page, '收起侧边栏');
        if (await collapse.isVisible()) await act(collapse);
      }
      await act(button(card, t('Open workbench: ', '打开交互工作台：') + node(detail).title).filter({ hasText: t('Open workbench', '打开交互工作台') }));
      const dialog = page.getByRole('dialog', { name: node(detail).title, exact: true });
      await dialog.waitFor();
      const region = dialog.getByRole('region', { name: t('HTTP response', 'HTTP 响应'), exact: true });
      return { dialog, region, pre: region.locator('pre'),
        method: dialog.getByRole('combobox', { name: t('HTTP method', 'HTTP 方法'), exact: true }),
        address: dialog.getByRole('textbox', { name: t('Request URL', '请求地址'), exact: true }),
        send: button(dialog, t('Send', '发送请求')), sending: button(dialog, t('Sending…', '请求中…')) };
    };
    const close = async ui => {
      await act(button(ui.dialog, t('Close', '关闭'))); await ui.dialog.waitFor({ state: 'hidden' });
    };
    const assertText = async (ui, text) => {
      await page.waitForFunction(({ el, text }) => el.textContent === text, { el: await ui.pre.elementHandle(), text });
      assert.equal(await ui.pre.textContent(), text);
    };
    const label = {
      idle: t('No request sent yet. Click Send to inspect response…', '尚未发送请求。点击「发送请求」查看响应。'),
      empty: t('Response received (no response body).', '已收到响应（无响应正文）。'),
      progress: t('Request in progress…', '请求处理中…'),
      previous: t('Request in progress… Showing the previous record.', '请求处理中… 暂显示上次记录。'),
      incomplete: t('Incomplete response record; body unconfirmed.', '响应记录不完整，无法确认正文。'),
      failed: t('Request failed.', '请求失败。'),
      last: t('Last recorded response', '上次记录的响应'),
      old: t('Click Send to inspect response…', '点击「发送请求」查看响应…'),
    };
    const checkMeta = async (ui, value) => {
      await ui.dialog.getByText(value, { exact: true }).waitFor();
      assert((await hitSamples(ui.dialog.getByText(value, { exact: true }))).center);
    };
    const checkEmpty = async (ui, status) => {
      await assertText(ui, label.empty); await checkMeta(ui, 'HTTP ' + status + ' · 3ms');
      await ui.dialog.getByText(label.last, { exact: true }).waitFor();
      const ax = await ui.region.ariaSnapshot();
      assert(ax.includes(label.empty) && !ax.includes(label.old), ax);
      assert((await hitSamples(ui.pre)).center, 'empty outcome must be actually visible');
      console.log('HTTP empty receipt', locale, status, JSON.stringify({ body: await ui.pre.textContent(), ax }));
    };
    const selectMethod = async (ui, value) => {
      await act(ui.method); await act(page.getByRole('option', { name: value, exact: true }));
      assert.equal(await ui.method.textContent(), value);
    };
    const timely = (promise, name) => {
      let timeout;
      return Promise.race([promise, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(name + ' did not arrive')), 8000); })])
        .finally(() => clearTimeout(timeout));
    };
    const begin = async (ui, detail, method, address, oldText) => {
      const expected = { toolKind: 'http_client', method, url: address, headers: {}, body: '' };
      const plan = { detail, expected, patchArrive: Promise.withResolvers(), patchRelease: Promise.withResolvers(),
        runArrive: Promise.withResolvers(), runRelease: Promise.withResolvers(), patchStarted: false, runStarted: false };
      plans.push(plan);
      await act(ui.send);
      const patch = await timely(plan.patchArrive.promise, 'PATCH');
      assert.deepEqual(patch.body.toolConfig, expected);
      await ui.sending.waitFor(); assert(await ui.sending.isDisabled());
      if (oldText) {
        await assertText(ui, oldText);
        await ui.dialog.getByText(label.previous, { exact: true }).waitFor();
      } else await assertText(ui, label.progress);
      plan.patchRelease.resolve('accept');
      const run = await timely(plan.runArrive.promise, 'POST');
      assert.deepEqual(run.body, { method, url: address, headers: {}, body: '' });
      return plan;
    };
    const finish = async (ui, plan, response, options = {}) => {
      const receipt = page.waitForResponse(res => res.url().endsWith(nodePath(plan.detail) + '/tool/run') && res.request().method() === 'POST');
      plan.runRelease.resolve({ status: options.status ?? 200, snapshot: response, retain: options.retain });
      assert.equal((await receipt).status(), options.status ?? 200);
      if (ui) { await ui.send.waitFor(); await page.waitForFunction(el => !el.disabled, await ui.send.elementHandle()); }
      await paint(page);
    };

    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      let ui = await open(a);
      if (legacy) {
        await assertText(ui, label.old); await checkMeta(ui, 'HTTP 204 · 3ms');
        console.log('RED confirmed HEAD204', locale, await ui.region.ariaSnapshot());
        assert.deepEqual(requests, []);
        // The old opening also discards a real same-request HTTP receipt if
        // its websocket event has not arrived. Intercept both API writes.
        await publish(a, snapshot('idle'));
        const plan = { detail: a, patchArrive: Promise.withResolvers(), patchRelease: Promise.withResolvers(),
          runArrive: Promise.withResolvers(), runRelease: Promise.withResolvers(), patchStarted: false, runStarted: false };
        plans.push(plan);
        await act(ui.send);
        const oldPatch = await timely(plan.patchArrive.promise, 'legacy PATCH');
        assert.equal(oldPatch.body.toolConfig.method, 'HEAD');
        plan.patchRelease.resolve('accept');
        const oldRun = await timely(plan.runArrive.promise, 'legacy POST');
        assert.equal(oldRun.body.url, target('A'));
        await finish(ui, plan, ok(204, '', stamp+1));
        await assertText(ui, label.old);
        assert.equal(await ui.dialog.getByText('HTTP 204 · 3ms', { exact: true }).count(), 0);
        console.log('RED same-opening receipt discarded', locale, await ui.region.ariaSnapshot());
        assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
        await close(ui); continue;
      }
      await checkEmpty(ui, 204);
      // A mutable draft cannot rename or clear the previously recorded response.
      await ui.address.fill(target('draft-B'));
      await selectMethod(ui, 'GET');
      await checkEmpty(ui, 204);
      assert.equal(await ui.address.inputValue(), target('draft-B'));

      // Explicit request from idle: HEAD 204 server receipt, no graph WS receipt.
      await publish(a, snapshot('idle')); await assertText(ui, label.idle);
      await selectMethod(ui, 'HEAD');
      await ui.address.fill(target('HEAD'));
      let pending = await begin(ui, a, 'HEAD', target('HEAD'));
      await finish(ui, pending, ok(204, '', stamp+1)); await checkEmpty(ui, 204);
      // A GET 200 empty body is equally a real success, and an edit while
      // the request is in flight cannot relabel that receipt.
      await selectMethod(ui, 'GET');
      await ui.address.fill(target('GET-empty'));
      pending = await begin(ui, a, 'GET', target('GET-empty'), label.empty);
      await ui.address.fill(target('new-draft'));
      await finish(ui, pending, ok(200, '', stamp+2)); await checkEmpty(ui, 200);
      assert.equal(await ui.address.inputValue(), target('new-draft'));

      pending = await begin(ui, a, 'GET', target('new-draft'), label.empty);
      await finish(ui, pending, ok(200, jsonBody, stamp+3)); await assertText(ui, jsonBody);
      // Preserve the last confirmed body on a transport rejection; no
      // hidden retry, no echo of internal failure text.
      await ui.address.fill(target('failed-send'));
      pending = await begin(ui, a, 'GET', target('failed-send'), jsonBody);
      await finish(ui, pending, undefined, { status: 503 }); await assertText(ui, jsonBody);
      await ui.dialog.getByRole('alert').filter({ hasText: t('Execution failed', '执行失败') }).waitFor();
      assert(!((await ui.dialog.ariaSnapshot()).includes('Synthetic private failure')));
      await page.waitForTimeout(150); assert.equal(requests.filter(x => x.method === 'POST').length, 4);

      // Explicit retry, terminal upstream failure (NOT an empty success).
      pending = await begin(ui, a, 'GET', target('failed-send'), jsonBody);
      await finish(ui, pending, snapshot('error', { httpStatus: 503, latencyMs: 3, error: 'HTTP 503', updatedAt: stamp+4 }));
      await assertText(ui, label.failed); await checkMeta(ui, 'HTTP 503 · 3ms');

      await publish(a, snapshot('ok', { httpStatus: 200, latencyMs: 3, updatedAt: stamp+5 }));
      await assertText(ui, label.incomplete);
      await publish(a, snapshot('ok', { responsePreview: 'synthetic historical preview', updatedAt: stamp+6 }));
      await assertText(ui, label.incomplete + '\n\nsynthetic historical preview');
      await publish(a, snapshot('running', { httpStatus: 200, responsePreview: 'unconfirmed stale body', updatedAt: stamp+7 }));
      await assertText(ui, label.progress); assert(await ui.sending.isDisabled());
      await publish(a, ok(200, jsonBody, stamp+8)); await assertText(ui, jsonBody);

      // A newer real graph snapshot supersedes an earlier held HTTP receipt.
      pending = await begin(ui, a, 'GET', target('failed-send'), jsonBody);
      await publish(a, ok(200, 'Synthetic newer confirmed body', stamp+10));
      await assertText(ui, 'Synthetic newer confirmed body');
      await finish(ui, pending, ok(204, '', stamp+9), { retain: true });
      await assertText(ui, 'Synthetic newer confirmed body');

      // Closing/visiting a different task with the same node ID retires the
      // opening. Its initial and failed-state displays are independently true.
      pending = await begin(ui, a, 'GET', target('failed-send'), 'Synthetic newer confirmed body');
      await close(ui); let other = await open(b); await assertText(other, label.idle);
      await finish(null, pending, ok(204, '', stamp+11)); await assertText(other, label.idle);
      const failed = await begin(other, b, 'HEAD', target('B'));
      await finish(other, failed, undefined, { status: 503 }); await assertText(other, label.failed);
      await other.dialog.getByRole('alert').filter({ hasText: t('Execution failed', '执行失败') }).waitFor();
      const retry = await begin(other, b, 'HEAD', target('B'));
      await finish(other, retry, ok(204, '', stamp+12)); await checkEmpty(other, 204);
      assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
      assert.equal(requests.filter(x => x.method === 'PATCH').length, 9);
      assert.equal(requests.filter(x => x.method === 'POST').length, 9);
      await close(other);
      // The receipt was installed at its real canvas owner, not only kept in
      // an ephemeral dialog. The thumbnail uses the same response semantics.
      const card = page.getByTestId('rf__node-' + node(b).id);
      const emptyCard = card.getByText(label.empty, { exact: true });
      await emptyCard.waitFor();
      assert((await hitSamples(emptyCard)).center, 'confirmed empty thumbnail state is not visible');
      assert.equal(await card.getByText(label.old, { exact: true }).count(), 0);
      console.log('GREEN HTTP response states', locale, 'initial, pending, HEAD/204, GET/200 empty, JSON, failed, legacy, newer WS, switched task, shared thumbnail; planned synthetic requests only');
    } finally {
      for (const plan of plans) { plan.patchRelease.resolve('reject'); plan.runRelease.resolve({ status: 503 }); }
      await page.close();
    }
  }
}
