import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const id = 'qa-provider-pricing';
const names = { a: 'QA model Alpha', b: 'QA model Beta', absent: 'QA model No Fact' };
const modelId = name => 'qa-price-' + name;
const customPrice = (input, reasoning) => ({
  input, output: 6, cacheRead: 0.25, cacheWrite: 0.75, reasoning, currency: 'USD', source: 'manual', overridden: true,
});
const synced = { input: 14, output: 17, reasoning: 19, currency: 'USD', source: 'catalog', overridden: false };
const rateKeys = ['input', 'output', 'cacheRead', 'cacheWrite'];
const oldCatalogPath = '/api/catalog/lookup';
const providerPath = '/api/providers/' + id;
const pricePath = providerPath + '/model-pricing';

async function setupPricing(page, { url, locale = 'en-US', legacy = false, recovery = false }) {
  const record = {
    id, name: 'Pricing-only mock provider', enabled: true, primaryProtocol: 'chat',
    endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' }, keys: [],
    keyRoutingStrategy: 'priority', authHeader: 'auto', customHeaders: {}, extraBody: '',
    proxyMode: 'inherit_global', proxyUrl: '', timeoutMs: 60000, maxConcurrency: 4,
    maxRetries: 2, streamEnabled: true, priceRate: 1,
    models: Object.entries(names).map(([name, displayName], index) => ({
      id: modelId(name), displayName, source: 'manual', picked: true, userEdited: true,
      metadataSource: 'manual', modalities: { input: ['text'], output: ['text'] }, capabilities: {},
      reasoningConfig: { supportedEfforts: [], defaultEffort: '' }, limit: {},
      pricing: customPrice(recovery && name === 'a' ? 1.5 : index + 1, index + 8),
    })),
  };
  const find = key => record.models.find(model => model.id === modelId(key));
  const requests = [], accepted = [], lookups = [], unexpected = [];
  const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
  let manualGate, stagedSync;
  const syncRequests = [];
  const pendingManual = new Set();
  const endpoint = url + '/api/settings';
  const previous = await page.request.get(endpoint);
  assert(previous.ok(), await previous.text());
  const { settings } = await previous.json();
  const reply = (route, status, error, code, current) => route.fulfill({ status, json: { error, code, ...(current && { current }) } });

  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const uri = new URL(request.url());
    const method = request.method();
    const path = uri.pathname;
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, reduceMotion: true } } } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [record] } });
      if (path === oldCatalogPath) {
        const item = uri.searchParams.get('modelId');
        lookups.push(item);
        if (!legacy) return reply(route, 409, 'Browser pricing must not fetch catalog facts', 'unexpected_lookup');
        if (item === modelId('a')) {
          gate.arrived.resolve();
          await gate.release.promise;
        }
        return route.fulfill({ json: { fact: item === modelId('absent') ? null : { pricing: synced } } });
      }
      return route.continue();
    }
    if (method === 'POST' && path === '/api/catalog/sync' && stagedSync) {
      record.models = stagedSync;
      stagedSync = undefined;
      syncRequests.push(path);
      return route.fulfill({ json: { status: { sourceUrl: 'https://fixture.invalid', syncedAt: null,
        providerCount: 1, modelCount: record.models.length, cacheBytes: 0 }, providers: [record] } });
    }
    const body = request.postDataJSON();
    requests.push({ method, path, body });
    if (legacy && method === 'PATCH' && path === providerPath && Array.isArray(body?.models)) {
      record.models = structuredClone(body.models);
      accepted.push(structuredClone(body));
      return route.fulfill({ json: { provider: record } });
    }
    if (!legacy && method === 'PATCH' && path === pricePath && typeof body?.modelId === 'string') {
      const model = record.models.find(item => item.id === body.modelId);
      const operation = body.operation;
      if (!model || !operation) return reply(route, 422, 'Invalid fixture request', 'invalid_request');
      if (operation.kind === 'manual' && manualGate?.key === body.modelId) {
        const held = manualGate;
        manualGate = undefined;
        held.arrived.resolve(structuredClone(body));
        const result = await held.release.promise;
        pendingManual.delete(held);
        if (result?.status === 503) return reply(route, 503, 'Synthetic failed model price', 'service_unavailable');
        if (result?.status === 409) {
          model.pricing = { ...model.pricing, input: result.authoritativeInput };
          return reply(route, 409, 'The saved model pricing changed.', 'pricing_conflict',
            { modelId: model.id, pricing: model.pricing });
        }
      }
      const current = model.pricing ?? null;
      if (operation.kind === 'reset') {
        if (body.modelId === modelId('a')) {
          gate.arrived.resolve();
          await gate.release.promise;
        }
        if (body.modelId === modelId('absent')) {
          return reply(route, 422, 'No synced catalog price is available for this model.', 'catalog_pricing_unavailable');
        }
        if (JSON.stringify(operation.expectedPricing) !== JSON.stringify(current)) {
          // Object property order does not affect actual server equality.
          const keys = [...new Set([...Object.keys(operation.expectedPricing ?? {}), ...Object.keys(current ?? {})])];
          if (keys.some(key => operation.expectedPricing?.[key] !== current?.[key]) || Boolean(current) !== Boolean(operation.expectedPricing)) {
            return reply(route, 409, 'The saved model pricing changed. Reopen the editor to review the latest rates.',
            'pricing_conflict', { modelId: model.id, pricing: current });
          }
        }
        model.pricing = structuredClone(synced);
      } else if (operation.kind === 'manual') {
        const changes = Object.entries(operation.changes ?? {});
        if (operation.expectedCurrency !== (current?.currency ?? 'USD') ||
            changes.some(([key, field]) => !rateKeys.includes(key) || (current?.[key] ?? null) !== field.expected)) {
          return reply(route, 409, 'The saved model pricing changed. Reopen the editor to review the latest rates.',
            'pricing_conflict', { modelId: model.id, pricing: current });
        }
        const next = { ...current, currency: operation.expectedCurrency, source: 'manual', overridden: true };
        for (const [key, field] of changes) {
          if (field.value === null) delete next[key];
          else {
            assert(Number.isFinite(field.value) && field.value >= 0);
            next[key] = field.value;
          }
        }
        model.pricing = next;
      } else return reply(route, 422, 'Invalid pricing operation', 'invalid_operation');
      accepted.push({ body: structuredClone(body), pricing: structuredClone(model.pricing) });
      return route.fulfill({ json: { modelId: model.id, pricing: model.pricing } });
    }
    unexpected.push({ method, path });
    return reply(route, 409, 'No real writes or provider operations from pricing QA', 'forbidden_fixture_write');
  });
  return { find, requests, accepted, lookups, unexpected, gate, syncRequests,
    models: () => structuredClone(record.models),
    stageSync(models) { assert.equal(stagedSync, undefined); stagedSync = structuredClone(models); },
    holdManual(key) {
      assert.equal(manualGate, undefined);
      const hold = { key: modelId(key), arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      manualGate = hold;
      pendingManual.add(hold);
      return hold;
    },
    releaseManual() { for (const hold of pendingManual) hold.release.resolve(); },
  };
}

