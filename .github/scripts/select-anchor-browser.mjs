import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  node => node === document.activeElement, await target.elementHandle());

const focusVisibleIn = (scope, excluded) => scope.evaluate((element, hiddenControl) => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === hiddenControl || !element.contains(active)) return false;
  const rect = active.getBoundingClientRect();
  const x = Math.max(0, rect.left) + (Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) / 2;
  const y = Math.max(0, rect.top) + (Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)) / 2;
  return rect.width > 0 && rect.height > 0 && active.contains(document.elementFromPoint(x, y));
}, excluded);

const isolatedPage = async (browser, url, { locale, width, height, touch = false }) => {
  const page = await browser.newPage({ locale, viewport: { width, height }, reducedMotion: 'reduce', hasTouch: touch });
  page.setDefaultTimeout(10_000);
  await page.context().route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort('blockedbyclient'));
  await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  return page;
};

// Wait for the actual requested/clamped scroll destination and consecutive
// settled frames, not merely the first asynchronous compositor scroll sample.
async function settledScroll(scrollbox, destination) {
  return scrollbox.evaluate(async (element, expected) => {
    let previous = element.scrollTop, stable = 0;
    for (let i = 0; i < 180; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const at = element.scrollTop;
      stable = at === previous && (expected == null || Math.abs(at - expected) <= 1) ? stable + 1 : 0;
      if (stable >= 5) return at;
      previous = at;
    }
    throw new Error('Settings scroll did not settle: ' + JSON.stringify({ at: element.scrollTop, expected }));
  }, destination);
}

function scrollSurface(page, scrollbox) {
  const scrollTop = () => scrollbox.evaluate(element => element.scrollTop);
  const wheel = async delta => {
    const before = await scrollbox.evaluate(element => ({
      old: element.scrollTop, max: element.scrollHeight - element.clientHeight,
    }));
    const destination = Math.max(0, Math.min(before.max, before.old + delta));
    assert(Math.abs(destination - before.old) > 1, 'fixture wheel cannot move its real Settings scrollport');
    const point = await scrollbox.evaluate(element => {
      const r = element.getBoundingClientRect();
      // A narrow popup may cover the original left-side point. Pick an actual
      // hit in the owning scroll pane, never a point over its portal.
      for (const x of [r.left + 28, r.right - 16, r.left + 8, r.right - 6]) {
        for (const y of [(r.top + r.bottom) / 2, r.top + 24, r.bottom - 24]) {
          if (element.contains(document.elementFromPoint(x, y))) return { x, y };
        }
      }
      return null;
    });
    assert(point, 'exterior wheel does not hit the real Settings scroller');
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(({ node, old, destination }) =>
      node.scrollTop !== old && Math.abs(node.scrollTop - destination) <= 1,
    { node: await scrollbox.elementHandle(), old: before.old, destination });
    await settledScroll(scrollbox, destination);
  };
  return { scrollTop, wheel };
}

// Distinguish a real clipped rectangle from sparsely sampled hit tests. A
// 1–3px surviving strip can have zero hits on the old 15/50/85% sample grid.
// The actual overflow client box (excluding border, accounting for scale)
// is the clipping boundary, not the viewport or the outer modal rectangle.
const anchorGeometry = async (target, scrollbox) => target.evaluate((element, pane) => {
  const rect = element.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
  const sx = bounds.width / pane.offsetWidth, sy = bounds.height / pane.offsetHeight;
  const port = { left: bounds.left + pane.clientLeft * sx, top: bounds.top + pane.clientTop * sy };
  const right = port.left + pane.clientWidth * sx, bottom = port.top + pane.clientHeight * sy;
  const leftHit = Math.max(port.left, rect.left, 0), rightHit = Math.min(right, rect.right, innerWidth);
  const topHit = Math.max(port.top, rect.top, 0), bottomHit = Math.min(bottom, rect.bottom, innerHeight);
  const w = Math.max(0, rightHit - leftHit), h = Math.max(0, bottomHit - topHit);
  return { scrollTop: pane.scrollTop, maxScroll: pane.scrollHeight - pane.clientHeight,
    clipTop: port.top, anchorBottom: rect.bottom, anchorHeight: rect.height, scale: sy, width: w, height: h,
    centerHit: h > 0 && w > 0 && element.contains(document.elementFromPoint((leftHit + rightHit) / 2, (topHit + bottomHit) / 2)) };
}, await scrollbox.elementHandle());

