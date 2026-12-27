import assert from 'node:assert/strict';

const providerId = 'local-ui-model-fixture';
const textValue = (scope, name) => scope.getByRole('button', { name, exact: true });
const draftFor = page => page.getByPlaceholder(/Describe your goal/);
const pathOf = request => new URL(request.url()).pathname;
const cloneFocus = async target => target.page().waitForFunction(
  element => element === document.activeElement, await target.elementHandle());
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const settingsResponse = (page, accepts) => page.waitForResponse(response => response.request().method() === 'PATCH'
  && pathOf(response) === '/api/settings' && accepts(response.request().postDataJSON()));

async function expectSettingsChange(page, trigger, patch) {
  const expected = Object.entries(patch);
  const [result] = await Promise.all([
    settingsResponse(page, body => expected.every(([field, value]) => Object.is(body.appearance?.[field], value))),
    trigger(),
  ]);
  assert(result.ok(), await result.text());
  const { settings } = await result.json();
  for (const [field, value] of expected) assert.equal(settings.appearance[field], value);
  return settings;
}

async function exerciseFontSelect(page, touch = false) {
  await textValue(page, 'Settings')[touch ? 'tap' : 'click']();
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
  await textValue(modal, 'General & Appearance')[touch ? 'tap' : 'click']();
  const font = modal.getByRole('combobox', { name: 'Monospace font', exact: true });
  const motion = modal.getByRole('switch', { name: 'Reduce motion', exact: true });
  const options = page.getByRole('listbox', { name: 'Monospace font', exact: true });
  const choice = name => options.getByRole('option', { name, exact: true });
  const writes = [];
  const record = request => {
    if (request.method() === 'PATCH' && pathOf(request) === '/api/settings') writes.push(request.postDataJSON());
  };
  page.on('request', record);
  try {
    if (touch) {
      assert.equal(await page.evaluate(() => innerWidth), 392);
      await font.tap();
      await options.waitFor();
      assert.equal(await choice('Cascadia Code').getAttribute('aria-selected'), 'true');
      const selected = await expectSettingsChange(page, () => choice('Fira Code').tap(), { monoFont: 'Fira Code' });
      await options.waitFor({ state: 'hidden' });
      await cloneFocus(font);
      assert.match(await font.innerText(), /Fira Code/);
      assert.equal(selected.appearance.reduceMotion, true);
      assert.deepEqual(writes.map(write => write.appearance), [{ monoFont: 'Fira Code' }]);
    } else {
      assert.match(await font.innerText(), /JetBrains Mono/);
      assert.equal(await motion.getAttribute('aria-checked'), 'false');
      await font.focus();
      await page.keyboard.press('ArrowDown');
      await options.waitFor();
      assert.equal(await choice('JetBrains Mono').getAttribute('aria-selected'), 'true');
      assert.equal(await font.getAttribute('aria-activedescendant'), await choice('Cascadia Code').getAttribute('id'));
      assert.match(await font.innerText(), /JetBrains Mono/);
      assert.deepEqual(writes, [], 'provisional font highlight committed settings');
      await page.keyboard.press('Tab');
      await options.waitFor({ state: 'hidden' });
      await cloneFocus(motion);
      const updated = await expectSettingsChange(page, () => page.keyboard.press('Enter'), { reduceMotion: true });
      assert.equal(updated.appearance.monoFont, 'JetBrains Mono', 'Enter on Reduce motion changed the former font option');

      await font.focus();
      await page.keyboard.press('Shift+Tab');
      const previous = await page.evaluateHandle(() => document.activeElement);
      await font.focus();
      await page.keyboard.press('ArrowDown');
      await options.waitFor();
      await page.keyboard.press('Shift+Tab');
      await options.waitFor({ state: 'hidden' });
      assert(await page.evaluate(element => element === document.activeElement, previous), 'closing the font popup changed native backward Tab order');
      await previous.dispose();

      await font.focus();
      await page.keyboard.press('ArrowDown');
      await options.waitFor();
      await page.keyboard.press('Escape');
      await options.waitFor({ state: 'hidden' });
      await cloneFocus(font);
      await font.click();
      await options.waitFor();
      const general = textValue(modal, 'General & Appearance');
      await general.click();
      await options.waitFor({ state: 'hidden' });
      await cloneFocus(general);
      assert.equal(writes.length, 1, 'focus-only font interactions sent a settings write');

      await font.focus();
      await page.keyboard.press('ArrowDown');
      await options.waitFor();
      await expectSettingsChange(page, () => page.keyboard.press('Enter'), { monoFont: 'Cascadia Code' });
      await options.waitFor({ state: 'hidden' });
      await cloneFocus(font);
      assert.match(await font.innerText(), /Cascadia Code/);
      assert.deepEqual(writes.map(write => write.appearance), [{ reduceMotion: true }, { monoFont: 'Cascadia Code' }]);
    }
    await textValue(modal, 'Close')[touch ? 'tap' : 'click']();
    await modal.waitFor({ state: 'hidden' });
  } finally { page.off('request', record); }
}

