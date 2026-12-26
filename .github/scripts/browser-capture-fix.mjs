import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
export async function exerciseBrowserCaptureFix(browser, { url, projectRoot }, { locale, width, legacy = false }) {
  const zh = locale === 'zh-CN', page = await makeIsolatedPage(browser, url, { viewport: { width, height: 865 }, locale });
  const taskId = 'capture-task', nodeId = 'capture-node', graphId = 'capture-graph', stamp = 45;
  const project = { id: 'capture-project', name: 'Capture project', repoPath: projectRoot, pinnedFiles: [], detectedDocs: [],
    instructions: '', defaultModel: '', description: '', taskCount: 1, createdAt: stamp, updatedAt: stamp };
  const task = { id: taskId, title: 'Capture task', projectId: project.id, status: 'idle', hasGraph: true, pinned: false,
    archived: false, model: '', nodeCount: 1, createdAt: stamp, updatedAt: stamp };
  const o = { id: '39516728-1d2d-44d4-98ff-c9efffc29db8', taskId, graphId, graphCreatedAt: stamp, nodeId,
    requestedOrigin: 'https://start.invalid', documentOrigin: 'https://observed.invalid', capturedAt: 901, viewport: 'mobile' };
  const node = { id: nodeId, title: 'Capture browser', type: 'tool', nodeKind: 'tool', status: 'failed', prompt: '', position: {x:100,y:100},
    userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
    toolConfig: { toolKind: 'browser', url: 'https://start.invalid/a?private=1', viewport: 'desktop' },
    toolSnapshot: { status: 'error', httpStatus: 500, pageTitle: 'Captured A', consoleErrors: ['Only A had this private exception'],
      networkErrors: ['HTTP 500'], ports: [], logTail: [], browserObservation: o, updatedAt: 901 } };
  const graph = { id: graphId, taskId, title: task.title, rootGoal: '', repoPath: projectRoot, status: 'idle', createdAt: stamp,
    updatedAt: stamp, nodes: [node], edges: [] };
  const writes = [], errors = [], sockets = new Set(), arrived = Promise.withResolvers(), finish = Promise.withResolvers();
  page.on('pageerror', err => errors.push(err.message));
  try {
    const { settings } = await (await page.request.get(url + '/api/settings')).json();
    await page.routeWebSocket('**/ws', socket => socket.onMessage(msg => {
      const event = JSON.parse(String(msg)); if (event.type === 'subscribe' && event.taskId === taskId) sockets.add(socket);
    }));
    // The iframe, all reads and all mutations are intercepted. No probe, append or auto-run executes.
    await page.route('https://*.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<button id="page-first">First inert control</button><button id="page-last">Last inert control</button>' }));
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'GET') {
        const body = path === '/api/settings' ? { settings: { ...settings, locale,
          appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } }
          : path === '/api/tasks' ? { tasks: [task] } : path === '/api/projects' ? { projects: [project] }
          : path === '/api/projects/' + project.id ? { project } : path === '/api/tasks/' + taskId
          ? { task, project, graph, runs: {}, messages: [], chatRevision: 0 } : {};
        return route.fulfill({ json: body });
      }
      writes.push([req.method(), path, req.postDataJSON()]);
      if (path.endsWith('/append')) { arrived.resolve(); await finish.promise; }
      return route.fulfill({ status: 503, json: { error: 'Synthetic; nothing executed' } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar'), row = btn(sidebar, task.title);
    if (!await row.isVisible()) await btn(sidebar, project.name).click();
    await row.click();
    const card = page.getByTestId('rf__node-' + nodeId);
    const open = btn(card, (zh ? '打开交互工作台：' : 'Open workbench: ') + node.title).filter({hasText: zh ? '打开交互工作台' : 'Open workbench'});
    await open.waitFor();
    if (width < 500) {
      const collapse = btn(page, zh ? '收起侧边栏' : 'Collapse sidebar');
      if (await collapse.isVisible()) await collapse.click();
      const fit = btn(page, zh ? '适应视图' : 'Fit view'); if (await fit.isVisible()) await fit.click();
    }
    await open.focus(); const opener = await open.elementHandle(); await open.press('Enter');
    const dialog = page.getByRole('dialog', { name: node.title }), address = dialog.getByRole('textbox', { name: zh ? '浏览器地址' : 'Browser address' });
    await dialog.getByText('Only A had this private exception', { exact: true }).waitFor();
    await address.fill('https://unvisited.invalid/private-path?secret=query');
    const fix = btn(dialog, zh ? '发给修复节点' : 'Send to Fix');
    assert((await hitSamples(fix)).center, 'Fix control must have a reachable center');
    const response = page.waitForResponse(r => r.url().endsWith('/append'), { timeout: 30000 });
    void response.catch(() => {});
    await fix.dblclick(); await arrived.promise;
    assert.equal(writes.length, 1);
    const body = writes[0][2];
    if (legacy) {
      assert.match(body.prompt, /unvisited.invalid\/private-path\?secret=query/);
      console.log('RED', locale, width, 'fix named unvisited draft while showing A');
    } else {
      // A pending, explanatory aria-disabled button remains a native Tab
      // stop. The previous shared Dialog trap omitted it and wrapped too soon.
      const close = btn(dialog, zh ? '关闭' : 'Close');
      await fix.waitFor(); assert.equal(await fix.getAttribute('aria-disabled'), 'true');
      assert(await fix.evaluate(el => !el.disabled && el.tabIndex >= 0));
      await close.focus(); await page.keyboard.press('Shift+Tab'); await focused(page, fix);
      assert((await hitSamples(fix)).center);
      await page.keyboard.press('Tab'); await focused(page, close);
      await page.keyboard.press('Shift+Tab'); await focused(page, fix);
      if (width === 1280) {
        // Short diagnostics contributes no extra passive reading tab stop.
        // Genuine reverse Tab leaves the parent and enters the actual
        // browser content, and forward Tab comes back to the pending action.
        const diagnostics = dialog.getByRole('region', { name: 'Page Diagnostics' });
        assert.equal(await diagnostics.evaluate(el => el.tabIndex), -1);
        const frame = page.frames().find(candidate => candidate.url().startsWith('https://start.invalid/'));
        assert(frame, 'real nested fixture frame not loaded');
        await page.keyboard.press('Shift+Tab');
        await frame.waitForFunction(() => document.activeElement?.id === 'page-last');
        await page.keyboard.press('Tab'); await focused(page, fix);
      }
      assert.equal(writes.length, 1, 'keyboard traversal activated the pending action');
      assert.equal(body.expectedBrowserObservationId, o.id);
      assert.equal(body.edgeKind, 'derives');
      assert.match(body.prompt, /Document origin: https:\/\/observed.invalid/);
      assert.match(body.prompt, /HTTP 500/);
      assert.match(body.prompt, /Viewport: mobile/);
      assert.doesNotMatch(JSON.stringify(body), /unvisited|private-path|private exception|private=|secret=query/);
      // A new graph observation arrives before the old fix ACK. The obsolete ACK must stay silent.
      assert(sockets.size);
      node.toolSnapshot = { ...node.toolSnapshot, pageTitle: 'Legacy capture', browserObservation: undefined };
      for (const socket of sockets) socket.send(JSON.stringify({ type: 'graph.patched', taskId, graphId,
        timestamp: Date.now(), upsertNodes: [node] }));
      await dialog.getByText(/Legacy capture/).waitFor(); assert(await fix.isDisabled());
      await dialog.getByText(zh ? /此记录的来源未确认/ : /Capture source unconfirmed/).waitFor();
    }
    finish.resolve(); await response; await paint(page);
    if (!legacy) {
      assert.equal(await dialog.getByRole('alert').count(), 0, 'old result leaked into new capture');
      // A clean short capture has no diagnostic action or scroll Tab stop:
      // the real cross-origin frame is now the final native target. Its
      // inner key events cannot bubble to the parent. Only a native boundary
      // can return genuine Last→Tab to the first modal control.
      node.toolSnapshot = { ...node.toolSnapshot, status: 'ok', httpStatus: 200, pageTitle: 'Clean captured fixture',
        consoleErrors: [], networkErrors: [], browserObservation: { ...o, id: 'cac31073-ddf4-4f5d-b604-c8b5a0cba280', capturedAt: 902 }, updatedAt: 902 };
      for (const socket of sockets) socket.send(JSON.stringify({ type: 'graph.patched', taskId, graphId,
        timestamp: Date.now(), upsertNodes: [node] }));
      await dialog.getByText(/Clean captured fixture/).waitFor();
      assert.equal(await fix.count(), 0);
      const cleanDiagnostics = dialog.getByRole('region', { name: zh ? '页面状态与诊断' : 'Page Diagnostics' });
      assert.equal(await cleanDiagnostics.evaluate(el => el.tabIndex), -1);
      const guard = dialog.locator('[data-dialog-tab-boundary="after"]');
      await guard.waitFor();
      assert.equal(await guard.getAttribute('aria-hidden'), 'true');
      assert.equal(await dialog.locator('[data-dialog-tab-boundary="before"]').count(), 0);
      const close = btn(dialog, zh ? '关闭' : 'Close');
      const iframe = dialog.locator('iframe[title="Capture browser"]');
      const iframeHandle = await iframe.elementHandle();
      const nested = page.frames().find(candidate => candidate.url().startsWith('https://start.invalid/'));
      assert(nested);
      await close.focus(); await page.keyboard.press('Shift+Tab');
      await page.waitForFunction(element => document.hasFocus() && document.activeElement === element, iframeHandle);
      for (let i = 0; i < 4 && await nested.evaluate(() => document.activeElement?.id !== 'page-last'); i++) {
        await page.keyboard.press('Tab');
        await page.waitForFunction(element => document.hasFocus() && document.activeElement === element, iframeHandle);
      }
      assert.equal(await nested.evaluate(() => document.activeElement?.id), 'page-last');
      await page.keyboard.press('Tab');
      await focused(page, close);
      assert(await page.evaluate(() => document.hasFocus()), 'nested boundary moved focus outside document');
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(element => document.activeElement === element, opener);
    }
    assert.deepEqual(errors, []); assert.equal(writes.length, 1);
    console.log(legacy ? 'Baseline observed' : 'GREEN', locale, width, 'no probe, node or model executed');
  } finally { finish.resolve(); await page.close(); }
}
