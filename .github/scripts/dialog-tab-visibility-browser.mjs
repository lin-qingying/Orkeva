import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

export const focused = async (page, target) => page.waitForFunction(
  node => node === document.activeElement, await target.elementHandle());

export const hitSamples = target => target.evaluate(node => {
  const rect = node.getBoundingClientRect();
  const points = [0.12, 0.5, 0.88].flatMap(y => [0.12, 0.5, 0.88].map(x => ({
    x: rect.left + rect.width * x,
    y: rect.top + rect.height * y,
  })));
  const hits = points.map(({ x, y }) => node.contains(document.elementFromPoint(x, y)));
  return { hits: hits.filter(Boolean).length, center: hits[4], width: rect.width, height: rect.height,
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } };
});

export async function makeIsolatedPage(browser, url, options) {
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', ...options });
  page.setDefaultTimeout(10_000);
  await page.context().route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort('blockedbyclient'));
  await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  return page;
}

async function workbenchScroll(page) {
  const snapshot = await page.evaluateHandle(() => ({
    page: [scrollX, scrollY],
    root: [...document.querySelectorAll('#root, #root *')].filter(node => {
      const { overflowX, overflowY } = getComputedStyle(node);
      return /auto|scroll/.test(overflowX + overflowY);
    }).map(node => [node, node.scrollLeft, node.scrollTop]),
  }));
  return async () => {
    assert(await page.evaluate(({ page, root }) => scrollX === page[0] && scrollY === page[1] &&
      root.every(([node, x, y]) => node.isConnected && node.scrollLeft === x && node.scrollTop === y), snapshot),
    'modal Tab reveal moved background workbench/document scroll');
  };
}

export async function exerciseDialogTabVisibility(browser, { url, heights = [460, 680] }) {
  for (const height of heights) {
    const page = await makeIsolatedPage(browser, url, { viewport: { width: 900, height } });
    const settingsUrl = url + '/api/settings';
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const initial = await page.request.get(settingsUrl);
      assert(initial.ok(), await initial.text());
      const { settings: untouched } = await initial.json();
      const settings = { ...untouched, locale: 'en-US', appearance: {
        ...untouched.appearance, reduceMotion: true, startupBehavior: 'new_task',
      } };
      await page.route(settingsUrl, route => {
        const request = route.request();
        if (request.method() === 'GET') return route.fulfill({ json: { settings } });
        writes.push({ method: request.method(), body: request.postDataJSON() });
        return route.fulfill({ status: 409, json: { error: 'Synthetic focus test blocks all settings writes' } });
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const opener = button(page, 'Settings');
      await opener.waitFor();
      const originalOpener = await opener.elementHandle();
      const expectBackgroundScroll = await workbenchScroll(page);
      await opener.click();
      const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
      const neutral = dialog.locator('[data-dialog-initial-focus]');
      await dialog.waitFor();
      await focused(page, neutral);
      await paint(page);
      const finalButton = button(dialog, 'Resume last task');
      const first = button(dialog, 'General & Appearance');
      const scrollbox = dialog.locator('div.overflow-y-auto').filter({ has: button(page, 'Resume last task') });
      const scrollTop = () => scrollbox.evaluate(node => node.scrollTop);
      assert.equal(await scrollTop(), 0, 'pointer-open Settings unexpectedly starts scrolled');
      assert.equal((await hitSamples(finalButton)).hits, 0, 'fixture did not put the logical last button completely below the showable region');
      assert.equal(await finalButton.getAttribute('aria-pressed'), 'false');

      await page.keyboard.press('Shift+Tab');
      await focused(page, finalButton);
      await paint(page);
      const wrapped = await hitSamples(finalButton);
      if (!wrapped.center) {
        // Reproduce the hidden activation only against the opt-in mock.
        // Nothing in the actual settings file can be changed by this test.
        await page.keyboard.press('Enter');
        await paint(page);
      }
      assert(wrapped.center && wrapped.hits >= 6 && await scrollTop() > 0,
        'Shift+Tab focused a clipped startup control: ' + JSON.stringify({ height, wrapped, scrollTop: await scrollTop(), writes }));
      assert.deepEqual(writes, [], 'wrapping focus attempted to modify startup settings');
      await expectBackgroundScroll();

      const shownAt = await scrollTop();
      await page.keyboard.press('Tab');
      await focused(page, first);
      assert((await hitSamples(first)).center, 'forward wrap landed on a clipped Settings navigation item');
      await page.keyboard.press('Shift+Tab');
      await focused(page, finalButton);
      assert((await hitSamples(finalButton)).center, 'reverse round-trip lost the revealed startup control');
      assert.equal(await scrollTop(), shownAt, 'revisiting a visible wrap target caused an extra scroll jump');
      await expectBackgroundScroll();

      // Escape remains a pure dismiss, restoring the exact prior pointer opener.
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(element => element === document.activeElement, originalOpener);
      await expectBackgroundScroll();
      assert.deepEqual(writes, []);
      assert.deepEqual((await (await page.request.get(settingsUrl)).json()).settings, untouched);
      assert.deepEqual(errors, []);
      console.log('Dialog Tab visibility 900x' + height + ': true reverse Tab reveals the final logical Settings button, forward/reverse stay visible, and Escape returns the exact opener without writes or background scroll');
    } finally { await page.close(); }
  }
}
