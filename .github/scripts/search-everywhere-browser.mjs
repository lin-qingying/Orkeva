import assert from 'node:assert/strict';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());
const queryName = 'Search commands, projects, tasks, or nodes…';

const accessibleResult = (page, cdp, input, list, result, name) =>
  expectComboboxOption(page, cdp, { input, list, result, name, queryName });

export async function exerciseSearchEverywhere(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const search = button(page, 'Search Everywhere');
    const palette = page.getByRole('dialog', { name: 'Search Everywhere', exact: true });
    const input = palette.getByRole('combobox', { name: queryName, exact: true });
    const results = palette.getByRole('listbox', { name: 'Search results', exact: true });
    const option = name => results.getByRole('option', { name, exact: true });
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const picker = page.getByRole('dialog', { name: 'Select folder', exact: true });
    const tapShift = async () => {
      await page.keyboard.press('Shift');
      await page.keyboard.press('Shift');
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Accessibility.enable');
    try {
      await search.click();
      await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      await page.keyboard.press('ArrowDown');
      await accessibleResult(page, cdp, input, results, option('Add local project'), 'Add local project');
      await page.keyboard.press('ArrowUp');
      await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      assert.equal(await option('New task').getAttribute('aria-keyshortcuts'), 'Control+N',
        'switching to options lost passive command discovery');
      for (const key of ['Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      }
      await option('Add local project').hover();
      await accessibleResult(page, cdp, input, results, option('Add local project'), 'Add local project');
      await input.fill('no such synthetic QA entry');
      await palette.getByText('No results found', { exact: true }).waitFor();
      assert.equal(await input.getAttribute('aria-activedescendant'), null);
      assert.equal(await results.getByRole('option').count(), 0);
      await page.keyboard.press('Enter');
      await focused(page, input);
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'hidden' });
      await focused(page, search);

      // Settings is a safe command, kept visible by a real candidate so that
      // a shortcut on composing Enter/Escape would be observable.
      await tapShift();
      await input.waitFor();
      assert.equal(await input.inputValue(), '');
      for (const key of ['Enter', 'Escape']) {
        await input.fill('open ');
        await input.press('End');
        await cdp.send('Input.imeSetComposition', { text: 'settings', selectionStart: 8, selectionEnd: 8 });
        assert.equal(await input.inputValue(), 'open settings');
        await accessibleResult(page, cdp, input, results, option('Open settings'), 'Open settings');
        await page.keyboard.press(key);
        await paint(page);
        assert(await palette.isVisible(), 'composition ' + key + ' closed the Search Everywhere palette');
        assert.equal(await settings.count(), 0, 'composing Enter ran the active Open settings command');
        assert((await input.inputValue()).startsWith(key === 'Enter' ? 'open settings' : 'open '));
        await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      }
      await input.fill('open settings');
      await page.keyboard.press('Enter');
      await palette.waitFor({ state: 'hidden' });
      await settings.waitFor();
      await tapShift();
      await paint(page);
      assert.equal(await palette.count(), 0, 'global Search Everywhere took priority over the active Settings dialog');
      await page.keyboard.press('Control+,');
      await settings.waitFor({ state: 'hidden' });

      await search.click();
      await input.fill('add local project');
      await option('Add local project').click();
      await palette.waitFor({ state: 'hidden' });
      await picker.waitFor();
      await tapShift();
      await page.keyboard.press('Control+,');
      await paint(page);
      assert.equal(await palette.count(), 0, 'global Search Everywhere leaked behind the real directory picker');
      assert.equal(await settings.count(), 0, 'global Settings shortcut leaked behind the real directory picker');
      await page.keyboard.press('F2');
      await focused(page, picker.getByRole('textbox', { name: 'Location', exact: true }));
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('dialog', { name: 'Add local project', exact: true }).count(), 0,
        'the Search command registered/prefilled a project despite a cancelled real picker');

      // Exercise persisted task indexing after real navigation and reload,
      // not a synthetic recent-list mock or a new ranking policy.
      const taskTitle = 'Action buttons QA task';
      const openExisting = async via => {
        await search.click();
        await input.fill('action buttons qa task');
        const actual = option(taskTitle);
        await accessibleResult(page, cdp, input, results, actual, taskTitle);
        via === 'enter' ? await page.keyboard.press('Enter') : await actual.click();
        await palette.waitFor({ state: 'hidden' });
        await button(page, 'Add node').waitFor(); // The selected persisted synthetic task's canvas.
        assert(await page.getByText(taskTitle, { exact: true }).first().isVisible());
      };
      await openExisting('enter');
      await page.keyboard.press('Control+n');
      await page.getByPlaceholder(/Describe your goal/).waitFor();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByPlaceholder(/Describe your goal/).waitFor();
      await openExisting('click');
      assert.deepEqual(errors, []);
    } finally { await cdp.detach(); }
    console.log('Search Everywhere: real pointer/keyboard/Tab focus, Chromium AX listbox selection, IME guards, isolated Settings and picker shortcuts, and persisted task search after reload');
  } finally { await page.close(); }
}

