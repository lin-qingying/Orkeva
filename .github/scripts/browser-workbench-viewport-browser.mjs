import assert from 'node:assert/strict';
import { makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const sizes = [
  ['desktop', 'Desktop viewport', '桌面视口', 1280, 800],
  ['tablet', 'Tablet viewport', '平板视口', 768, 1024],
  ['mobile', 'Mobile viewport', '手机视口', 390, 844],
];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const fixtureHTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
body{margin:0;background:#dbeafe;min-height:100vh}
button{position:absolute;top:3px;min-width:46px;height:28px;font:14px sans-serif}
#first{left:3px}#last{right:3px}#bottom{right:3px;bottom:3px;top:auto}
output{position:absolute;top:40px;left:3px}
</style></head><body><button id="first">First</button><button id="last">Last</button><button id="bottom">Bottom</button><output></output>
<script>
window.auditIdentity=Math.random().toString(36);window.auditClicks=[];
for(const item of document.querySelectorAll('button')) item.onclick=()=>auditClicks.push(item.id);
function resizeLabel(){document.querySelector('output').textContent=innerWidth+' × '+innerHeight}
addEventListener('resize',resizeLabel); resizeLabel();
</script></body></html>`;

async function clickCenter(page, control, touch) {
  // No automatic locator scrolling/forced clicking: the user must really
  // have a visible, hit-testable action at the point we activate.
  const h = await hitSamples(control);
  assert(h.center && h.hits >= 4, 'control clipped/covered: ' + JSON.stringify(h));
  const x = (h.rect.left + h.rect.right) / 2, y = (h.rect.top + h.rect.bottom) / 2;
  if (touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
  await paint(page);
}
async function tabTo(page, control, count = 45, chord = 'Tab') {
  const el = await control.elementHandle();
  for (let i = 0; i <= count; i++) {
    if (await page.evaluate(node => document.activeElement === node, el)) return true;
    await page.keyboard.press(chord);
  }
  return false;
}

async function frameMetrics(iframe, endpoint) {
  return iframe.evaluate((f, id) => {
    const doc = f.contentDocument, win = f.contentWindow, r = f.getBoundingClientRect(), target = id && doc?.getElementById(id);
    const b = target?.getBoundingClientRect(), sx = r.width / f.offsetWidth, sy = r.height / f.offsetHeight;
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const scrollers = [];
    for (let el = f.parentElement; el; el = el.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(el), c = el.getBoundingClientRect();
      if (/(?:scroll|auto|hidden|clip)/.test(overflowX)) { clip.left = Math.max(c.left + el.clientLeft, clip.left); clip.right = Math.min(c.left + el.clientLeft + el.clientWidth, clip.right); }
      if (/(?:scroll|auto|hidden|clip)/.test(overflowY)) { clip.top = Math.max(c.top + el.clientTop, clip.top); clip.bottom = Math.min(c.top + el.clientTop + el.clientHeight, clip.bottom); }
      if (/(?:scroll|auto)/.test(overflowX + overflowY)) scrollers.push({
        name: el.getAttribute('aria-label'), left: el.scrollLeft, top: el.scrollTop,
        maxX: el.scrollWidth - el.clientWidth, maxY: el.scrollHeight - el.clientHeight,
      });
    }
    const x = b && r.left + sx * (f.clientLeft + (b.left + b.right) / 2);
    const y = b && r.top + sy * (f.clientTop + (b.top + b.bottom) / 2);
    return {
      width: win?.innerWidth, height: win?.innerHeight, identity: win?.auditIdentity,
      clicks: win?.auditClicks, endpoint: id, x, y, clip, scrollers,
      hit: !!b && document.elementFromPoint(x, y) === f &&
        doc.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2) === target,
    };
  }, endpoint);
}
const axisPosition = (region, axis) => region.evaluate((e, property) => e[property], axis);

// Native Arrow keys can initiate Chromium's compositor scrolling even when
// application/CSS transitions are reduced. Wait on actual stable geometry,
// not a guessed duration or the first changed animation frame.
const stableScroll = region => region.evaluate(async el => {
  let x = el.scrollLeft, y = el.scrollTop, stable = 0;
  const deadline = performance.now() + 3000;
  while (stable < 5) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    const nextX = el.scrollLeft, nextY = el.scrollTop;
    stable = nextX === x && nextY === y ? stable + 1 : 0;
    x = nextX; y = nextY;
    if (performance.now() > deadline) throw new Error('Preview scroll never settled');
  }
  return { x, y, maxX: el.scrollWidth - el.clientWidth, maxY: el.scrollHeight - el.clientHeight };
});

export async function exerciseBrowserWorkbenchViewport(browser, { url, projectRoot }) {
  for (const [locale, width] of [['en-US', 1280], ['zh-CN', 392]]) {
    const touch = width < 500, zh = locale === 'zh-CN', txt = (en, cn) => zh ? cn : en;
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width, height: 865 }, hasTouch: touch });
    const writes = [], hits = [], errors = [], sockets = new Set();
    let explicitReload = false;
    page.on('pageerror', err => errors.push(err.message));
    const taskId = 'browser-viewport-task', nodeId = 'browser-viewport-node', graphId = 'browser-viewport-graph', stamp = 42;
    const addressA = url + '/__viewport_audit__/a.html', addressB = url + '/__viewport_audit__/b.html', screenshot = url + '/__viewport_audit__/shot.svg';
    const project = { id: 'browser-viewport-project', name: 'Viewport audit project', repoPath: projectRoot, defaultModel: '', description: '',
      instructions: '', detectedDocs: [], pinnedFiles: [], taskCount: 1, createdAt: stamp, updatedAt: stamp };
    const task = { id: taskId, projectId: project.id, title: 'Viewport audit task', status: 'idle', pinned: false, archived: false,
      model: '', nodeCount: 1, hasGraph: true, createdAt: stamp, updatedAt: stamp };
    const observation = { id: '463b5ec6-9d0c-47ed-9034-66ab83793bea', taskId, graphId, graphCreatedAt: stamp, nodeId,
      requestedOrigin: url, documentOrigin: url, capturedAt: 901, viewport: 'mobile' };
    const node = { id: nodeId, type: 'tool', nodeKind: 'tool', title: 'Viewport fixture', prompt: '', status: 'failed', config: {
      model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000,
    }, userPositioned: true, position: { x: 100, y: 100 }, activeTools: [], completedTools: [], tokensUsed: 0,
    toolConfig: { toolKind: 'browser', url: addressA, viewport: 'desktop' },
    toolSnapshot: { status: 'error', pageTitle: 'Viewport capture A', httpStatus: 503, latencyMs: 12, browserObservation: observation,
      consoleErrors: Array.from({ length: 28 }, (_, i) => 'TypeError: local-diagnostic-' + i), networkErrors: ['HTTP 503'],
      screenshotUrl: screenshot, ports: [], logTail: [], updatedAt: 901 } };
    const graph = { id: graphId, taskId, title: task.title, repoPath: projectRoot, rootGoal: '', status: 'idle', createdAt: stamp,
      updatedAt: stamp, nodes: [node], edges: [] };
    const panLabels = {
      left: txt('Scroll preview left', '向左滚动预览'), right: txt('Scroll preview right', '向右滚动预览'),
      up: txt('Scroll preview up', '向上滚动预览'), down: txt('Scroll preview down', '向下滚动预览'),
    };
    try {
      const { settings } = await (await page.request.get(url + '/api/settings')).json();
      // Both live pages and the screenshot fixture are synthetic. Block/reject all
      // mutations and unrecognized API routes. No backend browser or fix runs.
      await page.routeWebSocket('**/ws', socket => socket.onMessage(message => {
        const msg = JSON.parse(String(message)); if (msg.type === 'subscribe' && msg.taskId === taskId) sockets.add(socket);
      }));
      await page.route(url + '/__viewport_audit__/**', route => {
        const path = new URL(route.request().url()).pathname; hits.push(path);
        return path.endsWith('.svg') ? route.fulfill({ contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="390" height="844" fill="#94a3b8"/></svg>' })
          : route.fulfill({ contentType: 'text/html', body: fixtureHTML });
      });
      await page.route('**/api/**', route => {
        const req = route.request(), path = new URL(req.url()).pathname;
        if (req.method() !== 'GET') {
          const body = req.postDataJSON(); writes.push([req.method(), path, body]);
          // Only the explicitly requested test probe receives a synthetic
          // config acknowledgement. No transport ever reaches a real backend.
          if (explicitReload && req.method() === 'PATCH' && path === '/api/tasks/' + taskId + '/nodes/' + nodeId) {
            return route.fulfill({ json: { node: { ...node, toolConfig: body.toolConfig } } });
          }
          return route.fulfill({ status: 503, json: { error: 'Synthetic; never executed' } });
        }
        const body = path === '/api/settings' ? { settings: { ...settings, locale, appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } }
          : path === '/api/projects' ? { projects: [project] } : path === '/api/projects/' + project.id ? { project }
            : path === '/api/tasks' ? { tasks: [task] } : path === '/api/tasks/' + taskId ? { task, project, graph, runs: {}, messages: [], chatRevision: 0 }
              : path === '/api/providers' ? { providers: [] } : path === '/api/providers/presets' ? { presets: [] } : path === '/api/catalog/status' ? { status: { modelCount: 0 } } : {};
        return route.fulfill({ json: body });
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const sidebar = page.locator('#workbench-sidebar'), row = button(sidebar, task.title);
      if (!await row.isVisible()) await button(sidebar, project.name).click();
      await row.click();
      const card = page.getByTestId('rf__node-' + nodeId), open = button(card,
        txt('Open workbench: ', '打开交互工作台：') + node.title).filter({ hasText: txt('Open workbench', '打开交互工作台') });
      await open.waitFor();
      if (touch) {
        const collapse = button(page, txt('Collapse sidebar', '收起侧边栏'));
        if (await collapse.isVisible()) await clickCenter(page, collapse, touch);
        await clickCenter(page, button(page, txt('Fit view', '适应视图')), touch);
      }
      await open.focus(); await open.press('Enter');
      const dialog = page.getByRole('dialog', { name: node.title, exact: true });
      const iframe = dialog.locator('iframe[title="Viewport fixture"]');
      await iframe.waitFor(); await page.waitForFunction(el => !!el.contentWindow?.auditIdentity, await iframe.elementHandle());
      const live = dialog.getByRole('region', { name: txt('Live browser preview', '实时浏览器预览'), exact: true });
      await live.waitFor();
      const initial = await frameMetrics(iframe);
      const documentCount = () => hits.filter(p => /\/a\.html$|\/b\.html$/.test(p)).length;
      const screenshotCount = () => hits.filter(p => p.endsWith('/shot.svg')).length;
      assert.equal(documentCount(), 1);
      // The canvas browser node already has a legitimate screenshot thumbnail.
      // The unopened Snapshot itself must not mount a second image.
      const initialShots = screenshotCount();
      assert.equal(await dialog.locator('img[alt="Viewport capture A"]').count(), 0,
        'hidden Snapshot eagerly mounted the unrelated capture');
      const pan = async direction => {
        const control = button(dialog, panLabels[direction]);
        assert(await control.isVisible() && !await control.isDisabled(), 'unavailable pan control ' + direction);
        await clickCenter(page, control, touch);
      };
      // Explicit pan applies through native user activation and its resulting
      // scroll. We then send a real pointer/tap to the transformed child point,
      // not Element.click or scrollIntoView inside the frame.
      async function clickEndpoint(id) {
        let state = await frameMetrics(iframe, id);
        for (let turn = 0; !state.hit && turn < 30; turn++) {
          const { x, y, clip } = state;
          const port = state.scrollers[0];
          // The computed scrollport may include half a device pixel or the
          // adjacent native scrollbar. If the point is not actually hit,
          // make one further real move toward the 8px safety margin.
          const direction = x < clip.left + 8 && port.left > 0 ? 'left'
            : x >= clip.right - 8 && port.left < port.maxX ? 'right'
            : y < clip.top + 8 && port.top > 0 ? 'up'
            : y >= clip.bottom - 8 && port.top < port.maxY ? 'down' : null;
          assert(direction, 'child point covered within preview bounds: ' + JSON.stringify(state));
          await pan(direction);
          state = await frameMetrics(iframe, id);
        }
        assert(state.hit, 'physical iframe endpoint inaccessible: ' + JSON.stringify(state));
        const prior = state.clicks.length;
        if (touch) await page.touchscreen.tap(state.x, state.y); else await page.mouse.click(state.x, state.y);
        await paint(page);
        const after = await frameMetrics(iframe, id);
        assert.equal(after.clicks.length, prior + 1, 'pointer did not reach iframe control: ' + JSON.stringify(state));
        assert.equal(after.clicks.at(-1), id);
        return { x: state.x, y: state.y, scroll: state.scrollers };
      }
      // At fixed 1280x800 there is actual overflow in both modes. Access the
      // named region through Tab, then verify native ArrowRight moves preview,
      // not some underlying canvas/list or a hidden active iframe.
      assert(await tabTo(page, live), 'Live browser preview omitted from real Tab order');
      const oldX = (await stableScroll(live)).x;
      assert.equal(oldX, 0, 'fresh preview unexpectedly started horizontally displaced');
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(({ e, old }) => e.scrollLeft > old, { e: await live.elementHandle(), old: oldX });
      const keyboardScroll = (await stableScroll(live)).x;
      assert(keyboardScroll > oldX);
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(el => el.scrollLeft === 0, await live.elementHandle());
      assert.equal((await stableScroll(live)).x, 0, 'native reverse direction failed to return to the starting coordinate');
      // Reverse Tab goes from the reader back to its own pan controls; it does
      // not transiently enter the embedded page and auto-scroll unrelated child
      // focus into view. This starts the explicit pan at the real leading edge.
      const rightPan = button(dialog, panLabels.right), leftPan = button(dialog, panLabels.left);
      assert(await tabTo(page, rightPan, 45, 'Shift+Tab'), 'right pan is absent from real reverse Tab order');
      let previous = await stableScroll(live);
      assert.equal(previous.x, 0, 'keyboard traversal to pan unexpectedly displaced the preview');
      const keySteps = [];
      for (let i = 0; i < 12 && !await rightPan.isDisabled(); i++) {
        assert(await page.evaluate(el => document.activeElement === el, await rightPan.elementHandle()),
          'keyboard pan lost its owning action before reaching the boundary');
        await page.keyboard.press('Enter');
        await page.waitForFunction(({ e, old }) => e.scrollLeft > old, { e: await live.elementHandle(), old: previous.x });
        const current = await stableScroll(live);
        assert(current.x > previous.x, 'trusted Enter failed to move the actual preview');
        keySteps.push({ from: previous.x, to: current.x, max: current.maxX });
        previous = current;
      }
      assert(await rightPan.isDisabled(), 'keyboard pan could not reach the actual end');
      assert.equal(previous.x, previous.maxX, 'explicit keyboard pan did not settle at the exact scroll boundary');
      assert(await page.evaluate(el => document.activeElement === el, await live.elementHandle()),
        'pan becoming disabled displaced focus out of its owning preview');
      let end = await frameMetrics(iframe);
      assert.equal(end.scrollers[0].left, end.scrollers[0].maxX);
      for (let i = 0; i < 12 && !await leftPan.isDisabled(); i++) await clickCenter(page, leftPan, touch);
      assert(await leftPan.isDisabled());
      // From the named parent region, native Tab must enter the live frame
      // and keyboard activation must reach an ordinary page control.
      assert(await tabTo(page, live), 'could not return to live preview');
      let childFocus;
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        childFocus = await iframe.evaluate(el => document.activeElement === el && el.contentDocument.activeElement?.id);
        if (childFocus === 'first') break;
      }
      assert.equal(childFocus, 'first', 'native Tab did not enter the live frame first button');
      const firstCount = (await frameMetrics(iframe)).clicks.length;
      await page.keyboard.press('Enter'); await paint(page);
      assert.equal((await frameMetrics(iframe)).clicks.length, firstCount + 1);
      assert.equal((await frameMetrics(iframe)).clicks.at(-1), 'first');
      const controls = [];
      for (const [preset, en, cn, expectedWidth, expectedHeight] of sizes) {
        const select = button(dialog, txt(en, cn));
        await clickCenter(page, select, touch);
        await page.waitForFunction(({ el, width, height }) => el.contentWindow.innerWidth === width && el.contentWindow.innerHeight === height,
          { el: await iframe.elementHandle(), width: expectedWidth, height: expectedHeight });
        assert.equal(await select.getAttribute('aria-pressed'), 'true');
        const measured = await frameMetrics(iframe);
        assert.equal(measured.identity, initial.identity, 'viewport preset reloaded live page');
        assert.equal(documentCount(), 1);
        controls.push({ preset, actual: [measured.width, measured.height],
          first: await clickEndpoint('first'), last: await clickEndpoint('last'),
          bottom: await clickEndpoint('bottom'), returned: await clickEndpoint('first') });
      }
      // Capture A belongs to its own viewport and document origin, not the
      // mutable live viewport or typed-unvisited B. Keep the old evidence.
      await clickCenter(page, button(dialog, txt('Desktop viewport', '桌面视口')), touch);
      const address = dialog.getByRole('textbox', { name: txt('Browser address', '浏览器地址') });
      await address.fill(addressB);
      const diagnostics = dialog.getByRole('region', { name: txt('Page Diagnostics', '页面状态与诊断'), exact: true });
      await diagnostics.waitFor();
      const captureLabel = diagnostics.getByText(zh ? /捕获视口：.*390\s*[×x]\s*844/ : /Captured viewport:.*390\s*[×x]\s*844/);
      await captureLabel.waitFor();
      assert((await captureLabel.innerText()).includes(zh ? '手机' : 'Mobile'));
      const diagAx = await diagnostics.ariaSnapshot();
      assert(diagAx.includes('Viewport capture A') && diagAx.includes('503') && diagAx.includes('local-diagnostic-27'));
      assert.equal((await diagnostics.getByText(txt(/Captured page origin:/, /捕获页面来源：/)).innerText()).split(url).length, 2);
      // Diagnostics must be a real, keyboard-reachable overflowing reader.
      // Focus via Tab, then scroll End and verify the last diagnostic's actual
      // center; checking that a clipped element merely exists is insufficient.
      const lastError = diagnostics.getByText('TypeError: local-diagnostic-27', { exact: true });
      const candidateReaders = diagnostics.getByRole('region').or(diagnostics);
      let reader;
      for (let i = 0; i < await candidateReaders.count(); i++) {
        const c = candidateReaders.nth(i);
        if (await c.evaluate(el => el.tabIndex >= 0 && el.scrollHeight > el.clientHeight + 2 && el.textContent.includes('local-diagnostic-27'))) reader = c;
      }
      if (!(await hitSamples(lastError)).center) {
        assert(reader, 'overflowing diagnostic reader lacks a focusable scroll region');
        assert(await tabTo(page, reader), 'diagnostic overflow region inaccessible by Tab');
        await page.keyboard.press('End');
        await page.waitForFunction(el => el.scrollTop >= el.scrollHeight - el.clientHeight - 1, await reader.elementHandle());
        const diagnosticEnd = await stableScroll(reader);
        assert(Math.abs(diagnosticEnd.y - diagnosticEnd.maxY) <= 1, 'diagnostic End did not settle at the actual end');
        // End might reveal diagnostics inside a further accessible scroll
        // container. All actual user access must still result in a real hit.
        assert((await hitSamples(lastError)).center, 'diagnostic End did not reveal final error');
      }
      assert.equal(documentCount(), 1); assert.equal((await frameMetrics(iframe)).identity, initial.identity);
      // Mode switches should retain the same live document; no unvisited B GET
      // or automatic probe. Snapshot asset is the previous capture; width=390.
      await clickCenter(page, button(dialog, txt('Snapshot', '真实截图')), touch);
      const snapshot = dialog.getByRole('region', { name: txt('Browser snapshot preview', '浏览器截图预览'), exact: true });
      await snapshot.waitFor();
      const image = snapshot.getByRole('img', { name: 'Viewport capture A', exact: true });
      await image.waitFor(); await page.waitForFunction(el => el.naturalWidth === 390, await image.elementHandle());
      const snapshotShots = screenshotCount();
      assert.equal(documentCount(), 1); assert(snapshotShots >= initialShots && snapshotShots <= initialShots + 1);
      await clickCenter(page, button(dialog, txt('Live', '实时交互')), touch);
      await page.waitForFunction(el => !!el.getClientRects().length, await iframe.elementHandle());
      const restored = await frameMetrics(iframe);
      assert.equal(restored.identity, initial.identity, 'Snapshot→Live remounted/reloaded the unrelated live page');
      assert.equal(documentCount(), 1); assert.deepEqual(writes, [], 'opening/panning/preset/diagnostic/mode changes attempted PATCH/run/probe');
      const previousCapture = await captureLabel.innerText();
      const passive = { documentCount: documentCount(), writes: writes.length };
      // Now an explicit, different Snapshot-mode Reload is authorized inside
      // this synthetic fixture. PATCH acknowledgement is mocked; run rejected.
      // Hidden Live must NOT navigate or lose its original JS document while B
      // is captured independently. Only a later explicit Live action may open B.
      await clickCenter(page, button(dialog, txt('Snapshot', '真实截图')), touch);
      assert.equal(screenshotCount(), snapshotShots, 'revisiting Snapshot reloaded its unchanged captured asset');
      explicitReload = true;
      const runPath = '/api/tasks/' + taskId + '/nodes/' + nodeId + '/tool/run';
      const rejectedProbe = page.waitForResponse(r => new URL(r.url()).pathname === runPath);
      await clickCenter(page, button(dialog, txt('Reload', '刷新探测')), touch);
      assert.equal((await rejectedProbe).status(), 503);
      assert.equal(writes.length, 2);
      assert.equal(writes[0][0], 'PATCH'); assert.equal(writes[0][2].toolConfig.url, addressB);
      assert.equal(writes[1][0], 'POST'); assert.equal(writes[1][2].url, addressB);
      assert.equal(documentCount(), 1, 'Snapshot-only probe navigated hidden Live iframe');
      assert.equal((await frameMetrics(iframe)).identity, initial.identity);
      assert.equal(await captureLabel.innerText(), previousCapture, 'rejected B probe relabelled the captured A viewport');
      await clickCenter(page, button(dialog, txt('Live', '实时交互')), touch);
      await page.waitForFunction(el => el.contentWindow.location.pathname.endsWith('/b.html') && !!el.contentWindow.auditIdentity, await iframe.elementHandle());
      assert.equal(documentCount(), 2);
      assert.notEqual((await frameMetrics(iframe)).identity, initial.identity);
      assert.equal(writes.length, 2, 'explicitly showing B should not issue an additional probe');
      assert.deepEqual(errors, []);
      console.log('Browser viewport GREEN', locale, width, JSON.stringify({ controls, keyboardScroll, keySteps, passive, capture: previousCapture, explicit: { documentCount: documentCount(), writes: writes.map(w => [w[0], w[1]]) } }));
    } finally { await page.close(); }
  }
}