const priceLabels = {
  english: { settings: 'Settings', section: 'Model Pricing', edit: 'Edit', save: 'Save', cancel: 'Cancel',
    reset: 'Reset to synced price', rate: 'Price rate', fields: ['Input / 1M', 'Output / 1M', 'Cache Read / 1M', 'Cache Write / 1M'] },
  chinese: { settings: '设置', section: '模型定价', edit: '编辑', save: '保存', cancel: '取消',
    reset: '恢复自动同步价', rate: '供应商费率倍率', fields: ['输入 / 1M', '输出 / 1M', '缓存读 / 1M', '缓存写 / 1M'] },
};

async function openPricing(page, url, lang, touch = false) {
  const interact = target => touch ? target.tap() : target.click();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await interact(button(page, lang.settings));
  const modal = page.getByRole('dialog', { name: lang.settings, exact: true });
  await interact(button(modal, lang.section));
  const row = key => modal.getByRole('row').filter({ has: page.getByText(names[key], { exact: true }) });
  await row('b').waitFor();
  return { modal, row, interact };
}

const priceResponse = (page, path, method) => page.waitForResponse(response =>
  new URL(response.url()).pathname === path && response.request().method() === method);
const editorName = (lang, index, key) => lang.fields[index] + ' ' + names[key] + ' ' + modelId(key);
const scopedReset = key => priceLabels.english.reset + ': Pricing-only mock provider · ' + names[key];
const scopedAction = (lang, key, action) => action + (lang === priceLabels.chinese ? '：' : ': ') + 'Pricing-only mock provider · ' + names[key];
const resumeLabel = lang => lang === priceLabels.chinese ? '继续编辑' : 'Resume editing';

async function inspectPricingAX(page, targets) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Accessibility.enable');
    for (const [name, input] of targets) {
      const id = await input.getAttribute('id');
      const labelledBy = await input.getAttribute('aria-labelledby');
      assert(id || labelledBy?.trim().split(/\s+/).length === 2, 'price editor is not associated with its caption or two table headers');
      const selector = id ? '[id=' + JSON.stringify(id) + ']' : 'input[aria-labelledby=' + JSON.stringify(labelledBy) + ']';
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { node } = await cdp.send('DOM.describeNode', { nodeId });
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      const result = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
      assert.deepEqual([result?.ignored, result?.role?.value, result?.name?.value], [false, 'spinbutton', name]);
    }
  } finally { await cdp.detach(); }
}
export async function captureLegacyPricing(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const fixture = await setupPricing(page, { url, legacy: true });
  const lang = priceLabels.english;
  try {
    const { row, interact } = await openPricing(page, url, lang);
    await interact(button(row('a'), lang.reset));
    await fixture.gate.arrived.promise;
    await interact(button(row('b'), lang.edit));
    await row('b').getByRole('spinbutton').first().fill('77');
    const [manual] = await Promise.all([priceResponse(page, providerPath, 'PATCH'), interact(button(row('b'), lang.save))]);
    assert(manual.ok());
    await row('b').getByRole('cell', { name: '$77.00', exact: true }).waitFor();
    assert.equal(fixture.accepted[0].models.find(model => model.id === modelId('b')).pricing.reasoning, undefined,
      'prior browser did not reproduce dropping reasoning in whole-array payload');
    const late = priceResponse(page, providerPath, 'PATCH');
    fixture.gate.release.resolve();
    assert((await late).ok());
    await row('a').getByRole('cell', { name: '$14.00', exact: true }).waitFor();
    await row('b').getByRole('cell', { name: '$2.00', exact: true }).waitFor();
    assert.equal(fixture.find('b').pricing.input, 2);
    const [empty] = await Promise.all([priceResponse(page, providerPath, 'PATCH'), interact(button(row('absent'), lang.reset))]);
    assert(empty.ok());
    assert.equal(fixture.find('absent').pricing, undefined, 'prior browser did not reproduce clearing a known manual price after null lookup');
    await page.getByText('Reset to synced catalog pricing', { exact: true }).first().waitFor();
    console.log('Old exact pricing reproduced: whole-array edit lost reasoning=9, delayed reset Alpha rewrote Beta 77→2, null catalog fact cleared known pricing with success; mock only');
  } finally {
    fixture.gate.release.resolve();
    await page.close();
  }
}

