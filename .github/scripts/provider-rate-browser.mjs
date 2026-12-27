import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const id = key => 'qa-serial-rate-' + key;
const title = key => 'QA rate provider ' + key.toUpperCase();
const routePath = (key, legacy = false) => '/api/providers/' + id(key) + (legacy ? '' : '/price-rate');
const price = value => '$' + value.toFixed(2);

const provider = (key, priceRate) => ({
  id: id(key), name: title(key), enabled: true, primaryProtocol: 'chat', keys: [],
  endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' }, keyRoutingStrategy: 'priority',
  authHeader: 'auto', customHeaders: {}, extraBody: '', proxyMode: 'inherit_global', proxyUrl: '',
  timeoutMs: 60_000, maxConcurrency: 4, maxRetries: 2, streamEnabled: true, priceRate,
  models: [{
    id: 'qa-serial-rate-only-model-' + key, displayName: 'QA rate arithmetic ' + key.toUpperCase(),
    picked: true, source: 'manual', metadataSource: 'manual', capabilities: {},
    modalities: { input: ['text'], output: ['text'] }, reasoningConfig: { supportedEfforts: [], defaultEffort: '' },
    limit: {}, pricing: { input: 1, currency: 'USD', source: 'manual', overridden: true },
  }],
});

async function fixture(page, url, legacy = false) {
  const rates = { a: 1, b: 1 };
  const writes = [], accepted = [], unknown = [], held = new Map();
  const settings = await page.request.get(url + '/api/settings');
  assert(settings.ok(), await settings.text());
  const { settings: initial } = await settings.json();

  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: {
        ...initial, locale: 'en-US', appearance: { ...initial.appearance, reduceMotion: true },
      } } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: ['a', 'b'].map(key => provider(key, rates[key])) } });
      return route.continue();
    }
    const key = ['a', 'b'].find(key => path === routePath(key, legacy));
    const body = request.postDataJSON();
    if (method !== 'PATCH' || !key) {
      unknown.push({ method, path, body });
      return route.fulfill({ status: 409, json: { error: 'Provider rates QA never forwards real writes' } });
    }
    const write = { key, body };
    writes.push(write);
    const pending = held.get(key);
    if (pending && !pending.running) {
      pending.running = true;
      pending.arrived.resolve(write);
      const issue = await pending.release.promise;
      held.delete(key);
      if (issue?.status === 409) {
        rates[key] = issue.remote;
        return route.fulfill({ status: 409, json: {
          code: 'provider_rate_conflict', error: 'The saved provider rate changed.',
          current: { priceRate: rates[key] },
        } });
      }
      if (issue?.status === 503) {
        return route.fulfill({ status: 503, json: { error: 'Synthetic temporarily unavailable update' } });
      }
    }
    const value = legacy ? body?.priceRate : body?.value;
    if (!legacy && body?.expected !== rates[key]) {
      return route.fulfill({ status: 409, json: { code: 'provider_rate_conflict',
        current: { priceRate: rates[key] }, error: 'The saved provider rate changed.' } });
    }
    assert(Number.isFinite(value) && value > 0 && value <= 1000);
    rates[key] = value;
    accepted.push({ key, value });
    return route.fulfill({ json: legacy ? { provider: provider(key, value) } : { priceRate: value } });
  });

  return { rates, writes, accepted, unknown,
    hold(key) {
      assert(!held.has(key));
      const ticket = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), running: false };
      held.set(key, ticket);
      return ticket;
    },
    releaseAll() { for (const ticket of held.values()) ticket.release.resolve(); },
  };
}