function clippingWheel(geometry, gap = 8) {
  const delta = Math.ceil((geometry.anchorBottom - geometry.clipTop + gap) / geometry.scale);
  assert(delta > 0 && geometry.maxScroll - geometry.scrollTop >= delta,
    'fixture lacks real scroll travel to fully clip the launcher: ' + JSON.stringify({ geometry, delta }));
  return delta;
}

const fullyClipped = async (target, scrollbox) => {
  const geometry = await anchorGeometry(target, scrollbox);
  assert(geometry.anchorBottom <= geometry.clipTop && geometry.height === 0 && !geometry.centerHit,
    'wheel did not fully clip the anchor at its actual scrollport: ' + JSON.stringify(geometry));
  assert.equal(await hitCount(target), 0, 'fully clipped anchor is still hit-targetable');
  return geometry;
};

// Bounding boxes alone include clipped content. Sample nine real browser hit
// tests on the anchor so a panel cannot survive a fully hidden trigger.
const hitCount = target => target.evaluate(element => {
  const rect = element.getBoundingClientRect();
  return [0.15, 0.5, 0.85].reduce((sum, y) => sum + [0.15, 0.5, 0.85].filter(x =>
    element.contains(document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y))).length, 0);
});

async function waitForPlacement(target) {
  await target.evaluate(async element => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    const animations = [];
    for (let node = element; node; node = node.parentElement) {
      animations.push(...node.getAnimations().filter(animation =>
        (animation.pending || animation.playState === 'running') &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    }
    await Promise.allSettled(animations.map(animation => animation.finished));
    await frame();
  });
}

async function checkSelectAnchor(browser, { url }, scenario) {
  const { locale, width, height, touch } = scenario;
  const zh = locale === 'zh-CN', tr = (en, cn) => zh ? cn : en;
  const page = await isolatedPage(browser, url, scenario);
  const settingsPath = url + '/api/settings';
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const previous = await page.request.get(settingsPath);
    assert(previous.ok(), await previous.text());
    const { settings: untouched } = await previous.json();
    let settings = { ...untouched, locale, appearance: { ...untouched.appearance, monoFont: 'JetBrains Mono', reduceMotion: true } };
    await page.route(settingsPath, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { settings } });
      if (request.method() !== 'PATCH') return route.abort('blockedbyclient');
      const patch = request.postDataJSON();
      writes.push(patch);
      settings = { ...settings, appearance: { ...settings.appearance, ...patch.appearance } };
      return route.fulfill({ json: { settings } }); // No persisted mutation from any picker event.
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, tr('Settings', '设置')).click();
    const dialog = page.getByRole('dialog', { name: tr('Settings', '设置'), exact: true });
    await button(dialog, tr('General & Appearance', '通用与外观')).click();
    const fontLabel = tr('Monospace font', '代码与终端字体');
    const fontControl = page.getByRole('combobox', { name: fontLabel, exact: true });
    const font = dialog.locator(fontControl);
    const motion = dialog.getByRole('switch', { name: tr('Reduce motion', '减弱动画效果'), exact: true });
    const list = page.getByRole('listbox', { name: fontLabel, exact: true });
    const fira = list.getByRole('option', { name: 'Fira Code', exact: true });
    const scrollbox = dialog.locator('div.overflow-y-auto').filter({ has: fontControl });
    await waitForPlacement(font);
    // Arrange an initially visible anchor. Every tested scroll and activation
    // after this setup is a genuine trusted browser pointer or keyboard input.
    await scrollbox.evaluate((element, { control, offset }) => {
      const clip = element.getBoundingClientRect();
      element.scrollTop += control.getBoundingClientRect().top - (clip.top + offset);
    }, { control: await font.elementHandle(), offset: touch ? 48 : 88 });
    const { scrollTop, wheel } = scrollSurface(page, scrollbox);
    const open = async () => {
      await font.click();
      await list.waitFor();
      await waitForPlacement(list);
      await focused(page, font);
      assert.equal(await font.getAttribute('aria-expanded'), 'true');
      assert.equal(await list.getByRole('option', { name: 'JetBrains Mono', exact: true }).getAttribute('aria-selected'), 'true');
    };

    await open();
    const before = await font.boundingBox(), popupBefore = await list.boundingBox();
    assert(before && popupBefore && await hitCount(font) >= 6, 'font fixture is not initially visible');
    await wheel(24);
    assert(await hitCount(font) >= 6, 'modest wheel accidentally clipped the anchor');
    await list.waitFor();
    await waitForPlacement(list);
    const after = await font.boundingBox(), popupAfter = await list.boundingBox();
    assert(after && popupAfter && before.y - after.y >= 18, 'real wheel did not reposition the font trigger');
    assert(Math.abs((popupAfter.y - popupBefore.y) - (after.y - before.y)) <= 2,
      'the menu failed to follow a trigger that stayed visible: ' + JSON.stringify({ before, after, popupBefore, popupAfter }));
    const visibleScroll = await scrollTop();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'hidden' });
    await focused(page, font);
    await paint(page);
    assert.equal(await scrollTop(), visibleScroll, 'Escape scrolled a still-visible trigger');

    await open();
    const portal = await list.elementHandle();
    const awayBy = clippingWheel(await anchorGeometry(font, scrollbox));
    await wheel(awayBy);
    await fullyClipped(font, scrollbox);
    // Check actual DOM detachment, not just absence from the role tree.
    try { await page.waitForFunction(node => !node.isConnected, portal); }
    catch (error) {
      // Reproduce any hit-targetable orphan against the isolated mock before
      // failing, preserving the old unsafe-click regression assertion.
      if (await list.isVisible() && await hitCount(fira) > 0) {
        const bounds = await fira.boundingBox();
        assert(bounds);
        await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await paint(page);
        assert.deepEqual(writes, [], 'a clipped font trigger left a live dropdown over unrelated Settings controls');
      }
      throw error;
    }
    await list.waitFor({ state: 'hidden' });
    const awayScroll = await scrollTop();
    await paint(page);
    assert(await focusVisibleIn(dialog, await font.elementHandle()), 'closing the clipped popup left focus outside visible Settings');
    assert.equal(await scrollTop(), awayScroll, 'fallback focus scrolled the settings content');
    assert.equal(await hitCount(font), 0, 'fallback focus pulled the hidden trigger into view');
    assert.deepEqual(writes, [], 'scrolling or dismissing committed a font preference');

    await wheel(-awayBy);
    assert(await hitCount(font) >= 6, 'reverse wheel did not bring the trigger back');
    await open();
    await page.keyboard.press('Tab');
    await list.waitFor({ state: 'hidden' });
    await focused(page, motion);
    assert.deepEqual(writes, [], 'Tab away committed a font preference');
    await open();
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === settingsPath && res.request().method() === 'PATCH'),
      touch ? fira.tap() : fira.click(),
    ]);
    assert(response.ok(), await response.text());
    await list.waitFor({ state: 'hidden' });
    await focused(page, font);
    assert.match(await font.innerText(), /Fira Code/);
    assert.deepEqual(writes, [{ appearance: { monoFont: 'Fira Code' } }]);
    const realSettings = await page.request.get(settingsPath);
    assert.deepEqual((await realSettings.json()).settings, untouched, 'the test changed persisted preferences');
    assert.deepEqual(errors, []);
    console.log('Select anchor', locale, width, height, ': real short Settings wheel follows the visible font trigger, closes at 0/9 hits without writes or scroll-back, preserves Escape/Tab, and commits one intentional pointer choice');
  } finally { await page.close(); }
}