export async function exerciseModelPricing(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = await setupPricing(page, { url });
  await page.addInitScript(() => {
    const seen = new WeakSet();
    window.__qaPricingResetSuccess = 0;
    const exact = 'Reset to synced catalog pricing';
    new MutationObserver(records => {
      for (const { addedNodes } of records) for (const node of addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const candidate of [node, ...node.querySelectorAll('span')]) {
          if (seen.has(candidate) || candidate.tagName !== 'SPAN' || candidate.textContent !== exact) continue;
          seen.add(candidate);
          window.__qaPricingResetSuccess++;
        }
      }
    }).observe(document, { subtree: true, childList: true });
  });
  const lang = priceLabels.english;
  try {
    const { row, interact } = await openPricing(page, url, lang);
    const field = key => row(key).getByRole('spinbutton', { name: editorName(lang, 0, key), exact: true });
    await Promise.all([page.waitForRequest(req => new URL(req.url()).pathname === pricePath && req.method() === 'PATCH'),
      interact(button(row('a'), scopedReset('a')))]);
    await fixture.gate.arrived.promise;
    await interact(button(row('b'), scopedAction(lang, 'b', lang.edit)));
    await inspectPricingAX(page, lang.fields.map((_, index) => {
      const name = editorName(lang, index, 'b');
      return [name, row('b').getByRole('spinbutton', { name, exact: true })];
    }));
    await field('b').fill('77');
    const [saveB] = await Promise.all([priceResponse(page, pricePath, 'PATCH'), interact(button(row('b'), scopedAction(lang, 'b', lang.save)))]);
    assert(saveB.ok(), await saveB.text());
    await row('b').getByRole('cell', { name: '$77.00', exact: true }).waitFor();
    assert.equal(fixture.find('b').pricing.reasoning, 9, 'changing Input overwrote unedited reasoning');
    const bEdit = { modelId: modelId('b'), operation: { kind: 'manual', expectedCurrency: 'USD',
      changes: { input: { expected: 2, value: 77 } } } };
    assert.deepEqual(fixture.accepted.map(result => result.body), [bEdit]);

    const aReset = priceResponse(page, pricePath, 'PATCH');
    fixture.gate.release.resolve();
    const reset = await aReset;
    assert(reset.ok(), await reset.text());
    await row('a').getByRole('cell', { name: '$14.00', exact: true }).waitFor();
    await row('b').getByRole('cell', { name: '$77.00', exact: true }).waitFor();
    assert.deepEqual(fixture.find('a').pricing, synced);
    await page.waitForFunction(() => window.__qaPricingResetSuccess === 1);
    assert.deepEqual(fixture.find('b').pricing, { ...customPrice(2, 9), input: 77 });
    assert.deepEqual(fixture.requests.map(request => request.body), [
      { modelId: modelId('a'), operation: { kind: 'reset', expectedPricing: customPrice(1, 8) } },
      bEdit,
    ]);

    const [unavailable] = await Promise.all([priceResponse(page, pricePath, 'PATCH'), interact(button(row('absent'), scopedReset('absent')))]);
    assert.equal(unavailable.status(), 422);
    assert.equal((await unavailable.json()).code, 'catalog_pricing_unavailable');
    await page.getByText('No synced catalog price is available for this model.', { exact: true }).waitFor();
    assert.equal(fixture.accepted.length, 2, 'missing catalog pricing was acknowledged as a successful save');
    assert.equal(await page.evaluate(() => window.__qaPricingResetSuccess), 1, 'missing catalog price produced a false success toast');
    await row('absent').getByRole('cell', { name: '$3.00', exact: true }).waitFor();
    assert.deepEqual(fixture.find('absent').pricing, customPrice(3, 10));

    await interact(button(row('b'), scopedAction(lang, 'b', lang.edit)));
    await field('b').fill('-1');
    const beforeInvalid = fixture.requests.length;
    await interact(button(row('b'), scopedAction(lang, 'b', lang.save)));
    await paint(page);
    await page.getByText('Enter a non-negative price or leave it blank to clear.', { exact: true }).waitFor();
    assert.equal(await field('b').inputValue(), '-1', 'invalid manual rate discarded the active draft');
    assert.equal(await field('b').getAttribute('aria-invalid'), 'true');
    assert.equal(fixture.requests.length, beforeInvalid, 'invalid manual rate attempted a network write');

    await field('b').fill('85');
    fixture.find('b').pricing.input = 91; // Independent remote change in the synthetic server only.
    const [conflict] = await Promise.all([priceResponse(page, pricePath, 'PATCH'), interact(button(row('b'), scopedAction(lang, 'b', lang.save)))]);
    assert.equal(conflict.status(), 409);
    assert.equal((await conflict.json()).code, 'pricing_conflict');
    await row('b').getByRole('alert').filter({ hasText: /^This price changed elsewhere\.$/ }).waitFor();
    await row('b').getByText('Current · Input / 1M: USD 91', { exact: true }).waitFor();
    assert.equal(fixture.requests.length, beforeInvalid + 1, 'same-field conflict retried without separate intent');
    assert.equal(await field('b').inputValue(), '85', 'same-field conflict discarded the newer draft');
    assert.equal(fixture.find('b').pricing.input, 91, 'same-field conflict overwrote the latest server value');
    assert.equal(fixture.find('b').pricing.reasoning, 9);
    assert.deepEqual(fixture.requests.at(-1).body, { modelId: modelId('b'), operation: {
      kind: 'manual', expectedCurrency: 'USD', changes: { input: { expected: 77, value: 85 } },
    } });
    await interact(button(row('b'), scopedAction(lang, 'b', lang.cancel)));
    await row('b').getByRole('cell', { name: '$91.00', exact: true }).waitFor();
    await interact(button(row('b'), scopedAction(lang, 'b', lang.edit)));
    assert.equal(await field('b').inputValue(), '91', 'explicit Cancel did not discard the recovered attempt');
    await interact(button(row('b'), scopedAction(lang, 'b', lang.cancel)));
    assert.equal(fixture.requests.length, beforeInvalid + 1);
    assert.deepEqual(fixture.lookups, [], 'browser Reset still issued a catalog-fetch request');
    assert.deepEqual(fixture.unexpected, [], 'pricing table attempted a whole-provider or unrelated actual write');
    assert.deepEqual(errors, []);
    console.log('Model pricing: actual concurrent Reset Alpha and save Beta merge target-only with reasoning preserved; absent catalog data and conflicting/invalid drafts never overwrite pricing');
  } finally {
    fixture.gate.release.resolve();
    await page.close();
  }
}