async function ui(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const opener = button(page, 'Settings');
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await opener.click();
    await button(dialog, 'Model Pricing').click();
    await dialog.getByText(title('a'), { exact: true }).waitFor();
  };
  const card = key => dialog.getByText(title(key), { exact: true }).locator('xpath=ancestor::div[.//label[normalize-space()="Price rate"] and .//table][1]');
  const rate = key => card(key).getByRole('spinbutton', { name: 'Price rate', exact: true });
  const shownPrice = (key, value) => card(key).getByRole('cell', { name: price(value), exact: true });
  const value = async (key, expected) => {
    await page.waitForFunction(({ node, expected }) => node.value === String(expected),
      { node: await rate(key).elementHandle(), expected });
  };
  const commit = async (key, number, via = 'Tab') => {
    await rate(key).fill(String(number));
    await page.keyboard.press(via);
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  };
  await open();
  return { dialog, card, open, close, value, rate, shownPrice, commit };
}
const responseFor = (page, key, number, legacy = false) => page.waitForResponse(response =>
  new URL(response.url()).pathname === routePath(key, legacy) && response.request().method() === 'PATCH' &&
  response.request().postDataJSON()[legacy ? 'priceRate' : 'value'] === number);

export async function captureLegacyProviderRate(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const test = await fixture(page, url, true);
  try {
    const view = await ui(page, url);
    const held = test.hold('a');
    const first = responseFor(page, 'a', 2, true);
    await Promise.all([page.waitForRequest(req => new URL(req.url()).pathname === routePath('a', true) &&
      req.method() === 'PATCH'), view.commit('a', 2)]);
    await held.arrived.promise;
    await view.commit('a', 3, 'Enter');
    assert.equal(await view.rate('a').inputValue(), '3');
    held.release.resolve();
    assert((await first).ok());
    await view.shownPrice('a', 2).waitFor();
    await view.close();
    await view.open();
    assert.equal(await view.rate('a').inputValue(), '2');
    assert.deepEqual(test.writes, [{ key: 'a', body: { priceRate: 2 } }]);
    assert.deepEqual(test.unknown, []);
    console.log('Old exact rate loss: real 1→2 Tab held; real newer 3 Enter disappears after leaving/reopening; only legacy rate 2 was submitted (mock only)');
  } finally {
    test.releaseAll();
    await page.close();
  }
}

