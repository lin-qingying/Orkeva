import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const providerName = 'Isolated model actions QA';
const alias = 'Shared QA alias';
const ids = ['qa-model-alpha', 'qa-model-beta', 'qa-model-long'];
const longCaption = 'Local display $& ' + 'longfixturetoken'.repeat(13);
const labels = [ids[0], ids[1], longCaption];
const models = ids.map((id, index) => ({
  id, displayName: index < 2 ? alias : longCaption, maker: 'Local QA', modalities: { input: ['text'], output: ['text'] },
  capabilities: index === 2 ? { reasoning: true } : {}, reasoningConfig: { supportedEfforts: [], defaultEffort: '' }, limit: {},
  metadataSource: 'manual', userEdited: false, picked: true, source: 'manual',
}));
const provider = {
  id: 'local-model-actions-qa', name: providerName, enabled: true,
  primaryProtocol: 'chat', endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' },
  keys: [1, 2].map(index => ({ id: 'local-placeholder-' + index, label: 'Harmless test slot ' + index,
    apiKey: '', hasApiKey: false, enabled: true, weight: 10 })),
  keyRoutingStrategy: 'priority', authHeader: 'auto', customHeaders: {}, extraBody: '',
  proxyMode: 'inherit_global', proxyUrl: '', timeoutMs: 60000, maxConcurrency: 4,
  maxRetries: 2, streamEnabled: true, priceRate: 1, models,
};

function outsideEachOther(a, b) {
  return a.right <= b.left + 0.25 || b.right <= a.left + 0.25 ||
    a.bottom <= b.top + 0.25 || b.bottom <= a.top + 0.25;
}

async function exerciseSettingsRail(page, settings) {
  const nav = settings.getByRole('navigation', { name: 'Settings', exact: true });
  const general = button(nav, 'General & Appearance');
  const providers = button(nav, 'Providers & Models');
  const storage = button(nav, 'Storage');
  const getRail = () => nav.evaluate(node => [node.scrollLeft, node.scrollWidth, node.clientWidth, scrollX, scrollY]);
  await page.keyboard.press('Tab');
  await focused(page, general);
  await page.keyboard.press('Tab');
  await focused(page, providers);
  await page.keyboard.press('Enter');
  assert.equal(await providers.getAttribute('aria-current'), 'page');
  await focused(page, providers);
  const initial = await getRail();
  assert(initial[1] > initial[2], 'this Settings navigation fixture does not truly overflow');
  for (let step = 0; step < 8 && !(await storage.evaluate(node => document.activeElement === node)); ++step) {
    await page.keyboard.press('Tab');
  }
  await focused(page, storage);
  assert((await hitSamples(storage)).center, 'the rightmost focused Settings category is offscreen');
  const right = await getRail();
  assert(right[0] > initial[0], 'native forward Tab did not reveal the right end of the Settings rail');
  for (let step = 0; step < 8 && !(await providers.evaluate(node => document.activeElement === node)); ++step) {
    await page.keyboard.press('Shift+Tab');
  }
  await focused(page, providers);
  const revealed = await hitSamples(providers);
  assert(revealed.center && revealed.hits >= 6, 'native reverse Tab left Providers off the horizontal rail: ' + JSON.stringify(revealed));
  const left = await getRail();
  assert(left[0] < right[0], 'reverse reveal moved nothing in the actual navigation rail');
  assert.deepEqual(left.slice(3), initial.slice(3), 'focus reveal scrolled the document outside Settings');
  assert.equal(await providers.getAttribute('aria-current'), 'page', 'Tab traversal changed the Settings section');
}

