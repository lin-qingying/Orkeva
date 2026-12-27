import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const focused = async target => target.page().waitForFunction(
  el => el === document.activeElement, await target.elementHandle());
const providerId = 'local-ui-model-fixture';

async function reasoningCase(page, url, touch, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const picker = zh ? '思考强度' : 'Reasoning effort';
  const names = zh ? ['低', '中', '高'] : ['Low', 'Med', 'High'];
  const [low, medium, high] = names;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const launcher = level => button(page, picker + (zh ? '：' : ': ') + level);
  const dialog = page.getByRole('dialog', { name: picker, exact: true });
  const slider = dialog.getByRole('slider', { name: picker, exact: true });
  const draft = page.getByPlaceholder(zh ? /描述目标/ : /Describe your goal/);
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
    await focused(slider);
    const scope = await dialog.evaluate(panel => ({
      tabStops: [...panel.querySelectorAll('button, input, select, textarea, [href], [tabindex]')]
        .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0).map(element => element.getAttribute('role')),
      labels: [...panel.querySelectorAll('button')].map(element => ({ name: element.textContent.trim(),
        pressed: element.getAttribute('aria-pressed'), tabIndex: element.tabIndex })),
    }));
    assert.deepEqual(scope.tabStops, ['slider'], 'the slider must remain the only native Tab entry');
    assert.deepEqual(scope.labels.map(label => [label.name, label.tabIndex]), names.map(label => [label, -1]));
    const cdp = await page.context().newCDPSession(page);
    try {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId,
        selector: '[id=' + JSON.stringify(await dialog.getAttribute('id')) + '] button' });
      assert.equal(nodeIds.length, names.length);
      const ax = [];
      for (let i = 0; i < nodeIds.length; i++) {
        const { node } = await cdp.send('DOM.describeNode', { nodeId: nodeIds[i] });
        const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
        const exposed = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
        assert.equal(exposed?.ignored, false); assert.equal(exposed?.role?.value, 'button');
        assert.equal(exposed?.name?.value, names[i]);
        ax.push(exposed.properties?.find(item => item.name === 'pressed')?.value?.value ?? null);
      }
      assert.deepEqual(scope.labels.map(label => label.pressed), names.map((_, i) => String(i === index)));
      assert.deepEqual(ax.map(String), names.map((_, i) => String(i === index)));
      assert((await dialog.ariaSnapshot()).includes('"' + name + '" [pressed]'));
    } finally { await cdp.detach(); }
  };
  const closed = async target => {
    await dialog.waitFor({ state: 'hidden' });
    await focused(target);
    assert.equal(await draft.inputValue(), prompt);
    assert.deepEqual(writes, [], 'reasoning settings or draft wrote persistent state unexpectedly');
  };
  const activate = touch ? 'tap' : 'click';
  await launcher(medium)[activate]();
  await open(medium);
  assert.equal(await slider.getAttribute('aria-valuemin'), '0');
  assert.equal(await slider.getAttribute('aria-valuemax'), '2');
  await expect(1, medium);

  if (!touch) {
    await page.keyboard.press('Enter'); // the focused slider is not a send or dialog activation control
    await expect(1, medium);
    await page.keyboard.press('ArrowRight');
    await expect(2, high);
    await page.keyboard.press('Home');
    await expect(0, low);
    await page.keyboard.press('ArrowUp');
    await expect(1, medium);
    await page.keyboard.press('End');
    await expect(2, high);
    await page.keyboard.press('Tab');
    await closed(button(page, 'Bravo'));

    await launcher(high).click();
    await open(high);
    await page.keyboard.press('Shift+Tab');
    await closed(button(page, zh ? '添加素材或工具' : 'Add items'));
    await launcher(high).focus();
    await page.keyboard.press('Enter');
    await open(high);
    await page.keyboard.press('Escape');
    await closed(launcher(high));
    await launcher(high).click();
    await open(high);
  }

  await button(dialog, low)[activate]();
  await expect(0, low);
  await button(dialog, low)[activate](); // selecting the current stop retains focus and value
  await expect(0, low);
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
  await expect(2, high);
  await page.keyboard.press('Escape');
  await closed(launcher(high));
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
  await exerciseReasoningStopSelection(browser, { url }, 'zh-CN');
  console.log('Reasoning effort: real launcher focus/keys, normal forward/back Tab, discrete mouse/touch and track drags, Escape exact restore, single slider Tab entry and Chromium AX pressed stop, no draft or settings write');
}

/** Isolated actual composer, with only a local synthetic model definition. All
 * non-GET calls are blocked, including message sends, model and preference writes. */
export async function exerciseReasoningStopSelection(browser, { url }, locale) {
  for (const touch of [false, true]) {
    const page = await makeIsolatedPage(browser, url, { locale, hasTouch: touch, isMobile: touch,
      viewport: touch ? { width: 392, height: 760 } : { width: 1280, height: 820 } });
    const blocked = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const { settings } = await (await page.request.get(url + '/api/settings')).json();
      const model = (id, displayName, reasoning) => ({ id, displayName, source: 'manual', metadataSource: 'manual', userEdited: false,
        picked: true, modalities: { input: ['text'], output: ['text'] }, capabilities: reasoning ? { reasoning: true } : {},
        reasoningConfig: reasoning ? { supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }
          : { supportedEfforts: [], defaultEffort: '' }, limit: {} });
      const provider = { id: providerId, name: 'Synthetic reasoning fixture', enabled: true, primaryProtocol: 'chat',
        endpoints: { chat: url + '/never-model-dispatch', responses: '', anthropic: '', gemini: '' }, keys: [],
        keyRoutingStrategy: 'priority', authHeader: 'auto', customHeaders: {}, extraBody: {}, proxyMode: 'direct', proxyUrl: '',
        timeoutMs: 60000, maxConcurrency: 4, maxRetries: 2, streamEnabled: true, priceRate: 1,
        models: [model('bravo', 'Bravo', true), model('delta', 'Delta', false)] };
      await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        if (request.method() !== 'GET') {
          blocked.push([request.method(), path]);
          return route.fulfill({ status: 409, json: { error: 'Synthetic stop-selection fixture prohibits every write' } });
        }
        if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
          roleModels: { ...settings.roleModels, assistant: providerId + '/bravo' },
          appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } } });
        if (path === '/api/providers') return route.fulfill({ json: { providers: [provider] } });
        if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
        if (path === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
        if (path === '/api/projects') return route.fulfill({ json: { projects: [] } });
        return route.continue();
      });
      await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
      await reasoningCase(page, url, touch, locale);
      assert.deepEqual(blocked, []); assert.deepEqual(errors, []);
      console.log('Reasoning stop selection', locale, touch ? 'touch' : 'keyboard/mouse', 'passed');
    } finally { await page.close(); }
  }
}