export async function exerciseProviderRate(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const test = await fixture(page, url);
  try {
    const view = await ui(page, url);
    const startHeld = async (key, expected, number) => {
      const ticket = test.hold(key);
      const response = responseFor(page, key, number);
      await Promise.all([
        page.waitForRequest(req => new URL(req.url()).pathname === routePath(key) && req.method() === 'PATCH'),
        view.commit(key, number),
      ]);
      assert.deepEqual(await ticket.arrived.promise, { key, body: { expected, value: number } });
      await view.card(key).getByText('Saving rate…', { exact: true }).waitFor();
      return { ...ticket, response };
    };
    const finishPair = async (first, next, expected, issue) => {
      const settled = responseFor(page, 'a', next);
      first.release.resolve(issue);
      const response = await first.response;
      assert.equal(response.status(), issue?.status ?? 200);
      assert((await settled).ok());
      await view.shownPrice('a', next).waitFor();
      await view.value('a', next);
      assert.deepEqual(test.writes.at(-1), { key: 'a', body: { expected, value: next } });
    };
    const simple = async (key, current, next) => {
      const result = responseFor(page, key, next);
      await view.commit(key, next, 'Enter');
      assert((await result).ok());
      await view.shownPrice(key, next).waitFor();
      assert.deepEqual(test.writes.at(-1), { key, body: { expected: current, value: next } });
    };

    const conflictThenRetry = async (pending, desired, remote) => {
      const beforeConflict = test.writes.length;
      pending.release.resolve({ status: 409, remote });
      assert.equal((await pending.response).status(), 409);
      await view.shownPrice('a', remote).waitFor();
      assert.equal(await view.rate('a').inputValue(), String(desired), 'a same-field conflict discarded the latest draft');
      await view.card('a').getByRole('alert').filter({ hasText: /Price rate changed elsewhere/i }).waitFor();
      await view.rate('a').focus();
      await page.keyboard.press('Tab'); // An unrelated blur is not approval to overwrite the newest server value.
      await paint(page);
      assert.equal(test.writes.length, beforeConflict, 'an unsuccessful conflict retried without a new explicit intent');
      const retry = responseFor(page, 'a', desired);
      await button(view.card('a'), 'Retry').click();
      assert((await retry).ok());
      assert.deepEqual(test.writes.at(-1), { key: 'a', body: { expected: remote, value: desired } });
      await view.shownPrice('a', desired).waitFor();
    };

    await view.rate('a').fill('2');
    await paint(page);
    assert.deepEqual(test.writes, [], 'typing before native commit sent a rate write');
    const first = await startHeld('a', 1, 2);
    await view.commit('a', 3, 'Enter');
    await focused(page, view.rate('a'));
    await view.commit('a', 3);
    await paint(page);
    assert.equal(test.writes.length, 1, 'newer or duplicate explicit A write escaped its active owner');
    assert.equal(await view.rate('a').inputValue(), '3');
    await simple('b', 1, 4);
    assert.equal(test.rates.a, 1, 'test did not actually leave A pending while B progressed');
    await finishPair(first, 3, 2);
    assert.deepEqual(test.writes.map(({ key, body }) => [key, body.expected, body.value]), [
      ['a', 1, 2], ['b', 1, 4], ['a', 2, 3],
    ]);
    await view.close();
    await view.open();
    await view.value('a', 3);
    await view.value('b', 4);

    await simple('a', 3, 1);
    const reverse = await startHeld('a', 1, 2);
    await view.commit('a', 1);
    await finishPair(reverse, 1, 2);
    assert.equal(test.rates.a, 1, 'reverting to the formerly saved rate behind an in-flight write was dropped');

    const conflicted = await startHeld('a', 1, 2);
    await view.commit('a', 3);
    await conflictThenRetry(conflicted, 3, 5);
    const failed = await startHeld('a', 3, 2);
    await view.commit('a', 6, 'Enter');
    await finishPair(failed, 6, 3, { status: 503 });

    const terminal = await startHeld('a', 6, 7);
    await conflictThenRetry(terminal, 7, 9);
    assert.deepEqual(test.writes.map(({ key, body }) => [key, body.expected, body.value]), [
      ['a', 1, 2], ['b', 1, 4], ['a', 2, 3], ['a', 3, 1],
      ['a', 1, 2], ['a', 2, 1], ['a', 1, 2], ['a', 5, 3],
      ['a', 3, 2], ['a', 3, 6], ['a', 6, 7], ['a', 9, 7],
    ]);
    const reloaded = await ui(page, url);
    await reloaded.value('a', 7);
    await reloaded.value('b', 4);
    assert.deepEqual(test.rates, { a: 7, b: 4 });
    assert.deepEqual(test.unknown, []);
    assert.deepEqual(errors, []);
    console.log('Provider rates: real native commit queue rebases newer intents, deduplicates identical rates, allows another provider, handles revert/error/conflict and explicit retry, survives reopening/reload; synthetic writes only');
  } finally {
    test.releaseAll();
    await page.close();
  }
}