async function chooseProject(page, project, touch = false) {
  const gesture = touch ? 'tap' : 'click';
  await textValue(page, 'Select project')[gesture]();
  const picker = page.getByRole('dialog', { name: 'Select project', exact: true });
  const option = picker.getByRole('option').filter({ has: page.getByText(project.name, { exact: true }) });
  await option[gesture]();
  await picker.waitFor({ state: 'hidden' });
}

async function installLocalSendBoundary(page) {
  const origin = new URL(page.url()).origin;
  const messages = [];
  const tasks = [];
  const observe = request => {
    if (request.method() === 'POST' && pathOf(request) === '/api/tasks') tasks.push(request.postDataJSON());
  };
  page.on('request', observe);
  await page.route(/\/api\/tasks\/[^/?]+\/messages$/, route => {
    if (new URL(route.request().url()).origin !== origin) return route.abort('blockedbyclient');
    if (route.request().method() !== 'POST') return route.continue();
    messages.push(route.request().postDataJSON());
    // All non-test traffic is already loopback-only. Prevent this synthetic
    // conversation POST from reaching even the local provider dispatcher.
    return route.fulfill({ status: 409, json: { error: 'Synthetic Send intercepted before provider dispatch' } });
  });
  return { messages, tasks };
}

async function exerciseComposerComposition(page, project) {
  const safe = await installLocalSendBoundary(page);
  await chooseProject(page, project);
  const draft = draftFor(page);
  await draft.fill('Keep this real composer draft');
  const model = name => textValue(page, name);
  const picker = page.getByRole('dialog', { name: 'Select model', exact: true });
  const search = picker.getByRole('combobox', { name: 'Search models', exact: true });
  const delta = picker.getByRole('option', { name: 'Delta', exact: true });
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && pathOf(request) === '/api/settings') writes.push(request.postDataJSON());
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await model('Bravo').click();
    await picker.waitFor();
    await cloneFocus(search);
    await search.fill('Del');
    await search.press('End');
    await cdp.send('Input.imeSetComposition', { text: 'ta', selectionStart: 2, selectionEnd: 2 });
    assert.equal(await search.inputValue(), 'Delta', 'native candidate text did not reach the model filter');
    await delta.waitFor();
    await page.keyboard.press('Enter');
    await paint(page);
    assert(await picker.isVisible(), 'real Enter while composing selected a model');
    assert.equal(await search.inputValue(), 'Delta');
    // Some browsers expose an ordinary-looking keydown during an active
    // composition. A directly composing Enter also must not choose the row.
    await search.evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true,
    })));
    assert(await picker.isVisible(), 'tracked composition allowed an Enter handler to choose a model');
    assert.equal(await delta.getAttribute('aria-selected'), 'false');
    assert.deepEqual(writes, [], 'composing changed durable model settings');
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await cloneFocus(model('Bravo'));
    assert.equal(await draft.inputValue(), 'Keep this real composer draft');

    await model('Bravo').click();
    await search.fill('Delta');
    await delta.waitFor();
    await page.keyboard.press('Enter');
    await picker.waitFor({ state: 'hidden' });
    await cloneFocus(model('Delta'));
    await model('Delta').click();
    assert.equal(await delta.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await cloneFocus(model('Delta'));
    assert.equal(await draft.inputValue(), 'Keep this real composer draft');
    assert.deepEqual(writes, [], 'draft-local composer model selection changed global settings');

    for (const candidate of ['先', '自']) {
      await draft.fill('/');
      await draft.press('End');
      await cdp.send('Input.imeSetComposition', { text: candidate, selectionStart: 1, selectionEnd: 1 });
      assert.equal(await draft.inputValue(), '/' + candidate, 'genuine slash candidate text must be shown');
      await page.keyboard.press('Enter');
      await paint(page);
      assert((await draft.inputValue()).startsWith('/' + candidate), 'composing Enter erased the slash draft');
      assert.deepEqual(writes, [], 'a provisional slash candidate committed settings');
      assert.deepEqual(safe, { messages: [], tasks: [] }, 'a provisional slash candidate submitted a conversation');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      const stillDraft = await draft.inputValue();
      await page.keyboard.press('Escape');
      assert.equal(await draft.inputValue(), stillDraft, 'dismissing a slash menu cleared the draft');
    }

    await draft.fill('/plan');
    await page.getByRole('option', { name: '/plan Plan first', exact: true }).waitFor();
    const [applied] = await Promise.all([
      settingsResponse(page, body => body.canvas?.executionMode === 'plan_first'),
      draft.press('Enter'),
    ]);
    assert(applied.ok(), await applied.text());
    await textValue(page, 'Plan first').waitFor();
    assert.equal(await draft.inputValue(), '');
    assert.deepEqual(writes.map(write => write.canvas?.executionMode), ['plan_first']);
    assert.deepEqual(safe, { messages: [], tasks: [] }, 'a mode-only slash command submitted a conversation');
  } finally { await cdp.detach(); }
}