const shortSizes = [
  { width: 740, height: 360, touch: false },
  { width: 667, height: 320, touch: true },
];

async function viewportRectangle(target) {
  return target.evaluate(element => {
    const r = element.getBoundingClientRect();
    const v = visualViewport;
    const view = { left: v.offsetLeft, top: v.offsetTop, right: v.offsetLeft + v.width, bottom: v.offsetTop + v.height };
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return {
      x, y, left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      fullyVisible: r.width > 0 && r.height > 0 && r.left >= view.left && r.top >= view.top &&
        r.right <= view.right && r.bottom <= view.bottom,
      centerHit: element.contains(document.elementFromPoint(x, y)),
    };
  });
}

async function stableDialog(palette) {
  await palette.evaluate(async element => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    const motion = [];
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      motion.push(...ancestor.getAnimations().filter(animation =>
        animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    }
    await Promise.allSettled(motion.map(animation => animation.finished));
    await frame();
  });
}

export async function exerciseShortSearchEverywhere(browser, { url }) {
  // Availability now omits dormant commands. Use enough saved, harmless
  // task entries to keep this genuinely a scrolling regression, even in
  // the standalone runner with no product workspace open on load.
  const seedContext = await browser.newContext();
  try {
    const taskResponse = await seedContext.request.get(url + '/api/tasks');
    assert(taskResponse.ok(), await taskResponse.text());
    const { tasks } = await taskResponse.json();
    const project = tasks.find(task => task.title === 'Action buttons QA task')?.projectId;
    assert(project, 'earlier isolated browser gate did not seed its project');
    const missing = Math.max(0, 10 - tasks.length);
    for (let index = 0; index < missing; index++) {
      const created = await seedContext.request.post(url + '/api/tasks', { data: {
        projectId: project, title: 'Short viewport selectable QA result ' + (index + 1),
      } });
      assert(created.ok(), await created.text());
    }
  } finally { await seedContext.close(); }

  for (const { width, height, touch } of shortSizes) {
    const page = await browser.newPage({
      locale: 'en-US', viewport: { width, height }, reducedMotion: 'reduce', hasTouch: touch,
      isMobile: touch, deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.context().route('**/*', route => new URL(route.request().url()).origin === url
        ? route.continue() : route.abort('blockedbyclient'));
      await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
        ? socket.connectToServer() : socket.close());
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await button(page, 'Search Everywhere').waitFor();
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches]),
        [width, height, touch]);
      const launcher = button(page, 'Search Everywhere');
      const palette = page.getByRole('dialog', { name: 'Search Everywhere', exact: true });
      const input = palette.getByRole('combobox', { name: queryName, exact: true });
      const results = palette.getByRole('listbox', { name: 'Search results', exact: true });
      const rows = results.getByRole('option');
      const scroller = results.locator('..');
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Accessibility.enable');
      const checkAnchoredInput = async initial => {
        const current = await viewportRectangle(input);
        assert(current.fullyVisible && current.centerHit,
          width + '×' + height + ' palette input is outside the screen or covered: ' + JSON.stringify(current));
        if (initial) assert.deepEqual(current, initial, 'scrolling the options moved the Search input');
        await focused(page, input);
        return current;
      };
      const checkSelectedRow = async row => {
        const name = await row.getAttribute('aria-label');
        assert(name);
        await accessibleResult(page, cdp, input, results, row, name);
        const location = await viewportRectangle(row);
        assert(location.fullyVisible && location.centerHit, 'selected row is outside the visible palette: ' + JSON.stringify(location));
        assert(await row.evaluate(element => {
          const scrollbox = element.closest('[role=listbox]').parentElement;
          const row = element.getBoundingClientRect(), clip = scrollbox.getBoundingClientRect();
          return row.top >= clip.top && row.bottom <= clip.bottom;
        }), 'active result was clipped in the scrolling list');
      };
      try {
        await (touch ? launcher.tap() : launcher.click());
        await focused(page, input);
        await stableDialog(palette);
        const bounds = await viewportRectangle(palette);
        assert(bounds.fullyVisible, 'the short palette itself exceeds the actual viewport: ' + JSON.stringify(bounds));
        const original = await checkAnchoredInput();
        assert(await rows.count() >= 8, 'short-palette fixture did not offer enough actual commands to scroll');
        assert(await scroller.evaluate(element => element.scrollHeight > element.clientHeight),
          'the result list is not the constrained scroll container');
        await checkSelectedRow(rows.first());

        if (touch) {
          await input.evaluate(element => element.addEventListener('pointerdown', event => {
            element.dataset.qaTouch = event.isTrusted ? event.pointerType : '';
          }, { once: true }));
          await page.touchscreen.tap(original.x, original.y);
          assert.equal(await input.getAttribute('data-qa-touch'), 'touch');
          await checkAnchoredInput(original);
          const top = await scroller.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, from: rect.bottom - 14, to: rect.top + 14 };
          });
          const send = (type, y) => cdp.send('Input.dispatchTouchEvent', {
            type, touchPoints: y === undefined ? [] : [{ x: top.x, y, id: 7 }],
          });
          await send('touchStart', top.from);
          try {
            for (let step = 1; step <= 6; step++) await send('touchMove', top.from + (top.to - top.from) * step / 6);
          } finally { await send('touchEnd'); }
          await page.waitForFunction(element => element.scrollTop > 0, await scroller.elementHandle());
          await checkAnchoredInput(original);
          // The real gesture scrolls the options only, not focus or selection.
          await accessibleResult(page, cdp, input, results, rows.first(), 'New task');
        } else {
          await page.keyboard.press('ArrowUp'); // Wrapped last row must scroll into view.
          await checkSelectedRow(rows.last());
          assert(await scroller.evaluate(element => element.scrollTop > 0));
          await checkAnchoredInput(original);
          await page.keyboard.press('ArrowDown');
          await checkSelectedRow(rows.first());
          await checkAnchoredInput(original);
        }

        await input.fill('open settings');
        const option = results.getByRole('option', { name: 'Open settings', exact: true });
        await checkSelectedRow(option);
        await checkAnchoredInput(); // A newly shortened result set may recenter the dialog.
        const target = await viewportRectangle(option);
        if (touch) await page.touchscreen.tap(target.x, target.y);
        else await page.mouse.click(target.x, target.y);
        await palette.waitFor({ state: 'hidden' });
        await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor();
        assert.deepEqual(errors, []);
      } finally { await cdp.detach(); }
    } finally { await page.close(); }
  }
  console.log('Short Search Everywhere: 740×360 keyboard/pointer and 667×320 trusted touch/focus/results scroll; input, painted active rows and real selection stay reachable');
}

