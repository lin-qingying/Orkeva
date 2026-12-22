import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const focused = async target => target.page().waitForFunction(
  el => el === document.activeElement, await target.elementHandle());
const providerId = 'local-ui-model-fixture';

async function reasoningCase(page, url, touch) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const launcher = level => button(page, 'Reasoning effort: ' + level);
  const dialog = page.getByRole('dialog', { name: 'Reasoning effort', exact: true });
  const slider = dialog.getByRole('slider', { name: 'Reasoning effort', exact: true });
  const draft = page.getByPlaceholder(/Describe your goal/);
  const prompt = 'Only change reasoning, keep this draft';
  const writes = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === '/api/settings'
        || request.method() === 'POST' && path.startsWith('/api/tasks')) writes.push(path);
  });
  await draft.fill(prompt);
  const open = async current => {
    await dialog.waitFor();
    await focused(slider);
    const id = await dialog.getAttribute('id');
    assert(id && await launcher(current).getAttribute('aria-controls') === id);
    assert.equal(await launcher(current).getAttribute('aria-haspopup'), 'dialog');
    assert.equal(await launcher(current).getAttribute('aria-expanded'), 'true');
  };
  const expect = async (index, name) => {
    assert.equal(await slider.getAttribute('aria-valuenow'), String(index));
    assert.equal(await slider.getAttribute('aria-valuetext'), name);
  };
  const closed = async target => {
    await dialog.waitFor({ state: 'hidden' });
    await focused(target);
    assert.equal(await draft.inputValue(), prompt);
    assert.deepEqual(writes, [], 'reasoning settings or draft wrote persistent state unexpectedly');
  };
  const activate = touch ? 'tap' : 'click';
  await launcher('Med')[activate]();
  await open('Med');
  assert.equal(await slider.getAttribute('aria-valuemin'), '0');
  assert.equal(await slider.getAttribute('aria-valuemax'), '2');
  await expect(1, 'Med');

  if (!touch) {
    await page.keyboard.press('ArrowRight');
    await expect(2, 'High');
    await page.keyboard.press('Home');
    await expect(0, 'Low');
    await page.keyboard.press('ArrowUp');
    await expect(1, 'Med');
    await page.keyboard.press('End');
    await expect(2, 'High');
    await page.keyboard.press('Tab');
    await closed(button(page, 'Bravo'));

    await launcher('High').click();
    await open('High');
    await page.keyboard.press('Shift+Tab');
    await closed(button(page, 'Add items'));
    await launcher('High').focus();
    await page.keyboard.press('Enter');
    await open('High');
    await page.keyboard.press('Escape');
    await closed(launcher('High'));
    await launcher('High').click();
    await open('High');
  }

  await button(dialog, 'Low')[activate]();
  await expect(0, 'Low');
  const box = await slider.boundingBox();
  assert(box && box.width > 30);
  const from = { x: box.x + 10, y: box.y + box.height / 2 };
  const to = { x: box.x + box.width - 10, y: from.y };
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (from.x + to.x) / 2, y: from.y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await cdp.detach(); }
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
  }
  await expect(2, 'High');
  await page.keyboard.press('Escape');
  await closed(launcher('High'));
}

export async function exerciseComposerReasoning(browser, { url, usePage }) {
  await usePage(browser, url, { viewport: { width: 1280, height: 820 } }, async page => {
    const seeded = await page.request.patch(url + '/api/providers/' + providerId, { data: { models: [
      { id: 'bravo', displayName: 'Bravo', source: 'manual', picked: true, capabilities: { reasoning: true },
        reasoningConfig: { supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
      { id: 'delta', displayName: 'Delta', source: 'manual', picked: true },
    ] } });
    assert(seeded.ok(), await seeded.text());
    await reasoningCase(page, url, false);
  });
  await usePage(browser, url, { isMobile: true, hasTouch: true, viewport: { width: 392, height: 760 } },
    page => reasoningCase(page, url, true));
  console.log('Reasoning effort: real launcher focus/keys, normal forward/back Tab, discrete mouse/touch and track drags, Escape exact restore, no draft or settings write');
}