export async function exerciseModelPricingTouch(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, {
    viewport: { width: 430, height: 650 }, locale: 'zh-CN', hasTouch: true, isMobile: true, deviceScaleFactor: 1,
  });
  const fixture = await setupPricing(page, { url, locale: 'zh-CN' });
  const lang = priceLabels.chinese;
  try {
    const { modal, row, interact } = await openPricing(page, url, lang, true);
    const rateCaption = modal.locator('label').filter({ hasText: new RegExp('^' + lang.rate + '$') });
    const rate = modal.getByRole('spinbutton', { name: lang.rate, exact: true });
    await interact(rateCaption);
    await focused(page, rate);
    assert.equal(await rateCaption.getAttribute('for'), await rate.getAttribute('id'));
    assert.equal(await rate.inputValue(), '1');
    await inspectPricingAX(page, [[lang.rate, rate]]);
    await interact(button(row('b'), scopedAction(lang, 'b', lang.edit)));
    const targets = lang.fields.map((_, index) => {
      const name = editorName(lang, index, 'b');
      return [name, row('b').getByRole('spinbutton', { name, exact: true })];
    });
    await inspectPricingAX(page, targets);
    await interact(targets[0][1]);
    await focused(page, targets[0][1]);
    assert.equal(await targets[0][1].inputValue(), '2');
    await interact(button(row('b'), scopedAction(lang, 'b', lang.cancel)));
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.lookups, []);
    assert.deepEqual(fixture.unexpected, []);
    console.log('Model pricing 430px Chinese touch: actual native provider caption focuses the rate, four localized column and model names appear in real Chromium AX, no writes');
  } finally {
    fixture.gate.release.resolve();
    await page.close();
  }
}