export async function exerciseSearchCommandEligibility(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    const tasks = await page.request.get(url + '/api/tasks');
    assert(tasks.ok(), await tasks.text());
    const task = (await tasks.json()).tasks.find(item => item.title === 'Action buttons QA task');
    assert(task, 'earlier official gate did not create its isolated graph');
    const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id);
    const layoutRequest = endpoint + '/graph/positions';
    const layouts = [];
    await page.route(layoutRequest, route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      layouts.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } }); // No persistent graph change outside this page.
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const search = button(page, 'Search Everywhere');
    const palette = page.getByRole('dialog', { name: 'Search Everywhere', exact: true });
    const input = palette.getByRole('combobox', { name: queryName, exact: true });
    const results = palette.getByRole('listbox', { name: 'Search results', exact: true });
    const option = name => results.getByRole('option', { name, exact: true });
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Accessibility.enable');
    const noResult = async query => {
      await input.fill(query);
      // Direct count first makes the old lying actionable row an explicit
      // failure rather than a later timeout on the no-results state.
      await paint(page);
      assert.equal(await option(query).count(), 0, query + ' advertised an unavailable action');
      await palette.getByRole('status').filter({ hasText: /^No results found$/ }).waitFor();
      assert.equal(await results.getByRole('option').count(), 0);
      assert.equal(await input.getAttribute('aria-activedescendant'), null);
      await page.keyboard.press('Enter');
      await focused(page, input);
      assert(await palette.isVisible(), query + ' silently closed an empty palette');
      assert.deepEqual(layouts, []);
    };
    try {
      await button(page, 'New task').click();
      await page.getByPlaceholder(/Describe your goal/).waitFor();
      const realLauncher = await search.elementHandle();
      await search.click();
      await noResult('Auto-layout graph');
      await noResult('Toggle chat panel');
      await input.fill('Open settings');
      await accessibleResult(page, cdp, input, results, option('Open settings'), 'Open settings');
      await page.keyboard.press('Enter');
      await palette.waitFor({ state: 'hidden' });
      await settings.waitFor();
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      assert(realLauncher);
      await page.waitForFunction(element => element.isConnected && element === document.activeElement, realLauncher);
      await page.keyboard.press('Tab');
      assert(await realLauncher.evaluate(previous => {
        const next = document.activeElement;
        return next && next !== document.body && next !== previous && document.querySelector('#root').contains(next)
          && next.getBoundingClientRect().width > 0;
      }), 'native Tab could not continue from the Search launcher after the handoff closed');
      await realLauncher.dispose();

      // Hold the real graph GET at the browser boundary. The palette must
      // refresh eligibility while it is still open; do not re-open it.
      const reached = Promise.withResolvers();
      const release = Promise.withResolvers();
      const holdGraph = async route => {
        if (route.request().method() !== 'GET') return route.continue();
        try {
          const response = await route.fetch();
          reached.resolve(response.ok());
          await release.promise;
          await route.fulfill({ response });
        } catch (error) {
          reached.reject(error);
          await route.abort().catch(() => {});
        }
      };
      await page.route(endpoint, holdGraph);
      try {
        // A real palette task result is not limited to recent sidebar
        // rows. Its navigation starts the actual workspace request.
        await search.click();
        await input.fill(task.title);
        const taskOption = option(task.title);
        await accessibleResult(page, cdp, input, results, taskOption, task.title);
        const request = page.waitForRequest(req => req.url() === endpoint && req.method() === 'GET');
        void request.catch(() => {});
        await taskOption.click();
        await palette.waitFor({ state: 'hidden' });
        await request;
        assert(await reached.promise);
        await search.click();
        await noResult('Auto-layout graph');
        const sameInput = await input.elementHandle();
        release.resolve();
        await accessibleResult(page, cdp, input, results, option('Auto-layout graph'), 'Auto-layout graph');
        assert(await sameInput.evaluate(element => element.isConnected && document.activeElement === element));
        await sameInput.dispose();
      } finally {
        release.resolve();
        await page.unroute(endpoint, holdGraph);
      }

      const [positioned] = await Promise.all([
        page.waitForResponse(res => res.url() === layoutRequest && res.request().method() === 'PATCH'),
        page.keyboard.press('Enter'),
      ]);
      assert(positioned.ok(), await positioned.text());
      await palette.waitFor({ state: 'hidden' });
      assert.equal(layouts.length, 1);
      assert(layouts[0].positions.length > 0 && layouts[0].positions.every(pos =>
        typeof pos.nodeId === 'string' && Number.isFinite(pos.x) && Number.isFinite(pos.y) && pos.userPositioned === false));
      const chat = button(page, 'Chat');
      const before = await chat.getAttribute('aria-pressed');
      assert(['true', 'false'].includes(before));
      await search.click();
      await input.fill('Toggle chat panel');
      await accessibleResult(page, cdp, input, results, option('Toggle chat panel'), 'Toggle chat panel');
      await option('Toggle chat panel').click();
      await palette.waitFor({ state: 'hidden' });
      await page.waitForFunction(({ element, value }) =>
        element.getAttribute('aria-pressed') === value, { element: await chat.elementHandle(), value: String(before === 'false') });
      assert.deepEqual(errors, []);
    } finally { await cdp.detach(); }
    console.log('Search command eligibility: absent actions cannot close empty search, Settings handoff restores exact launcher/Tab, and live graph availability appears without re-opening to execute actual Auto-layout and Chat');
  } finally { await page.close(); }
}