async function checkModelSelectAnchor(browser, { url }, scenario) {
  const { locale, width, height, touch } = scenario;
  const zh = locale === 'zh-CN', tr = (en, cn) => zh ? cn : en;
  const page = await isolatedPage(browser, url, scenario);
  const settingsPath = url + '/api/settings';
  const provider = 'local-popover-anchor-fixture';
  const modelName = index => 'Anchor QA model ' + (101 + index);
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const original = await page.request.get(settingsPath);
    assert(original.ok(), await original.text());
    const { settings: untouched } = await original.json();
    // Give the real Settings form substantial scrollable content below the
    // launcher via its normal custom-pool rows. This is local read-only mock
    // configuration, not injected DOM or an executed model. It preserves the
    // original short viewport and avoids depending on a few pixels of font
    // metrics or scrollbar differences to make complete clipping possible.
    let settings = { ...untouched, locale, roleModels: { ...untouched.roleModels, defaultModel: provider + '/example-0' },
      assistantRouting: { ...untouched.assistantRouting, allowAutoModelSelection: true, modelPoolScope: 'custom', customModelPool: [] } };
    await page.route(settingsPath, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { settings } });
      if (request.method() !== 'PATCH') return route.abort('blockedbyclient');
      const patch = request.postDataJSON();
      writes.push(patch);
      settings = { ...settings, roleModels: { ...settings.roleModels, ...patch.roleModels } };
      return route.fulfill({ json: { settings } });
    });
    await page.route(url + '/api/providers', route => {
      if (route.request().method() !== 'GET') return route.abort('blockedbyclient');
      const providers = [{
        id: provider, name: 'Anchor QA models', enabled: true,
        primaryProtocol: 'chat', keys: [], endpoints: { chat: 'http://127.0.0.1:1/mock-only' },
        models: Array.from({ length: 24 }, (_, index) => ({
          id: 'example-' + index, displayName: modelName(index), picked: true,
          limit: {}, capabilities: {}, reasoningConfig: {}, modalities: { input: [], output: [] },
        })),
      }];
      return route.fulfill({ json: { providers } }); // UI catalog only; never registers a provider.
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, tr('Settings', '设置')).click();
    const dialog = page.getByRole('dialog', { name: tr('Settings', '设置'), exact: true });
    await button(dialog, tr('Providers & Models', '供应商与模型')).click();
    const modelControl = button(page, tr('Global default', '全局默认模型'));
    const trigger = dialog.locator(modelControl);
    const panel = page.getByRole('dialog', { name: tr('Select model', '选择模型'), exact: true });
    const search = panel.getByRole('combobox', { name: tr('Search models', '搜索模型'), exact: true });
    const list = panel.getByRole('listbox', { name: tr('Matching models', '匹配模型'), exact: true });
    const scrollbox = dialog.locator('div.overflow-y-auto').filter({ has: modelControl });
    await waitForPlacement(trigger);
    assert.match(await trigger.innerText(), new RegExp(modelName(0)));
    await scrollbox.evaluate((element, control) => {
      const clip = element.getBoundingClientRect();
      element.scrollTop += control.getBoundingClientRect().top - (clip.top + 88);
    }, await trigger.elementHandle());
    const { scrollTop, wheel } = scrollSurface(page, scrollbox);
    const open = async () => {
      await trigger.click();
      await panel.waitFor();
      await waitForPlacement(panel);
      await focused(page, search);
      await list.getByRole('option', { name: modelName(0), exact: true }).waitFor();
    };

    await open();
    const exteriorStart = await scrollTop();
    const contents = await list.boundingBox();
    assert(contents && await list.evaluate(node => node.scrollHeight - node.clientHeight > 100), 'model list did not truly overflow');
    const inside = { x: contents.x + contents.width / 2, y: contents.y + contents.height / 2 };
    assert(await list.evaluate((node, { x, y }) => node.contains(document.elementFromPoint(x, y)), inside));
    await page.mouse.move(inside.x, inside.y);
    await page.mouse.wheel(0, 94);
    await page.waitForFunction(node => node.scrollTop > 45, await list.elementHandle());
    await settledScroll(list);
    assert(await panel.isVisible(), 'actual model-list wheel dismissed its own popup');
    await focused(page, search);
    assert.equal(await scrollTop(), exteriorStart, 'internal model-list wheel scrolled the owning settings section');
    if (touch) {
      // A true touchscreen swipe belongs to the popup list, not the Settings
      // owner. Do not simulate scrollTop or dispatch an artificial wheel.
      const line = await list.evaluate(node => {
        const r = node.getBoundingClientRect(), x = (r.left + r.right) / 2;
        const y0 = r.bottom - 12, y1 = r.top + 12;
        return { x, y0, y1, hit: node.contains(document.elementFromPoint(x, y0)) };
      });
      assert(line.hit && line.y0 - line.y1 > 50, 'fixture lacks a real touch scroll gesture in the model list');
      const old = await list.evaluate(node => node.scrollTop);
      const session = await page.context().newCDPSession(page);
      try {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: line.x, y: line.y0 }] });
        for (let step = 1; step <= 12; step++) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
            touchPoints: [{ x: line.x, y: line.y0 + (line.y1 - line.y0) * step / 12 }] });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } finally { await session.detach(); }
      await page.waitForFunction(({ node, old }) => node.scrollTop > old, { node: await list.elementHandle(), old });
      const touched = await settledScroll(list);
      assert(touched > old, 'touch gesture did not scroll the model list');
      console.log('Model picker list touch scroll', locale, JSON.stringify({ old, touched, ownerScroll: await scrollTop() }));
      assert(await panel.isVisible(), 'touching the owned model list dismissed its popup');
      await focused(page, search);
      assert.equal(await scrollTop(), exteriorStart, 'internal model-list swipe scrolled its Settings owner');
    }
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await focused(page, trigger);
    assert.equal(await scrollTop(), exteriorStart, 'Escape scrolled a visible model trigger');

    await open();
    const portal = await panel.elementHandle();
    const initialGeometry = await anchorGeometry(trigger, scrollbox);
    // The previous 844x390 fixture ran out of scroll range with a genuine
    // 1.75px visible strip, although all nine samples missed it. Prove the
    // partial-visible and fully-clipped behaviors separately by real wheel.
    clippingWheel(initialGeometry);
    const partialBy = Math.round((initialGeometry.anchorBottom - initialGeometry.clipTop - 2.5) / initialGeometry.scale);
    await wheel(partialBy);
    const strip = await anchorGeometry(trigger, scrollbox);
    assert(strip.height >= 1 && strip.height < strip.anchorHeight * 0.15 && strip.centerHit,
      'fixture did not leave an actually hittable sub-sample strip: ' + JSON.stringify(strip));
    assert.equal(await hitCount(trigger), 0, 'partial strip fixture no longer reproduces the old nine-point blind spot');
    assert(await panel.isVisible(), 'partially visible model launcher lost its live search dialog');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    await focused(page, search);
    assert.deepEqual(writes, []);
    const remaining = clippingWheel(strip);
    const awayBy = partialBy + remaining;
    await wheel(remaining);
    const clipped = await fullyClipped(trigger, scrollbox);
    await page.waitForFunction(node => !node.isConnected, portal);
    assert.equal(await panel.isVisible(), false, 'clipped model launcher left a live search dialog');
    const awayScroll = await scrollTop();
    await paint(page);
    assert(await focusVisibleIn(dialog, await trigger.elementHandle()), 'clipping the model popup did not restore visible Settings focus');
    assert.equal(await scrollTop(), awayScroll, 'model-clipping recovery scrolled the form back to its hidden trigger');
    assert.equal(await hitCount(trigger), 0, 'recovery dragged the hidden model control back into view');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(writes, [], 'clipping or dismissing the model dropdown attempted to save Settings');

    await wheel(-awayBy);
    await open();
    const next = list.getByRole('option', { name: modelName(3), exact: true });
    await search.fill(modelName(3));
    const [response] = await Promise.all([
      page.waitForResponse(result => result.url() === settingsPath && result.request().method() === 'PATCH'),
      touch ? next.tap() : next.click(),
    ]);
    assert(response.ok(), await response.text());
    await panel.waitFor({ state: 'hidden' });
    await focused(page, trigger);
    assert.match(await trigger.innerText(), new RegExp(modelName(3)));
    assert.deepEqual(writes, [{ roleModels: { defaultModel: provider + '/example-3' } }]);
    assert.deepEqual((await (await page.request.get(settingsPath)).json()).settings, untouched);
    assert.deepEqual(errors, []);
    console.log('Model picker anchor', locale, width, height, JSON.stringify({ strip, clipped }), ': genuine internal list wheel retains focus; exterior wheel retires a clipped search popup without a write or forced scroll; a fresh deliberate selection commits once');
  } finally { await page.close(); }
}

export async function exerciseSelectAnchor(browser, options) {
  for (const scenario of [
    { locale: 'en-US', width: 844, height: 390 },
    { locale: 'zh-CN', width: 392, height: 430, touch: true },
  ]) await checkSelectAnchor(browser, options, scenario);
}

export async function exerciseModelSelectAnchor(browser, options) {
  for (const scenario of [
    { locale: 'en-US', width: 844, height: 390 },
    { locale: 'en-US', width: 1280, height: 390 },
    { locale: 'zh-CN', width: 392, height: 430, touch: true },
  ]) await checkModelSelectAnchor(browser, options, scenario);
}