export async function exerciseModelPricingRecovery(browser, { url }, { legacy = false } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  const fixture = await setupPricing(page, { url, recovery: true });
  await page.addInitScript(pricePath => {
    window.qaPricingSettled = 0;
    const parse = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const parsed = parse.apply(this, args);
      if (new URL(this.url, location.href).pathname === pricePath) {
        void parsed.then(() => setTimeout(() => { window.qaPricingSettled++; }, 0), () => {});
      }
      return parsed;
    };
  }, pricePath);
  const lang = priceLabels.english;
  const intent = (expected, value) => ({ modelId: modelId('a'), operation: { kind: 'manual',
    expectedCurrency: 'USD', changes: { input: { expected, value } } } });
  try {
    const { modal, row, interact } = await openPricing(page, url, lang);
    const field = key => row(key).getByRole('spinbutton', { name: editorName(lang, 0, key), exact: true });
    const click = (key, label) => interact(button(row(key), legacy ? label : scopedAction(lang, key, label)));
    const saveHeld = async (expected, value) => {
      const before = await page.evaluate(() => window.qaPricingSettled);
      const held = fixture.holdManual('a');
      const ack = priceResponse(page, pricePath, 'PATCH');
      await click('a', lang.save);
      assert.deepEqual(await held.arrived.promise, intent(expected, value));
      return async result => {
        held.release.resolve(result);
        assert.equal((await ack).status(), result.status);
        await page.waitForFunction(previous => window.qaPricingSettled > previous, before);
        await paint(page);
      };
    };
    const retry = async (expected, value) => {
      const response = priceResponse(page, pricePath, 'PATCH');
      await click('a', lang.save);
      assert((await response).ok());
      assert.deepEqual(fixture.requests.at(-1).body, intent(expected, value));
      await field('a').waitFor({ state: 'hidden' });
      assert.equal(fixture.find('a').pricing.input, value);
      assert.equal(fixture.find('a').pricing.reasoning, 8, 'retry changed an unrelated retained price');
    };
    const recovery = async (expected, text) => {
      await row('a').getByText('Your submitted edits were kept. Review the current prices and choose Save to retry.',
        { exact: true }).waitFor();
      await row('a').getByText('Current · Input / 1M: USD ' + expected, { exact: true }).waitFor();
      assert.equal(await field('a').inputValue(), text);
      await focused(page, field('a'));
    };

    await click('a', lang.edit);
    await field('a').fill('32.125');
    const pending = await saveHeld(1.5, 32.125);
    await click('b', lang.edit);
    await field('b').fill('14.875');
    const active = await field('b').elementHandle();
    await pending({ status: 503 });
    assert(await page.evaluate(input => input.isConnected && input === document.activeElement, active));
    assert.equal(await field('b').inputValue(), '14.875');
    assert.deepEqual(fixture.requests.map(request => request.body), [intent(1.5, 32.125)]);
    assert.equal(fixture.find('a').pricing.input, 1.5);
    if (legacy) {
      assert.equal(await row('a').getByRole('alert').count(), 0);
      assert.equal(await row('a').getByText('Price not saved', { exact: true }).count(), 0);
      await click('a', lang.edit);
      assert.equal(await field('a').inputValue(), '1.5');
      assert.deepEqual(fixture.accepted, []);
      console.log('Old exact Chromium: held Alpha 32.125 failed after switching to Beta; no row feedback, reopened Alpha discarded 32.125, no real writes');
      return;
    }

    await row('a').getByText('Price not saved', { exact: true }).waitFor();
    assert.equal(await row('b').getByText('Price not saved', { exact: true }).count(), 0);
    await click('a', resumeLabel(lang));
    await recovery('1.5', '32.125');
    assert.equal(fixture.requests.length, 1, 'opening the recovered editor retried a failed mutation without consent');
    await retry(1.5, 32.125);
    assert.equal(await row('a').getByText('Price not saved', { exact: true }).count(), 0);
    await click('b', resumeLabel(lang));
    assert.equal(await field('b').inputValue(), '14.875', 'unsaved Beta draft disappeared while Alpha was saved');
    assert.equal(fixture.requests.length, 2, 'resuming an unsaved Beta draft caused a pricing write');
    await click('b', lang.cancel);

    await click('a', lang.edit);
    await field('a').fill('53.875');
    const conflict = await saveHeld(32.125, 53.875);
    await field('a').fill('99.75');
    await focused(page, field('a'));
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    await conflict({ status: 409, authoritativeInput: 50.875 });
    assert.equal(fixture.requests.length, 3);
    await interact(button(page, lang.settings));
    await interact(button(modal, lang.section));
    await row('a').getByText('Price conflict', { exact: true }).waitFor();
    await row('a').getByRole('cell', { name: '$50.88', exact: true }).waitFor();
    await click('a', resumeLabel(lang));
    await recovery('50.875', '99.75');
    assert.equal(fixture.requests.length, 3, 'reading conflict state caused an unauthorized retry');
    await retry(50.875, 99.75);
    assert.equal(await row('a').getByText('Price conflict', { exact: true }).count(), 0);

    await click('a', lang.edit);
    await field('a').fill('60');
    const inPlaceConflict = await saveHeld(99.75, 60);
    await inPlaceConflict({ status: 409, authoritativeInput: 59 });
    await row('a').getByRole('alert').filter({ hasText: /^This price changed elsewhere\.$/ }).waitFor();
    await row('a').getByText('Current · Input / 1M: USD 59', { exact: true }).waitFor();
    assert.equal(await field('a').inputValue(), '60');
    assert.equal(fixture.requests.length, 5);
    await retry(59, 60);
    assert.deepEqual(fixture.requests.map(request => request.body), [
      intent(1.5, 32.125), intent(1.5, 32.125), intent(32.125, 53.875), intent(50.875, 99.75),
      intent(99.75, 60), intent(59, 60),
    ]);
    assert.deepEqual(fixture.unexpected, []);
    assert.deepEqual(fixture.lookups, []);
    assert.deepEqual(issues, []);
    console.log('Model pricing: row-scope feedback and submitted values survive switched rows and closed Settings; exact deliberate retries use reviewed authority and preserve unsaved newer text without automatic mutation');
  } finally {
    fixture.releaseManual();
    await page.close();
  }
}