async function exerciseProviderKeyTabOrder(page, settings) {
  const toolbar = button(settings, 'Back to providers');
  const keyRemovalNames = ['Remove API key 1', 'Remove API key 2'];
  const documentScroll = await page.evaluate(() => [scrollX, scrollY]);
  // Begin at the actual section toolbar. All tested movement is native Tab,
  // not Playwright locators scrolling individual key rows into view.
  await toolbar.focus();
  for (const key of ['Tab', 'Shift+Tab']) {
    const seen = [];
    for (let step = 0; step < 100; ++step) {
      await page.keyboard.press(key);
      const active = await settings.evaluate(dialog => {
        const node = document.activeElement;
        return { within: dialog.contains(node), name: node?.getAttribute('aria-label') || '' };
      });
      assert(active.within, 'native ' + key + ' escaped Settings');
      if (keyRemovalNames.includes(active.name)) {
        const sample = await hitSamples(button(settings, active.name));
        assert(sample.center && sample.hits >= 6,
          'native ' + key + ' reached a covered ' + active.name + ': ' + JSON.stringify(sample));
        seen.push(active.name);
      }
      if (await toolbar.evaluate(node => node === document.activeElement)) break;
      assert(step < 99, 'native Tab order did not return to the real provider toolbar');
    }
    assert.deepEqual(seen, key === 'Tab' ? keyRemovalNames : [...keyRemovalNames].reverse());
  }
  assert.deepEqual(await page.evaluate(() => [scrollX, scrollY]), documentScroll);
  assert.equal(await button(settings, keyRemovalNames[0]).count(), 1);
  assert.equal(await button(settings, keyRemovalNames[1]).count(), 1);
}

async function exerciseModalityGroups(page, model, interact) {
  const input = model.getByRole('group', { name: 'Input modalities', exact: true });
  const output = model.getByRole('group', { name: 'Output modalities', exact: true });
  const efforts = model.getByRole('group', { name: 'Supported effort levels', exact: true });
  const imageInput = button(input, 'Image input');
  const imageOutput = button(output, 'Image output');
  const effort = button(efforts, 'low');
  const expectedGroups = [
    ['Input modalities', 'Image input'],
    ['Output modalities', 'Image output'],
    ['Supported effort levels', 'low'],
  ];
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Accessibility.enable');
    const ax = async states => {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      const byId = new Map(nodes.map(node => [node.nodeId, node]));
      for (const [i, [groupName, controlName]] of expectedGroups.entries()) {
        const group = nodes.find(node => !node.ignored && node.role?.value === 'group' && node.name?.value === groupName);
        assert(group, 'Chromium AX has no named group ' + groupName);
        const control = nodes.find(node => {
          if (node.ignored || node.role?.value !== 'button' || node.name?.value !== controlName) return false;
          for (let parent = byId.get(node.parentId); parent; parent = byId.get(parent.parentId)) {
            if (parent.nodeId === group.nodeId) return true;
          }
          return false;
        });
        assert.equal(control?.properties?.find(prop => prop.name === 'pressed')?.value?.value, String(states[i]),
          controlName + ' does not expose its own pressed state under ' + groupName);
      }
    };
    await ax([false, false, false]);
    await imageInput.focus();
    await page.keyboard.press('Space');
    assert.equal(await imageInput.getAttribute('aria-pressed'), 'true');
    assert.equal(await imageOutput.getAttribute('aria-pressed'), 'false');
    await ax([true, false, false]);
    await interact(imageOutput);
    await interact(effort);
    await ax([true, true, true]);
    await interact(imageInput);
    await ax([false, true, true]);
    const custom = model.getByRole('textbox', { name: 'Custom effort level', exact: true });
    const budget = model.getByRole('spinbutton', { name: 'Thinking budget tokens (optional)', exact: true });
    assert.equal(await custom.inputValue(), '');
    assert.equal(await budget.inputValue(), '');
  } finally { await cdp.detach(); }
}

