import assert from 'node:assert/strict';
import { makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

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

export async function exerciseBrowserPreviewRapidPan(browser, { url, projectRoot }) {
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
      const rightPan = button(dialog, panLabels.right), leftPan = button(dialog, panLabels.left);
      const docCount = documentCount();
      const readyPreview = () => live.evaluate(el => ({ x: el.scrollLeft, y: el.scrollTop, maxX: el.scrollWidth - el.clientWidth,
        maxY: el.scrollHeight - el.clientHeight, width: el.clientWidth }));
      const steps = [];
      async function rewind() {
        for (let i = 0; i < 12 && !await leftPan.isDisabled(); i++) await clickCenter(page, leftPan, touch);
        assert.equal((await stableScroll(live)).x, 0);
        assert(await tabTo(page, live), 'preview is no longer reachable after user reversal');
      }
      // Use the genuine UI action's physical center. Unlike the normal
      // endpoint test, do not wait for paint between the rapid pointer events.
      // Old compositor scroll can continue AFTER a pan seemingly reaches max;
      // sample every native scroll event and wait at least 450ms before truth.
      async function rapidRun(pointerKind, trial) {
        await rewind();
        const geo = await readyPreview();
        const pointer = await hitSamples(rightPan);
        assert(pointer.center);
        const x = (pointer.rect.left + pointer.rect.right) / 2, y = (pointer.rect.top + pointer.rect.bottom) / 2;
        const trace = await live.evaluateHandle(el => {
          const data = [], onScroll = () => data.push({ t: Math.round(performance.now()), x: el.scrollLeft, y: el.scrollTop,
            owner: document.activeElement?.getAttribute('aria-label') });
          el.addEventListener('scroll', onScroll, { passive: true });
          return { data, onScroll, el };
        });
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(el => el.scrollLeft > 0, await live.elementHandle());
        const nativeMovement = await axisPosition(live, 'scrollLeft');
        // Deliberately replace the earlier direction immediately, not after
        // its animation settled. Preserve the previous action timing.
        await page.keyboard.press('ArrowLeft');
        const step = Math.max(32, Math.floor(geo.width * 0.75));
        const clickPositions = [];
        for (let i = 0; i < Math.ceil(geo.maxX / step); i++) {
          if (pointerKind === 'touch') await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
          clickPositions.push(await axisPosition(live, 'scrollLeft'));
        }
        const reached = await readyPreview();
        // Let the prior compositor animation fully expire, not just dispatch.
        await page.waitForTimeout(450);
        const settled = await stableScroll(live);
        const events = await page.evaluate(({ data, onScroll, el }) => {
          el.removeEventListener('scroll', onScroll);
          return data;
        }, trace);
        const state = { locale, pointerKind, trial, nativeMovement, clickPositions, reached, settled,
          disabled: await rightPan.isDisabled(), focus: await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), events };
        console.log('Rapid browser pan', JSON.stringify(state));
        assert(clickPositions.includes(geo.maxX) || reached.x === geo.maxX, 'rapid pan never reached its exact endpoint: ' + JSON.stringify(state));
        assert.equal(settled.x, geo.maxX, 'new explicit pan lost its true endpoint after older keyboard motion: ' + JSON.stringify(state));
        assert(state.disabled, 'right pan resurrected after reaching the endpoint');
        assert(await page.evaluate(el => document.activeElement === el, await live.elementHandle()), 'boundary focus escaped its own preview');
        // The next genuine opposite key must immediately have authority to
        // scroll away. A permanent pin/reapply loop would fail this.
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(({ el, max }) => el.scrollLeft < max, { el: await live.elementHandle(), max: geo.maxX });
        const reverse = await stableScroll(live);
        assert(reverse.x < geo.maxX && !await rightPan.isDisabled(), 'new reverse key cannot take over');
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(el => el.scrollLeft === el.scrollWidth - el.clientWidth, await live.elementHandle());
        assert.equal((await stableScroll(live)).x, geo.maxX, 'next direction failed to recover the boundary');
        steps.push({ pointerKind, trial, reached: reached.x, settled: settled.x, reverse: reverse.x, max: geo.maxX });
      }
      // Repeat the real rapid sequence; the previous bug depends on the OS
      // compositor frame phase and must not pass merely by winning one race.
      for (let trial = 0; trial < 3; trial++) await rapidRun('mouse', trial);
      if (touch) await rapidRun('touch', 0);
      // A genuine wheel while at the boundary should take over immediately.
      // Use the visual right gutter, not a child iframe or scripted scrollBy.
      const gutter = await live.evaluate(el => {
        const r = el.getBoundingClientRect(), x = r.left + el.clientLeft + el.clientWidth - 3, y = (r.top + r.bottom) / 2;
        const target = document.elementFromPoint(x, y);
        return {x,y,host: !!target && el.contains(target) && target.tagName !== 'IFRAME'};
      });
      assert(gutter.host, 'fixture lacks a physical scroll-port gutter');
      const beforeWheel = await readyPreview();
      await page.mouse.move(gutter.x, gutter.y); await page.mouse.wheel(-120, 0);
      await page.waitForFunction(({ el, old }) => el.scrollLeft < old, { el: await live.elementHandle(), old: beforeWheel.x });
      const wheel = await stableScroll(live);
      assert(wheel.x < beforeWheel.x && !await rightPan.isDisabled(), 'new wheel input was ignored or pinned away');
      await clickCenter(page, rightPan, touch);
      assert.equal((await stableScroll(live)).x, beforeWheel.maxX);
      // True touchscreen gesture starting in the outer scrollport gutter
      // moves the vertical axis without asking the embedded page to do so.
      if (touch) {
        const sess = await page.context().newCDPSession(page);
        const line = await live.evaluate(el => {
          const r = el.getBoundingClientRect(), x = r.left + el.clientLeft + el.clientWidth - 3;
          const y0 = r.bottom - 30, y1 = r.top + 30;
          const target = document.elementFromPoint(x, y0);
          return { x, y0, y1, host: !!target && el.contains(target) && target.tagName !== 'IFRAME' };
        });
        assert(line.host && line.y0-line.y1>50,'fixture has no actual touch-scrolling gutter');
        const oldY = (await readyPreview()).y;
        await sess.send('Input.dispatchTouchEvent', { type:'touchStart',touchPoints:[{x:line.x,y:line.y0}] });
        for(let i=1;i<=12;i++) {
          await sess.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:line.x,y:line.y0+(line.y1-line.y0)*i/12}]});
          await page.waitForTimeout(17);
        }
        await sess.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await page.waitForFunction(({ el, old }) => el.scrollTop > old, { el: await live.elementHandle(), old: oldY });
        const nativeTouch = await stableScroll(live);
        assert(nativeTouch.y > oldY, 'genuine touch did not take ownership of the preview');
        console.log('Rapid browser pan touchscreen takeover',locale,JSON.stringify({oldY,to:nativeTouch.y}));
        await sess.detach();
      }
      // Real repeats are separate trusted keydown events. Verify the
      // focused reader keeps moving at the same ordinary pixel step, rather
      // than treating auto-repeat as a one-shot command. Record but do not
      // intercept trusted DOM input for modifier/iframe isolation.
      await rewind();
      const observation = await live.evaluateHandle(el => {
        const events = [], observe = e => {
          const item = {key:e.key,repeat:e.repeat,shift:e.shiftKey,trusted:e.isTrusted,prevented:null};
          events.push(item);setTimeout(()=>{item.prevented=e.defaultPrevented},0);
        };
        el.addEventListener('keydown',observe);
        return {events,observe,el};
      });
      await page.keyboard.down('ArrowRight');
      const repeatOne = await axisPosition(live,'scrollLeft');
      await page.keyboard.down('ArrowRight');
      const repeatTwo = await axisPosition(live,'scrollLeft');
      await page.keyboard.up('ArrowRight');
      const repeatSettled = await stableScroll(live);
      assert.equal(repeatOne,40,'first trusted keydown did not move one standard reading step');
      assert.equal(repeatTwo,80,'trusted repeated keydown did not move another step');
      assert.equal(repeatSettled.x,80);
      await page.keyboard.press('Shift+ArrowRight'); await paint(page);
      await page.waitForFunction(({events})=>events.length>=3&&events.every(e=>e.prevented!==null),observation);
      const readEvents = await page.evaluate(({events})=>events,observation);
      assert.deepEqual(readEvents.slice(0,2).map(e=>[e.key,e.repeat,e.trusted,e.prevented]),
        [['ArrowRight',false,true,true],['ArrowRight',true,true,true]]);
      assert.deepEqual([readEvents.at(-1).key,readEvents.at(-1).shift,readEvents.at(-1).prevented],['ArrowRight',true,false],
        'modified reading key was incorrectly consumed by the parent');
      const frame = await (await iframe.elementHandle()).contentFrame();
      await frame.evaluate(()=>{window.readingAudit=[];addEventListener('keydown',e=>{
        const v={key:e.key,trusted:e.isTrusted,prevented:null};readingAudit.push(v);setTimeout(()=>{v.prevented=e.defaultPrevented},0);
      })});
      let childFocus;
      for(let i=0;i<6;i++){
        await page.keyboard.press('Tab');
        childFocus = await frame.evaluate(()=>document.activeElement?.id);
        if(childFocus==='first')break;
      }
      assert.equal(childFocus,'first','ordinary Tab could not enter the embedded document');
      await page.keyboard.press('ArrowRight');
      await frame.waitForFunction(()=>readingAudit.some(e=>e.key==='ArrowRight'&&e.prevented!==null));
      assert.deepEqual(await frame.evaluate(()=>readingAudit.filter(e=>e.key==='ArrowRight')), [{key:'ArrowRight',trusted:true,prevented:false}],
        'parent reading keyboard handling leaked into embedded content');
      const clicksBefore = await frame.evaluate(()=>auditClicks.length);
      await page.keyboard.press('Enter');
      assert.equal(await frame.evaluate(()=>auditClicks.length),clicksBefore+1,'embedded native button Enter did not activate normally');
      const afterEvents=await page.evaluate(({events,observe,el})=>{el.removeEventListener('keydown',observe);return events},observation);
      assert.equal(afterEvents.filter(e=>e.key==='ArrowRight').length,3,'embedded key escaped into the parent reading owner');
      console.log('Rapid browser preview repeat/modifier/iframe isolation',locale,JSON.stringify({repeatOne,repeatTwo,repeatSettled,events:readEvents}));
      assert.equal(documentCount(),docCount,'rapid input reloaded live document');
      assert.equal((await frameMetrics(iframe)).identity,initial.identity);
      assert.deepEqual(writes,[],'rapid/pan/keyboard interaction executed or persisted a tool');
      assert.deepEqual(errors,[]);
      assert.equal(await page.getByRole('dialog').count(),1,'a global shortcut escaped preview input ownership');
      console.log('Rapid browser preview GREEN',locale,width,JSON.stringify(steps));
    } finally { await page.close(); }
  }
}