export async function exerciseModelPricingResetTargets(browser, { url }, { legacy = false } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1220, height: 830 } });
  const errors = [], calls = [], unexpected = [], pending = new Set();
  page.on('pageerror', error => errors.push(error.message));
  try {
    const setup = await page.request.get(url + '/api/settings');
    assert(setup.ok(), await setup.text());
    const { settings } = await setup.json();
    const modelNames = ['Alpine fake model', 'Beach fake model'];
    const providers = ['First fixture provider', 'Second fixture provider'].map((name, index) => ({
      id: 'qa-reset-private-provider-' + index, name, enabled: true, primaryProtocol: 'chat',
      endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' }, keys: [], keyRoutingStrategy: 'priority',
      authHeader: 'auto', customHeaders: {}, extraBody: '', proxyMode: 'inherit_global', proxyUrl: '',
      timeoutMs: 60_000, maxConcurrency: 4, maxRetries: 2, streamEnabled: true, priceRate: 1,
      models: modelNames.map((displayName, i) => ({ id: 'qa-reset-fixture-model-' + i,
        displayName, source: 'manual', picked: true, userEdited: true, metadataSource: 'manual',
        modalities: { input: ['text'], output: ['text'] }, capabilities: {},
        reasoningConfig: { supportedEfforts: [], defaultEffort: '' }, limit: {},
        pricing: { ...customPrice(3 + index * 10 + i, 18 + i), currency: index ? 'CNY' : 'USD' },
      })),
    }));
    const original = structuredClone(providers);
    let staged;
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'GET') {
        if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
          appearance: { ...settings.appearance, reduceMotion: true } } } });
        if (path === '/api/providers') return route.fulfill({ json: { providers } });
        if (path === '/api/catalog/lookup') {
          unexpected.push('browser catalog request');
          return route.fulfill({ status: 409, json: { error: 'No catalog requests from reset fixtures' } });
        }
        return route.continue();
      }
      const body = req.postDataJSON();
      const provider = providers.find(item => path === '/api/providers/' + item.id + '/model-pricing');
      const model = provider?.models.find(item => item.id === body?.modelId);
      if (req.method() !== 'PATCH' || !staged || !provider || !model || body?.operation?.kind !== 'reset') {
        unexpected.push([req.method(), path]);
        return route.fulfill({ status: 409, json: { error: 'Pricing test never forwards provider writes or catalog operations' } });
      }
      const entry = { path, body };
      calls.push(entry);
      const held = staged;
      staged = undefined;
      held.arrived.resolve(entry);
      const status = await held.release.promise;
      pending.delete(held);
      if (status === 409) {
        model.pricing = { input: model.pricing.input + 50, reasoning: model.pricing.reasoning,
          source: 'catalog', overridden: false, currency: model.pricing.currency };
        return route.fulfill({ status, json: { code: 'pricing_conflict', error: 'An independent fixture already reset this price',
          current: { modelId: model.id, pricing: model.pricing } } });
      }
      if (status !== 200) return route.fulfill({ status, json: { error: 'Synthetic reset temporarily unavailable' } });
      model.pricing = { input: model.pricing.input + 100, reasoning: model.pricing.reasoning,
        source: 'catalog', overridden: false, currency: model.pricing.currency };
      return route.fulfill({ json: { modelId: model.id, pricing: model.pricing } });
    });
    await page.addInitScript(() => {
      window.qaSuccessfulResetToasts = 0;
      const appended = new WeakSet();
      new MutationObserver(records => {
        for (const { addedNodes } of records) for (const node of addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          for (const item of [node, ...node.querySelectorAll('span')]) {
            if (item instanceof HTMLSpanElement && item.textContent === 'Reset to synced catalog pricing' && !appended.has(item)) {
              appended.add(item);
              window.qaSuccessfulResetToasts++;
            }
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(modal, 'Model Pricing').click();
    const table = index => modal.getByRole('table', { name: 'Model pricing: ' + providers[index].name, exact: true });
    const row = (p, m) => table(p).getByRole('row').filter({ has: page.getByText(modelNames[m], { exact: true }) });
    const short = 'Reset to synced price';
    const reset = (p, m) => button(row(p, m), short + ': ' + providers[p].name + ' · ' + modelNames[m]);
    const start = async (trigger, p, m) => {
      assert(!staged);
      const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      staged = held;
      pending.add(held);
      const path = '/api/providers/' + providers[p].id + '/model-pricing';
      const response = priceResponse(page, path, 'PATCH');
      await trigger.focus();
      await page.keyboard.press('Space');
      assert.deepEqual(await held.arrived.promise, { path, body: { modelId: providers[p].models[m].id,
        operation: { kind: 'reset', expectedPricing: original[p].models[m].pricing } } });
      return async status => {
        held.release.resolve(status);
        assert.equal((await response).status(), status);
        await paint(page);
      };
    };
    if (legacy) {
      const tableList = modal.getByRole('table', { name: '', exact: true });
      await tableList.last().waitFor();
      assert.equal(await tableList.count(), 2);
      const unlabeled = button(modal, short);
      assert.equal(await unlabeled.count(), 4);
      for (const old of await unlabeled.all()) assert((await old.ariaSnapshot()).includes('button "' + short + '"'));
      const old = button(tableList.first().getByRole('row').filter({ has: page.getByText(modelNames[1], { exact: true }) }), short);
      const late = await start(old, 0, 1);
      await late(200);
      await old.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement?.tagName === 'BUTTON'), false);
      await page.keyboard.press('Tab');
      await focused(page, button(modal, 'General & Appearance'));
      assert.deepEqual(unexpected, []);
      console.log('Old exact Chromium: both pricing tables are unnamed, four reset icons share one AX name, successful real Space hits correct blocked route but focus restarts Settings.');
      return;
    }

    const ax = await page.context().newCDPSession(page);
    await ax.send('Accessibility.enable');
    try {
      for (const [p, provider] of providers.entries()) {
        const name = 'Model pricing: ' + provider.name;
        assert.equal(await table(p).count(), 1);
        const { root } = await ax.send('DOM.getDocument');
        const { nodeId } = await ax.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'table[aria-label=' + JSON.stringify(name) + ']' });
        const { node } = await ax.send('DOM.describeNode', { nodeId });
        const { nodes } = await ax.send('Accessibility.getFullAXTree');
        const actual = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
        assert.deepEqual([actual?.ignored, actual?.role?.value, actual?.name?.value], [false, 'table', name]);
      }
    } finally { await ax.detach(); }
    for (const [p, provider] of providers.entries()) {
      for (const [m, displayName] of modelNames.entries()) {
        const exact = short + ': ' + provider.name + ' · ' + displayName;
        const trigger = reset(p, m);
        assert.equal(await trigger.count(), 1);
        assert((await trigger.ariaSnapshot()).includes('button "' + exact + '"'));
        assert.equal(await trigger.getAttribute('data-tooltip-content'), short);
      }
    }
    const target = reset(0, 1);
    await target.hover();
    await page.locator('[role=tooltip]').filter({ hasText: /^Reset to synced price$/ }).waitFor();
    const originalTrigger = await target.elementHandle();
    const rejected = await start(target, 0, 1);
    assert(await page.evaluate(node => node.isConnected && node === document.activeElement, originalTrigger));
    assert.equal(await target.getAttribute('aria-disabled'), 'true');
    await rejected(503);
    await page.getByText('Could not reset this price.', { exact: true }).waitFor();
    assert(await page.evaluate(node => node.isConnected && node === document.activeElement, originalTrigger));
    assert.deepEqual(providers, original);
    const accepted = await start(target, 0, 1);
    await accepted(200);
    await target.waitFor({ state: 'hidden' });
    const next = button(row(0, 1), legacy ? 'Edit' : 'Edit: ' + providers[0].name + ' · ' + modelNames[1]);
    await focused(page, next);
    assert((await hitSamples(next)).center);
    await originalTrigger.dispose();

    const other = reset(1, 0);
    const authorize = await start(other, 1, 0);
    const deliberate = button(row(1, 1), legacy ? 'Edit' : 'Edit: ' + providers[1].name + ' · ' + modelNames[1]);
    await deliberate.focus();
    await authorize(200);
    await other.waitFor({ state: 'hidden' });
    await focused(page, deliberate);
    assert.equal(providers[0].models[1].pricing.currency, 'USD');
    assert.equal(providers[1].models[0].pricing.currency, 'CNY');
    assert.equal(providers[0].models[1].pricing.input, 104);
    assert.equal(providers[1].models[0].pricing.input, 113);
    assert.deepEqual(providers[0].models[0], original[0].models[0]);
    assert.deepEqual(providers[1].models[1], original[1].models[1]);

    await page.waitForFunction(() => window.qaSuccessfulResetToasts === 2);
    const conflictTarget = reset(0, 0);
    const competed = await start(conflictTarget, 0, 0);
    await competed(409);
    await conflictTarget.waitFor({ state: 'hidden' });
    await page.getByText('This price changed elsewhere.', { exact: true }).waitFor();
    await focused(page, button(row(0, 0), legacy ? 'Edit' : 'Edit: ' + providers[0].name + ' · ' + modelNames[0]));
    await row(0, 0).getByRole('cell', { name: '$53.00', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.qaSuccessfulResetToasts), 2, 'an authoritative 409 was announced as a successful reset');
    assert.equal(providers[0].models[0].pricing.currency, 'USD');
    assert.equal(calls.length, 4);
    // Both providers deliberately contain the same model IDs. A draft in
    // one cannot resume or cancel the other provider's draft.
    const edit = (p, m, label) => button(row(p, m), label + ': ' + providers[p].name + ' · ' + modelNames[m]);
    await edit(0, 0, 'Edit').click();
    await row(0, 0).getByRole('spinbutton').first().fill('17.125');
    await edit(1, 0, 'Edit').click();
    await row(1, 0).getByRole('spinbutton').first().fill('29.125');
    await edit(0, 0, 'Resume editing').click();
    assert.equal(await row(0, 0).getByRole('spinbutton').first().inputValue(), '17.125');
    await edit(0, 0, 'Cancel').click();
    await edit(1, 0, 'Resume editing').click();
    assert.equal(await row(1, 0).getByRole('spinbutton').first().inputValue(), '29.125');
    await edit(1, 0, 'Cancel').click();
    assert.equal(calls.length, 4, 'cross-provider draft switching must make no pricing writes');
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('Model Pricing Reset: four target-rich AX names under two named tables, short hover; actual keyboard failure keeps its exact opener, success focuses same row or preserves deliberate newer focus, leaving currencies and other targets intact.');
  } finally {
    for (const hold of pending) hold.release.resolve(503);
    await page.close();
  }
}