async function exercisePendingCatalog(page, { model, url, openModel, interact }) {
  const lookupPath = '/api/catalog/lookup';
  const requests = [];
  let pending;
  const ownsLookup = candidate => {
    const uri = new URL(candidate);
    return uri.origin === url && uri.pathname === lookupPath;
  };
  const routeLookup = async route => {
    const request = route.request();
    const modelId = new URL(request.url()).searchParams.get('modelId');
    requests.push({ method: request.method(), modelId });
    if (!pending || request.method() !== 'GET' || modelId !== ids[2] || pending.started) {
      return route.fulfill({ status: 409, json: { error: 'Unexpected catalog request blocked in the fixture' } });
    }
    const ticket = pending;
    ticket.started = true;
    await ticket.release.promise;
    return route.fulfill({ json: { fact: ticket.fact } });
  };
  await page.route(ownsLookup, routeLookup);
  const fields = new Map([
    ['Display name', model.getByRole('textbox', { name: 'Display name', exact: true })],
    ['Maker', model.getByRole('textbox', { name: 'Maker', exact: true })],
    ['Context window', model.getByRole('spinbutton', { name: 'Context window', exact: true })],
    ['Max input', model.getByRole('spinbutton', { name: 'Max input', exact: true })],
    ['Max output', model.getByRole('spinbutton', { name: 'Max output', exact: true })],
  ]);
  const field = name => fields.get(name);
  const start = async (name, limit) => {
    pending = { started: false, release: Promise.withResolvers(), fact: {
      id: ids[2], displayName: name, family: 'Local catalog family',
      modalities: { input: ['text'], output: ['text'] }, capabilities: { reasoning: true },
      reasoningConfig: { supportedEfforts: ['low'], defaultEffort: 'low' }, limit,
    } };
    await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === lookupPath && req.method() === 'GET'),
      interact(button(model, 'Match from catalog')),
    ]);
    const busy = model.getByRole('button', { name: 'Match from catalog', exact: true });
    assert(await busy.isDisabled(), 'an outstanding catalog lookup did not block reentry');
  };
  const release = async () => {
    const finished = page.waitForResponse(response => new URL(response.url()).pathname === lookupPath && response.request().method() === 'GET');
    pending.release.resolve();
    const response = await finished;
    assert(response.ok(), await response.text());
    assert.equal(await response.finished(), null);
    pending = undefined;
    await paint(page);
  };

  try {
    await openModel(longCaption, ids[2]);
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Accessibility.enable');
      for (const [name, input] of fields) {
        // Tap visible caption, not the input or a fabricated focus function.
        const caption = model.locator('label').filter({ hasText: new RegExp('^' + name + '$') });
        await interact(caption);
        await focused(page, input);
        const id = await input.getAttribute('id');
        assert(id && await caption.getAttribute('for') === id);
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[id=' + JSON.stringify(id) + ']' });
        const { node } = await cdp.send('DOM.describeNode', { nodeId });
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        const result = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
        assert.deepEqual([result?.ignored, result?.role?.value, result?.name?.value],
          [false, name === 'Display name' || name === 'Maker' ? 'textbox' : 'spinbutton', name]);
      }
    } finally { await cdp.detach(); }

    await start('Catalog alias must not replace newer input', { context: 41024, input: 30080, output: 11024 });
    await field('Display name').fill('Newer local model alias');
    await field('Maker').fill('Newer local maker omitted by the catalog');
    await release();
    await page.waitForFunction(input => input.value === '41024', await field('Context window').elementHandle());
    assert.equal(await field('Display name').inputValue(), 'Newer local model alias');
    assert.equal(await field('Maker').inputValue(), 'Newer local maker omitted by the catalog');
    assert.equal(await field('Max input').inputValue(), '30080');
    assert.equal(await field('Max output').inputValue(), '11024');

    await start('Late result for a closed different model', { context: 99999 });
    await page.keyboard.press('Escape');
    await model.waitFor({ state: 'hidden' });
    await openModel(ids[1], ids[1]);
    const replacement = field('Display name');
    await replacement.fill('Different model draft must keep focus');
    const input = await replacement.elementHandle();
    await release();
    assert.equal(await replacement.inputValue(), 'Different model draft must keep focus');
    assert.equal(await field('Maker').inputValue(), 'Local QA');
    assert.notEqual(await field('Context window').inputValue(), '99999');
    assert.equal(await model.getByText(ids[1], { exact: true }).count(), 1);
    await page.waitForFunction(element => element === document.activeElement, input);
    await page.keyboard.press('Escape');
    await model.waitFor({ state: 'hidden' });
    assert.deepEqual(requests, [
      { method: 'GET', modelId: ids[2] }, { method: 'GET', modelId: ids[2] },
    ]);
    console.log('Model field captions and delayed catalog: real touch focuses each native input and Chromium AX names it; newer same/omitted fields and a different reopened model stay intact; untouched siblings merge');
  } finally {
    pending?.release.resolve();
    await page.unroute(ownsLookup, routeLookup);
  }
}