async function exerciseNarrowSend(page, project, width) {
  const safe = await installLocalSendBoundary(page);
  await chooseProject(page, project, true);
  await textValue(page, 'Bravo').tap();
  const models = page.getByRole('dialog', { name: 'Select model', exact: true });
  await models.getByRole('option', { name: 'Delta', exact: true }).tap();
  await models.waitFor({ state: 'hidden' });
  await textValue(page, 'Delta').waitFor();
  const content = 'Synthetic narrow Send ' + width;
  await draftFor(page).fill(content);
  assert(await textValue(page, 'Collapse sidebar').isVisible(), 'test sidebar was not open');
  const send = textValue(page, 'Send');
  await send.waitFor();
  assert(!(await send.isDisabled()), 'draft and eligible model did not enable Send');
  const target = await send.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const cy = rect.top + rect.height / 2;
    const cx = rect.left + rect.width / 2;
    const ox = cx + Math.min(5, rect.width / 4);
    const pane = element.closest('main');
    const frame = pane?.getBoundingClientRect();
    const inside = frame && rect.left >= frame.left - 1 && rect.right <= frame.right + 1 && rect.bottom <= frame.bottom + 1;
    return { width: innerWidth, x: ox, y: cy, inside,
      center: element.contains(document.elementFromPoint(cx, cy)),
      offset: element.contains(document.elementFromPoint(ox, cy)) };
  });
  assert.equal(target.width, width);
  assert(target.inside && target.center && target.offset, 'Send was clipped/unreachable with sidebar open: ' + JSON.stringify(target));
  const [hit] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'
      && /\/api\/tasks\/[^/]+\/messages$/.test(pathOf(response))),
    page.touchscreen.tap(target.x, target.y),
  ]);
  assert.equal(hit.status(), 409, 'expected intercept kept provider dispatch out of this smoke');
  assert.equal(safe.tasks.length, 1);
  assert.equal(safe.tasks[0].projectId, project.id);
  assert.equal(safe.tasks[0].model, providerId + '/delta');
  assert.equal(safe.messages.length, 1);
  assert.equal(safe.messages[0].content, content);
  assert.equal(safe.messages[0].model, providerId + '/delta');
  console.log('Narrow touch ' + width + 'px: sidebar open, true offset Send hit, one local conversation request intercepted, selected Delta model retained');
}

export async function exerciseTransactionalControls(browser, { url, project, usePage }) {
  await usePage(browser, url, { viewport: { width: 1280, height: 820 } }, async page => {
    const provider = await page.request.post(url + '/api/providers', { data: {
      id: providerId, name: 'Local UI model fixture', enabled: true,
      endpoints: { chat: 'http://127.0.0.1:1/v1/no-agent' },
      models: [
        { id: 'bravo', displayName: 'Bravo', source: 'manual', picked: true },
        { id: 'delta', displayName: 'Delta', source: 'manual', picked: true },
      ],
    } });
    assert(provider.ok(), await provider.text());
    const settings = await page.request.patch(url + '/api/settings', { data: { canvas: { executionMode: 'autopilot' } } });
    assert(settings.ok(), await settings.text());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await exerciseFontSelect(page);
    await exerciseComposerComposition(page, project);
  });
  for (const width of [392, 360]) {
    await usePage(browser, url, { isMobile: true, hasTouch: true, viewport: { width, height: 760 } }, async page => {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      if (width === 392) await exerciseFontSelect(page, true);
      await exerciseNarrowSend(page, project, width);
    });
  }
  console.log('Transactional controls: font provisional/commit isolation and touch, model and slash genuine composition safety, reachable touch Send');
}
