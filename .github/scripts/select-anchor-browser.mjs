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

const isolatedPage = async (browser, url) => {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 844, height: 390 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  await page.context().route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort('blockedbyclient'));
  await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  return page;
};

function scrollSurface(page, scrollbox) {
  const scrollTop = () => scrollbox.evaluate(element => element.scrollTop);
  const wheel = async delta => {
    const old = await scrollTop();
    const clip = await scrollbox.boundingBox();
    assert(clip);
    const point = { x: clip.x + 28, y: clip.y + clip.height / 2 };
    assert(await scrollbox.evaluate((element, { x, y }) =>
      element.contains(document.elementFromPoint(x, y)), point), 'exterior wheel does not hit the real Settings scroller');
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(({ node, old }) => node.scrollTop !== old, { node: await scrollbox.elementHandle(), old });
    await paint(page);
  };
  return { scrollTop, wheel };
}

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

export async function exerciseSelectAnchor(browser, { url }) {
  const page = await isolatedPage(browser, url);
  const settingsPath = url + '/api/settings';
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const previous = await page.request.get(settingsPath);
    assert(previous.ok(), await previous.text());
    const { settings: untouched } = await previous.json();
    let settings = { ...untouched, locale: 'en-US', appearance: { ...untouched.appearance, monoFont: 'JetBrains Mono', reduceMotion: true } };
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
    await button(page, 'Settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(dialog, 'General & Appearance').click();
    const fontControl = page.getByRole('combobox', { name: 'Monospace font', exact: true });
    const font = dialog.locator(fontControl);
    const motion = dialog.getByRole('switch', { name: 'Reduce motion', exact: true });
    const list = page.getByRole('listbox', { name: 'Monospace font', exact: true });
    const fira = list.getByRole('option', { name: 'Fira Code', exact: true });
    const scrollbox = dialog.locator('div.overflow-y-auto').filter({ has: fontControl });
    await waitForPlacement(font);
    // Arrange an initially visible anchor. Every tested scroll and activation
    // after this setup is a genuine trusted browser pointer or keyboard input.
    await scrollbox.evaluate((element, control) => {
      const clip = element.getBoundingClientRect();
      element.scrollTop += control.getBoundingClientRect().top - (clip.top + 88);
    }, await font.elementHandle());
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
    const opened = await font.boundingBox(), clip = await scrollbox.boundingBox();
    assert(opened && clip);
    const awayBy = Math.ceil(opened.y + opened.height - clip.y + 5);
    await wheel(awayBy);
    assert.equal(await hitCount(font), 0, 'real wheel did not fully clip the trigger');
    // If a regression leaves a hit-targetable orphan portal, reproduce its
    // unsafe click against the isolated mock before failing. It cannot save
    // anything to the actual application settings.
    if (await list.isVisible() && await hitCount(fira) > 0) {
      const bounds = await fira.boundingBox();
      assert(bounds);
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await paint(page);
      assert.deepEqual(writes, [], 'a clipped font trigger left a live dropdown over unrelated Settings controls');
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
      fira.click(),
    ]);
    assert(response.ok(), await response.text());
    await list.waitFor({ state: 'hidden' });
    await focused(page, font);
    assert.match(await font.innerText(), /Fira Code/);
    assert.deepEqual(writes, [{ appearance: { monoFont: 'Fira Code' } }]);
    const realSettings = await page.request.get(settingsPath);
    assert.deepEqual((await realSettings.json()).settings, untouched, 'the test changed persisted preferences');
    assert.deepEqual(errors, []);
    console.log('Select anchor: real short Settings wheel follows the visible font trigger, closes at 0/9 hits without writes or scroll-back, preserves Escape/Tab, and commits one intentional pointer choice');
  } finally { await page.close(); }
}

export async function exerciseModelSelectAnchor(browser, { url }) {
  const page = await isolatedPage(browser, url);
  const settingsPath = url + '/api/settings';
  const provider = 'local-popover-anchor-fixture';
  const modelName = index => 'Anchor QA model ' + (101 + index);
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const original = await page.request.get(settingsPath);
    assert(original.ok(), await original.text());
    const { settings: untouched } = await original.json();
    let settings = { ...untouched, locale: 'en-US', roleModels: { ...untouched.roleModels, defaultModel: provider + '/example-0' } };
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
    await button(page, 'Settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(dialog, 'Providers & Models').click();
    const modelControl = button(page, 'Global default');
    const trigger = dialog.locator(modelControl);
    const panel = page.getByRole('dialog', { name: 'Select model', exact: true });
    const search = panel.getByRole('combobox', { name: 'Search models', exact: true });
    const list = panel.getByRole('listbox', { name: 'Matching models', exact: true });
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
    await paint(page);
    assert(await panel.isVisible(), 'actual model-list wheel dismissed its own popup');
    await focused(page, search);
    assert.equal(await scrollTop(), exteriorStart, 'internal model-list wheel scrolled the owning settings section');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await focused(page, trigger);
    assert.equal(await scrollTop(), exteriorStart, 'Escape scrolled a visible model trigger');

    await open();
    const opened = await trigger.boundingBox(), clip = await scrollbox.boundingBox();
    assert(opened && clip);
    const awayBy = Math.ceil(opened.y + opened.height - clip.y + 8);
    await wheel(awayBy);
    assert.equal(await hitCount(trigger), 0, 'real settings wheel did not fully clip the model launcher');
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
      next.click(),
    ]);
    assert(response.ok(), await response.text());
    await panel.waitFor({ state: 'hidden' });
    await focused(page, trigger);
    assert.match(await trigger.innerText(), new RegExp(modelName(3)));
    assert.deepEqual(writes, [{ roleModels: { defaultModel: provider + '/example-3' } }]);
    assert.deepEqual((await (await page.request.get(settingsPath)).json()).settings, untouched);
    assert.deepEqual(errors, []);
    console.log('Model picker anchor: genuine internal list wheel retains focus; exterior wheel retires a clipped search popup without a write or forced scroll; a fresh deliberate selection commits once');
  } finally { await page.close(); }
}