export async function exerciseDetachedProviderRate(browser, { url }) {
  for (const terminal of ['conflict', 'failure']) {
    const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const test = await fixture(page, url);
    const trailing = [];
    try {
      const view = await ui(page, url);
      const pending = test.hold('a');
      const first = responseFor(page, 'a', 2);
      await Promise.all([
        page.waitForRequest(req => new URL(req.url()).pathname === routePath('a') && req.method() === 'PATCH'),
        view.commit('a', 2),
      ]);
      assert.deepEqual(await pending.arrived.promise, { key: 'a', body: { expected: 1, value: 2 } });
      await view.commit('a', 3, 'Enter');
      await view.rate('a').fill('4'); // Mere typing after a different, already-committed value.
      await view.close();
      assert.equal(test.writes.length, 1);
      if (terminal === 'conflict') {
        pending.release.resolve({ status: 409, remote: 9 });
        assert.equal((await first).status(), 409);
      } else {
        const last = responseFor(page, 'a', 3);
        // Apply the already-pending first action; fail only the genuinely
        // queued request after Settings has unmounted. Never forward it.
        await page.route(url + routePath('a'), route => {
          trailing.push(route.request().postDataJSON());
          return route.fulfill({ status: 503, json: { error: 'Synthetic final queued failure after dismissal' } });
        }, { times: 1 });
        pending.release.resolve();
        assert((await first).ok());
        assert.equal((await last).status(), 503);
      }
      await paint(page);
      await view.open();
      const confirmed = terminal === 'conflict' ? 9 : 2;
      await view.shownPrice('a', confirmed).waitFor();
      assert.equal(await view.rate('a').inputValue(), '3',
        'reopening lost the last explicitly submitted rate or wrongly promoted uncommitted typing');
      const feedback = view.card('a').getByRole('alert').filter({ hasText: terminal === 'conflict'
        ? /Price rate changed elsewhere.*Your draft was kept/i : /Could not save this provider rate.*Your draft was kept/i });
      await feedback.waitFor();
      assert.deepEqual(test.writes.map(write => write.body), [{ expected: 1, value: 2 }]);
      assert.deepEqual(trailing, terminal === 'conflict' ? [] : [{ expected: 2, value: 3 }]);
      const retried = responseFor(page, 'a', 3);
      await button(view.card('a'), 'Retry').click();
      assert((await retried).ok());
      await view.shownPrice('a', 3).waitFor();
      await view.value('a', 3);
      await feedback.waitFor({ state: 'hidden' });
      assert.deepEqual(test.writes.map(write => write.body), [{ expected: 1, value: 2 }, { expected: confirmed, value: 3 }]);

      await view.rate('a').fill('44'); // No action to commit in this opening.
      await view.close();
      await view.open();
      await view.value('a', 3);
      assert.equal(await button(view.card('a'), 'Retry').count(), 0);
      assert.equal(test.writes.length, 2);
      assert.deepEqual(test.unknown, []);
      assert.deepEqual(errors, []);
    } finally {
      test.releaseAll();
      await page.close();
    }
  }
  console.log('Provider rate across closed Settings: queued explicit draft, authoritative value and real Retry survive 409/final 503; later uncommitted typing does not become a queued or recovered write');
}