export async function exerciseModelPricingDraftParking(browser, { url }, { legacy = false } = {}) {
  for (const locale of ['en-US', 'zh-CN']) {
    const zh = locale === 'zh-CN', lang = zh ? priceLabels.chinese : priceLabels.english;
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 },
      hasTouch: zh, isMobile: zh, deviceScaleFactor: 1 });
    const fixture = await setupPricing(page, { url, locale });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    try {
      const { modal, row, interact } = await openPricing(page, url, lang, zh);
      const click = (key, action) => interact(button(row(key), legacy ? action : scopedAction(lang, key, action)));
      const field = key => row(key).getByRole('spinbutton', { name: editorName(lang, 0, key), exact: true });
      await click('a', lang.edit);
      await field('a').fill('17.123');
      await click('b', lang.edit);
      await field('b').fill('24.567');
      if (legacy) {
        await click('a', lang.edit);
        assert.equal(await field('a').inputValue(), '1');
        assert.deepEqual(fixture.requests, []);
        console.log(locale + ' RED: editing Beta discarded unsubmitted Alpha 17.123, no network write');
        continue;
      }
      await row('a').getByRole('status').filter({ hasText: zh ? /未保存草稿$/ : /Unsaved draft$/ }).waitFor();
      assert.equal(await field('b').inputValue(), '24.567');
      await click('a', resumeLabel(lang));
      assert.equal(await field('a').inputValue(), '17.123');
      await row('b').getByRole('status').filter({ hasText: zh ? /未保存草稿$/ : /Unsaved draft$/ }).waitFor();
      assert.deepEqual(fixture.requests, []);
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'hidden' });
      await interact(button(page, lang.settings));
      await interact(button(modal, lang.section));
      await click('b', resumeLabel(lang));
      assert.equal(await field('b').inputValue(), '24.567');
      await click('b', lang.cancel);
      await click('b', lang.edit);
      assert.equal(await field('b').inputValue(), '2', 'explicit Cancel did not discard Beta');
      await click('b', lang.cancel);
      await click('a', resumeLabel(lang));
      assert.equal(await field('a').inputValue(), '17.123');
      const [response] = await Promise.all([priceResponse(page, pricePath, 'PATCH'), click('a', lang.save)]);
      assert(response.ok());
      assert.deepEqual(fixture.requests.map(request => request.body), [{modelId:modelId('a'),operation:{
        kind:'manual',expectedCurrency:'USD',changes:{input:{expected:1,value:17.123}},
      }}]);
      assert.equal(fixture.find('a').pricing.input, 17.123);
      assert.equal(fixture.find('b').pricing.input, 2);
      assert.deepEqual(fixture.unexpected, []);
      assert.deepEqual(fixture.lookups, []);
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: Alpha and Beta unsaved drafts survive row switch/Settings remount; explicit Cancel only discards exact row; Save writes only Alpha');

      // A deliberately intercepted catalog receipt provides authoritative
      // removal and re-creation of the same provider/model ID. The delayed
      // prior manual response must not affect the new record or its editor.
      const alphaBefore = fixture.models().find(model => model.id === modelId('a'));
      await click('a', lang.edit);
      await field('a').fill('44.125');
      const held = fixture.holdManual('a');
      const late = priceResponse(page, pricePath, 'PATCH');
      await click('a', lang.save);
      assert.deepEqual(await held.arrived.promise, {modelId:modelId('a'),operation:{
        kind:'manual',expectedCurrency:'USD',changes:{input:{expected:17.123,value:44.125}},
      }});
      const sync = async models => {
        fixture.stageSync(models);
        const result = priceResponse(page, '/api/catalog/sync', 'POST');
        await interact(button(modal, zh ? '立即同步最新价格' : 'Sync latest pricing'));
        assert((await result).ok());
      };
      await sync(fixture.models().filter(model => model.id !== modelId('a')));
      await row('a').waitFor({ state: 'hidden' });
      await sync([{...alphaBefore,pricing:{...alphaBefore.pricing,input:9.75}},...fixture.models()]);
      await row('a').waitFor();
      await click('a', lang.edit);
      assert.equal(await field('a').inputValue(), '9.75', 'new incarnation inherited the old draft');
      await field('a').fill('19.875');
      held.release.resolve({ status: 200 });
      assert((await late).ok());
      await paint(page);
      assert.equal(await field('a').inputValue(), '19.875', 'old response replaced the new occurrence draft');
      assert.equal(fixture.find('a').pricing.input, 9.75);
      assert.equal(await row('a').getByText(zh ? '价格未保存' : 'Price not saved', {exact:true}).count(), 0);
      await click('a', lang.cancel);
      await click('a', lang.edit);
      assert.equal(await field('a').inputValue(), '9.75');
      await click('a', lang.cancel);
      assert.equal(fixture.requests.length, 2, 'new occurrence dispatched a price without explicit Save');
      assert.equal(fixture.syncRequests.length, 2);
      assert.deepEqual(fixture.unexpected, []);
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: intercepted catalog removal/re-add retires old price owner, late success cannot alter new occurrence');

      // A parked amount is expressed in its opening currency. A later price
      // currency change must not silently reinterpret those raw numbers.
      await click('b', lang.edit);
      await field('b').fill('12.345');
      await click('a', lang.edit);
      await click('a', lang.cancel);
      await sync(fixture.models().map(model => model.id === modelId('b')
        ? {...model,pricing:{...model.pricing,currency:'CNY',input:5.25}} : model));
      await row('b').getByRole('cell', {name:'¥5.25',exact:true}).waitFor();
      await click('b', resumeLabel(lang));
      assert.equal(await field('b').inputValue(), '12.345');
      await click('b', lang.save);
      await row('b').getByRole('alert').waitFor();
      assert.equal(await field('b').inputValue(), '5.25');
      await row('b').getByText(/USD 12[.]345/).waitFor();
      assert.equal(fixture.requests.length, 2, 'old currency was reinterpreted in a pricing request');
      await click('b', lang.cancel);
      assert.equal(fixture.syncRequests.length, 3);
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: parked old-currency text remains reviewable, requires explicit current-currency input, zero unintended pricing writes');
    } finally { fixture.gate.release.resolve(); fixture.releaseManual(); await page.close(); }
  }
}