export async function exerciseProviderModelActions(browser, { url }) {
  const cases = [
    { mode: 'touch', hasTouch: true, isMobile: true, width: 430, height: 620 },
    { mode: 'touch-enabled desktop', hasTouch: true, isMobile: false, width: 920, height: 620 },
    { mode: 'desktop', hasTouch: false, isMobile: false, width: 920, height: 620 },
  ];
  for (const { mode, hasTouch, isMobile, width, height } of cases) {
    const page = await makeIsolatedPage(browser, url, {
      hasTouch, isMobile, viewport: { width, height }, deviceScaleFactor: 1,
    });
    await page.addInitScript(() => {
      const opened = new WeakSet();
      window.__modelQAFirstDescriptions = [];
      window.addEventListener('focusin', event => {
        const panel = event.target.closest?.('[role="dialog"][aria-describedby]');
        if (!panel || opened.has(panel) ||
            document.getElementById(panel.getAttribute('aria-labelledby'))?.textContent !== 'Model Configuration') return;
        opened.add(panel);
        window.__modelQAFirstDescriptions.push(document.getElementById(panel.getAttribute('aria-describedby'))?.textContent ?? null);
      }, true);
    });
    const settingsUrl = url + '/api/settings';
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const response = await page.request.get(settingsUrl);
      assert(response.ok(), await response.text());
      const { settings: realSettings } = await response.json();
      await page.route(settingsUrl, route => {
        const request = route.request();
        if (request.method() === 'GET') return route.fulfill({ json: { settings: {
          ...realSettings, locale: 'en-US', appearance: { ...realSettings.appearance, reduceMotion: true },
        } } });
        writes.push([request.method(), new URL(request.url()).pathname, request.postDataJSON()]);
        return route.fulfill({ status: 409, json: { error: 'No genuine Settings writes from fixture' } });
      });
      await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/providers'), route => {
        const request = route.request();
        if (request.method() === 'GET') {
          return request.url() === url + '/api/providers'
            ? route.fulfill({ json: { providers: [provider] } }) : route.continue();
        }
        writes.push([request.method(), new URL(request.url()).pathname, request.postDataJSON()]);
        return route.fulfill({ status: 409, json: { error: 'No provider save, removal, fetch, or probe from fixture' } });
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const interact = target => hasTouch ? target.tap() : target.click();
      await interact(button(page, 'Settings'));
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
      if (mode === 'touch') await exerciseSettingsRail(page, settings);
      else await interact(button(settings, 'Providers & Models'));
      const enterProvider = async () => {
        await interact(settings.getByRole('button', { name: new RegExp('^' + providerName) }));
        await settings.getByRole('heading', { name: providerName, exact: true }).waitFor();
      };
      await enterProvider();
      if (mode === 'touch') await exerciseProviderKeyTabOrder(page, settings);
      const pointer = await page.evaluate(() => ({
        coarse: matchMedia('(any-pointer: coarse)').matches,
        fine: matchMedia('(any-pointer: fine)').matches,
        touchPoints: navigator.maxTouchPoints,
        unit: parseFloat(getComputedStyle(document.documentElement).fontSize),
      }));
      assert.equal(pointer.coarse, hasTouch, 'Chromium has not enabled the intended coarse-pointer media query');
      assert.equal(pointer.touchPoints > 0, hasTouch);
      // Read inline groups by their actual unique accessible names, not ordinal
      // locators that would miss the old duplicative accessibility surface.
      const row = id => settings.getByRole('group', { name: id, exact: true });
      const configure = id => button(row(id), 'Configure model: ' + id);
      const remove = id => button(row(id), 'Remove model: ' + id);
      const toggle = id => button(row(id), id);
      const legacyConfigs = button(settings, 'Model Configuration');
      if (await legacyConfigs.count() > 0) {
        const chips = await legacyConfigs.evaluateAll(nodes => nodes.map(node => {
          const rect = node.getBoundingClientRect();
          const sibling = node.nextElementSibling?.getBoundingClientRect();
          return { configure: [rect.width, rect.height], remove: sibling && [sibling.width, sibling.height],
            centerGap: sibling && sibling.left + sibling.width / 2 - rect.left - rect.width / 2,
            names: [node.getAttribute('aria-label'), node.nextElementSibling?.getAttribute('aria-label')] };
        }));
        assert.fail('Provider actions lack distinct accessible row names and usable targets on ' + mode + ': ' + JSON.stringify(chips));
      }

      if (hasTouch) {
        const closeButton = await hitSamples(button(settings, 'Close'));
        assert(closeButton.center && closeButton.width >= 24 && closeButton.height >= 24,
          'shared default IconButton is not a real 24px minimum target: ' + JSON.stringify({ mode, closeButton }));
      }
      const list = settings.locator('div.overflow-y-auto')
        .filter({ has: page.getByRole('group', { name: ids[0], exact: true }) }).last();
      await list.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
      await paint(page);
      const measurements = [];
      for (const label of labels) {
        assert.equal(await row(label).count(), 1);
        assert.equal(await toggle(label).getAttribute('aria-pressed'), 'true');
        for (const [kind, target] of [['toggle', toggle(label)], ['configure', configure(label)], ['remove', remove(label)]]) {
          const measured = await hitSamples(target);
          assert(measured.hits === 9, 'sampling near edges hit a different control: ' + JSON.stringify({ mode, label, kind, measured }));
          if (kind !== 'toggle') {
            if (hasTouch) {
              assert(measured.width >= 32 - 0.05 && measured.height >= 32 - 0.05,
                'coarse-pointer icon target is smaller than 32px: ' + JSON.stringify({ mode, label, kind, measured }));
            } else {
              assert(Math.abs(measured.width - pointer.unit * 1.5) <= 0.05 && Math.abs(measured.height - pointer.unit * 1.5) <= 0.05,
                'desktop no longer uses the compact shared 1.5rem icon: ' + JSON.stringify({ mode, label, kind, measured }));
            }
          }
          measurements.push({ label, kind, ...measured });
        }
      }
      for (const [i, first] of measurements.entries()) {
        for (const second of measurements.slice(i + 1)) {
          assert(outsideEachOther(first.rect, second.rect), 'model action hit regions overlap: ' +
            JSON.stringify({ mode, first, second }));
        }
      }

      const longText = toggle(longCaption).getByText(longCaption, { exact: true });
      assert(await longText.evaluate(element => element.scrollWidth > element.clientWidth &&
        getComputedStyle(element).textOverflow === 'ellipsis'), 'long visible model caption was not safely ellipsized');
      assert(await settings.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
        'long model row created horizontal Settings overflow');

      const model = page.getByRole('dialog', { name: 'Model Configuration', exact: true });
      const close = button(model, 'Close');
      const apply = button(model, 'Apply');
      const cancel = button(model, 'Cancel');
      const parentScroll = settings.locator('div.overflow-y-auto')
        .filter({ has: page.getByRole('group', { name: ids[0], exact: true }) }).first();
      const beforeModal = async () => [
        await parentScroll.evaluate(node => [node.scrollTop, node.scrollLeft, scrollX, scrollY]),
        await list.evaluate(node => [node.scrollTop, node.scrollLeft]),
      ];
      const expectedOpenings = [];
      const verifyModel = async id => {
        expectedOpenings.push(id);
        await model.waitFor();
        await focused(page, close);
        // Capture the description during the first real focus event, before a
        // later effect could repair stale fields or announce the wrong model.
        const initial = await page.evaluate(() => window.__modelQAFirstDescriptions);
        assert.deepEqual(initial, expectedOpenings, 'initial Model Configuration focus exposed a stale or unexpected model');
        assert.equal(await model.getByText(id, { exact: true }).count(), 1, 'hit chose the neighboring fixture model');
        assert.equal(await model.getAttribute('aria-modal'), 'true');
      };

      const nearRightEdge = async target => {
        const measured = await hitSamples(target);
        const { left, right, top, bottom } = measured.rect;
        const x = right - Math.min(3, (right - left) / 4);
        const y = (top + bottom) / 2;
        assert(await target.evaluate((node, point) => node.contains(document.elementFromPoint(point.x, point.y)), { x, y }));
        return hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
      };

      const parentStart = await beforeModal();
      await nearRightEdge(configure(ids[0]));
      await verifyModel(ids[0]);
      await focused(page, close);
      // Active nested dialog remains its own logical Tab ring at small sizes.
      await page.keyboard.press('Shift+Tab');
      await focused(page, apply);
      assert((await hitSamples(apply)).center, 'nested reverse Tab chose an unpainted footer control');
      await page.keyboard.press('Shift+Tab');
      await focused(page, cancel);
      assert((await hitSamples(cancel)).center, 'nested Cancel is not actually hittable');
      await page.keyboard.press('Tab');
      await focused(page, apply);
      await page.keyboard.press('Tab');
      await focused(page, close);
      assert((await hitSamples(close)).center, 'nested forward wrap chose an unpainted Close');
      assert.deepEqual(await beforeModal(), parentStart, 'nested Tab shifted the underlying settings section or document');
      await page.keyboard.press('Escape');
      await model.waitFor({ state: 'hidden' });
      await focused(page, configure(ids[0]));
      assert.deepEqual(await beforeModal(), parentStart, 'nested Escape shifted the underlying settings section or document');
      assert.equal(await toggle(ids[0]).getAttribute('aria-pressed'), 'true');
      assert.equal(await toggle(ids[1]).getAttribute('aria-pressed'), 'true');
      assert.deepEqual(writes, []);

      const longStart = await beforeModal();
      await nearRightEdge(configure(longCaption));
      await verifyModel(ids[2]);
      const draftName = model.getByPlaceholder(ids[2], { exact: true });
      assert.equal(await draftName.inputValue(), longCaption);
      await exerciseModalityGroups(page, model, interact);
      await draftName.fill('Uncommitted synthetic model name');
      assert.equal(await draftName.inputValue(), 'Uncommitted synthetic model name');
      await interact(cancel);
      await model.waitFor({ state: 'hidden' });
      await focused(page, configure(longCaption));
      await nearRightEdge(configure(longCaption));
      await verifyModel(ids[2]);
      assert.equal(await draftName.inputValue(), longCaption, 'Cancel leaked an edited model draft into its next opening');
      assert.equal(await button(model.getByRole('group', { name: 'Output modalities', exact: true }), 'Image output').getAttribute('aria-pressed'), 'false');
      assert.equal(await button(model.getByRole('group', { name: 'Supported effort levels', exact: true }), 'low').getAttribute('aria-pressed'), 'false');

      await page.keyboard.press('Escape');
      await model.waitFor({ state: 'hidden' });
      await focused(page, configure(longCaption));
      assert.deepEqual(await beforeModal(), longStart, 'opening or restoring the long-caption action scrolled its container');
      assert.equal(await toggle(longCaption).getAttribute('aria-pressed'), 'true');
      assert.deepEqual(writes, []);

      if (mode === 'touch') {
        const managePricing = button(model, 'Manage pricing');
        // The navigation is deliberately covered while the model modal remains open.
        const pricing = page.getByRole('button', { name: 'Model Pricing', exact: true, includeHidden: true });
        const discard = page.getByRole('dialog', { name: 'Discard unapplied model changes?', exact: true });
        const openLong = async () => {
          await list.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
          await paint(page);
          await nearRightEdge(configure(longCaption));
          await verifyModel(ids[2]);
        };
        const returnToEditor = async () => {
          await interact(button(settings, 'Providers & Models'));
          await enterProvider();
        };
        await openLong();
        const unsaved = 'Unapplied isolated pricing-route draft';
        await draftName.fill(unsaved);
        for (const dismiss of [() => page.keyboard.press('Escape'), () => interact(button(discard, 'Cancel'))]) {
          await interact(managePricing);
          await discard.waitFor();
          await focused(page, button(discard, 'Cancel'));
          await dismiss();
          await discard.waitFor({ state: 'hidden' });
          await focused(page, managePricing);
          assert.equal(await draftName.inputValue(), unsaved);
          assert.equal(await pricing.getAttribute('aria-current'), null);
        }
        await interact(managePricing);
        await discard.waitFor();
        await interact(button(discard, 'Discard and open pricing'));
        await discard.waitFor({ state: 'hidden' });
        await model.waitFor({ state: 'hidden' });
        await page.waitForFunction(node => node.getAttribute('aria-current') === 'page', await pricing.elementHandle());
        assert.deepEqual(writes, [], 'explicit discard accidentally saved a Provider/settings draft');

        await returnToEditor();
        await openLong();
        assert.equal(await draftName.inputValue(), longCaption);
        await interact(managePricing);
        await model.waitFor({ state: 'hidden' });
        await page.waitForFunction(node => node.getAttribute('aria-current') === 'page', await pricing.elementHandle());
        assert.equal(await discard.count(), 0, 'pristine model navigation needlessly opened discard confirmation');
        await returnToEditor();
        await list.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await paint(page);
        assert.deepEqual(writes, []);
        console.log('Settings rail and Provider: native forward/reverse keyboard reveals actual nav and secret-free key controls; Manage pricing protects in-memory draft until explicit discard');
      }

      if (mode === 'touch') {
        await exercisePendingCatalog(page, { model, url, interact, openModel: async (label, id) => {
          await list.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
          await paint(page);
          await nearRightEdge(configure(label));
          await verifyModel(id);
        } });
        assert.deepEqual(writes, []);
      }

      await toggle(ids[1]).focus(); // Arrange the genuine native Tab origin.
      await page.keyboard.press('Tab');
      await focused(page, configure(ids[1]));
      await page.keyboard.press('Enter');
      await verifyModel(ids[1]);
      await page.keyboard.press('Escape');
      await model.waitFor({ state: 'hidden' });
      await focused(page, configure(ids[1]));
      assert.equal(await toggle(ids[1]).getAttribute('aria-pressed'), 'true');
      await nearRightEdge(remove(ids[1]));
      await row(ids[1]).waitFor({ state: 'hidden' });
      const survivor = settings.getByRole('group', { name: alias, exact: true });
      await survivor.waitFor();
      assert.equal(await button(survivor, alias).getAttribute('aria-pressed'), 'true', 'removal hit the other model or toggled its draft');
      assert.equal(await button(survivor, 'Configure model: ' + alias).count(), 1);
      assert.equal(await row(longCaption).count(), 1, 'removal hit the separate long-caption fixture');
      assert.equal(await model.count(), 0, 'the Remove edge hit Configure');
      assert.deepEqual(writes, [], 'model-row controls unexpectedly persisted a Provider or Settings change');
      assert.deepEqual(errors, []);
      console.log('Provider model actions ' + mode + ' (fine=' + pointer.fine + ', coarse=' + pointer.coarse + '): unique model IDs and exact long caption including $&, ' +
        (hasTouch ? '32px' : 'compact 1.5rem') + ' shared hit targets, nine samples per control, real edge activation, correct first-focus identity, named AX modality and effort groups with independent pressed states, Cancel/reopen draft isolation, and draft-only removal');
    } finally { await page.close(); }
  }
}