export async function exerciseProviderGeneralPricingIsolation(browser, { url, legacy = false }) {
  const layout = { viewport: { width: 1280, height: 820 } };
  const general = await makeIsolatedPage(browser, url, layout);
  const pricing = await makeIsolatedPage(browser, url, layout);
  const errors = [], mutations = [], unexpected = [];
  for (const page of [general, pricing]) page.on('pageerror', error => errors.push(error.message));
  let stored = provider('a', 1);
  const rateEndpoint = routePath('a');
  const providerEndpoint = routePath('a', true);
  const modelEndpoint = providerEndpoint + '/model-pricing';
  const renamed = 'QA renamed independently of pricing';
  const modelId = stored.models[0].id;
  stored.models[0].pricing.reasoning = 9;
  try {
    const initialResponse = await general.request.get(url + '/api/settings');
    assert(initialResponse.ok(), await initialResponse.text());
    const { settings } = await initialResponse.json();
    const routeFor = (owner, page) => page.route(candidate =>
      new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request();
      const method = request.method();
      const path = new URL(request.url()).pathname;
      if (method === 'GET') {
        if (path === '/api/settings') return route.fulfill({ json: { settings: {
          ...settings, locale: 'en-US', appearance: { ...settings.appearance, reduceMotion: true },
        } } });
        if (path === '/api/providers') return route.fulfill({ json: { providers: [stored] } });
        return route.continue();
      }
      const body = request.postDataJSON();
      if (method === 'PATCH' && owner === 'pricing' && path === (legacy ? providerEndpoint : rateEndpoint)) {
        mutations.push({ owner, path, body });
        if (!legacy) assert.equal(body.expected, stored.priceRate);
        stored.priceRate = legacy ? body.priceRate : body.value;
        return route.fulfill({ json: legacy ? { provider: stored } : { priceRate: stored.priceRate } });
      }
      if (method === 'PATCH' && owner === 'pricing' && path === modelEndpoint) {
        mutations.push({ owner, path, body });
        const before = stored.models[0].pricing.input;
        const after = before === 1 ? 77 : 13;
        assert.deepEqual(body, { modelId, operation: { kind: 'manual', expectedCurrency: 'USD',
          changes: { input: { expected: before, value: after } } } });
        stored.models[0].pricing.input = after;
        return route.fulfill({ json: { modelId, pricing: stored.models[0].pricing } });
      }
      if (method === 'PATCH' && owner === 'general' && path === providerEndpoint) {
        mutations.push({ owner, path, body });
        const { preserveModelPricing, ...patch } = structuredClone(body);
        if (preserveModelPricing && patch.models) {
          patch.models = patch.models.map(model => {
            const previous = stored.models.find(candidate => candidate.id === model.id);
            return previous ? { ...model, pricing: previous.pricing } : model;
          });
        }
        stored = { ...stored, ...patch };
        return route.fulfill({ json: { provider: stored } });
      }
      unexpected.push({ owner, method, path });
      return route.fulfill({ status: 409, json: { error: 'Two-page provider QA only accepts the three known mock operations' } });
    });
    await routeFor('general', general);
    await routeFor('pricing', pricing);

    const openSettings = async (page, section) => {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await button(page, 'Settings').click();
      const drawer = page.getByRole('dialog', { name: 'Settings', exact: true });
      await button(drawer, section).click();
      return drawer;
    };

    const editor = await openSettings(general, 'Providers & Models');
    await editor.getByRole('button', { name: /^QA rate provider A/ }).click();
    await editor.getByPlaceholder('e.g. Primary Relay', { exact: true }).fill(renamed);

    const book = await openSettings(pricing, 'Model Pricing');
    const rate = book.getByRole('spinbutton', { name: 'Price rate', exact: true });
    await rate.fill('2');
    const rateSaved = responseFor(pricing, 'a', 2, legacy);
    await pricing.keyboard.press('Tab');
    assert((await rateSaved).ok());
    const modelName = 'QA rate arithmetic A';
    const priceRow = (drawer, providerName) => (legacy ? drawer : drawer.getByRole('table', {
      name: 'Model pricing: ' + providerName, exact: true,
    })).getByRole('row').filter({ has: pricing.getByText(modelName, { exact: true }) });
    const priceAction = (row, providerName, action) => button(row, legacy ? action : action + ': ' + providerName + ' · ' + modelName);
    const row = priceRow(book, title('a'));
    await row.getByRole('cell', { name: '$2.00', exact: true }).waitFor();
    await priceAction(row, title('a'), 'Edit').click();
    const input = row.getByRole('spinbutton', { name: /^Input \/ 1M QA rate arithmetic A/ });
    await input.fill('77');
    const [modelSaved] = await Promise.all([
      pricing.waitForResponse(response => new URL(response.url()).pathname === modelEndpoint && response.request().method() === 'PATCH'),
      priceAction(row, title('a'), 'Save').click(),
    ]);
    assert(modelSaved.ok());
    await row.getByRole('cell', { name: '$154.00', exact: true }).waitFor();
    assert.deepEqual([stored.priceRate, stored.models[0].pricing.input, stored.models[0].pricing.reasoning], [2, 77, 9]);

    const [saved] = await Promise.all([
      general.waitForResponse(response => new URL(response.url()).pathname === providerEndpoint && response.request().method() === 'PATCH'),
      button(editor, 'Save provider').click(),
    ]);
    assert(saved.ok());
    await editor.getByRole('button', { name: new RegExp('^' + renamed) }).waitFor();
    assert.equal(stored.name, renamed);
    if (legacy) {
      assert.deepEqual([stored.priceRate, stored.models[0].pricing.input], [1, 1],
        'old whole-provider payload no longer reproduced replacing both independent pricing updates');
      console.log('Old exact two-page ProviderEditor Save sent a stale whole provider; unrelated rename reverted rate 2→1 and model input 77→1 (mock only)');
    } else {
      assert.deepEqual([stored.priceRate, stored.models[0].pricing.input, stored.models[0].pricing.reasoning], [2, 77, 9]);
      const rename = mutations.at(-1);
      assert.deepEqual([rename.owner, rename.path, rename.body.name], ['general', providerEndpoint, renamed]);
      assert.equal(Object.hasOwn(rename.body, 'priceRate'), false, 'untouched provider rate was included in General Save');
      assert.equal(Object.hasOwn(rename.body, 'models'), false, 'untouched model pricing array was included in General Save');
      const reopened = await openSettings(pricing, 'Model Pricing');
      await reopened.getByText(renamed, { exact: true }).waitFor();
      assert.equal(await reopened.getByRole('spinbutton', { name: 'Price rate', exact: true }).inputValue(), '2');
      await reopened.getByRole('cell', { name: '$154.00', exact: true }).waitFor();

      // Now deliberately edit one model's General metadata. This time a
      // models array is appropriate, but its pricing snapshot is not owned.
      await editor.getByRole('button', { name: new RegExp('^' + renamed) }).click();
      const group = editor.getByRole('group', { name: 'QA rate arithmetic A', exact: true });
      const picked = button(group, 'QA rate arithmetic A');
      assert.equal(await picked.getAttribute('aria-pressed'), 'true');
      await picked.click();
      assert.equal(await picked.getAttribute('aria-pressed'), 'false');

      const activeRow = priceRow(reopened, renamed);
      await priceAction(activeRow, renamed, 'Edit').click();
      await activeRow.getByRole('spinbutton', { name: /^Input \/ 1M QA rate arithmetic A/ }).fill('13');
      const [nextPrice] = await Promise.all([
        pricing.waitForResponse(response => new URL(response.url()).pathname === modelEndpoint && response.request().method() === 'PATCH'),
        priceAction(activeRow, renamed, 'Save').click(),
      ]);
      assert(nextPrice.ok());
      await activeRow.getByRole('cell', { name: '$26.00', exact: true }).waitFor();
      const [pickedSaved] = await Promise.all([
        general.waitForResponse(response => new URL(response.url()).pathname === providerEndpoint && response.request().method() === 'PATCH'),
        button(editor, 'Save provider').click(),
      ]);
      assert(pickedSaved.ok());
      await editor.getByRole('button', { name: new RegExp('^' + renamed) }).waitFor();
      const metadata = mutations.at(-1);
      assert.deepEqual([metadata.owner, metadata.path, metadata.body.preserveModelPricing], ['general', providerEndpoint, true]);
      assert.equal(Object.hasOwn(metadata.body, 'priceRate'), false);
      assert.equal(metadata.body.models.find(model => model.id === modelId).picked, false);
      assert.deepEqual([stored.models[0].picked, stored.priceRate, stored.models[0].pricing.input, stored.models[0].pricing.reasoning],
        [false, 2, 13, 9], 'General model metadata update replaced an independently accepted price');
      const finalPricing = await openSettings(pricing, 'Model Pricing');
      await finalPricing.getByRole('cell', { name: '$26.00', exact: true }).waitFor();
      console.log('Actual two-page ProviderEditor name/Picked saves preserve unrelated provider rate and newer model prices; untouched fields omitted, explicit model metadata owns only itself; mock only');
    }
    assert.equal(mutations.length, legacy ? 3 : 5);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([general.close(), pricing.close()]);
  }
}
