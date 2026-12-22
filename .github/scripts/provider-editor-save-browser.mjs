import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const providerId = 'qa-provider-save-draft';
const originalName = 'QA provider save snapshot';
const otherId = 'qa-provider-other-editor';
const otherName = 'QA provider independent editor';
const rejected = 'Synthetic provider save temporarily unavailable';
const nameLabel = 'Display name';
const endpointLabel = 'OpenAI Chat Completions URL';
const timeoutLabel = 'Timeout (ms)';
const fixtureModel = 'QA provider owned child';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const provider = {
  id: providerId, name: originalName, enabled: true, primaryProtocol: 'chat', keys: [],
  endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' }, keyRoutingStrategy: 'priority',
  authHeader: 'auto', customHeaders: {}, extraBody: '', proxyMode: 'inherit_global', proxyUrl: '',
  timeoutMs: 60_000, maxConcurrency: 4, maxRetries: 2, streamEnabled: true, priceRate: 1,
  models: [{ id: 'qa-provider-owned-model', displayName: fixtureModel, picked: true, source: 'manual',
    metadataSource: 'manual', capabilities: {}, modalities: { input: ['text'], output: ['text'] },
    reasoningConfig: { supportedEfforts: [], defaultEffort: '' }, limit: {} }],
};
const summary = ({ method, body }) => [method, body.name, body.timeoutMs];

async function makeFixture(browser, url, { trackFirstAck = false, withKeys = false, ...options } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1200, height: 800 }, ...options });
  const seed = await page.request.get(url + '/api/settings');
  assert(seed.ok(), await seed.text());
  const { settings } = await seed.json();
  const initialProvider = structuredClone(provider);
  if (withKeys) initialProvider.keys = [1, 2].map(index => ({
    id: 'private-test-account-id-' + index, label: 'Synthetic ordinal fixture ' + index,
    apiKey: '', hasApiKey: true, enabled: true, weight: 10,
  }));
  const stored = new Map([[providerId, initialProvider],
    [otherId, { ...structuredClone(provider), id: otherId, name: otherName }]]);
  if (trackFirstAck) {
    await page.addInitScript(path => {
      const originalJson = Response.prototype.json;
      Response.prototype.json = function (...args) {
        const result = originalJson.apply(this, args);
        if (new URL(this.url, location.href).pathname === path) {
          // Mark the real client decode, then let its promise continuations and React run.
          void result.then(() => setTimeout(() => { window.qaProviderAParsed = true; }, 0), () => {});
        }
        return result;
      };
    }, '/api/providers/' + providerId);
  }
  const writes = [], unknown = [], errors = [];
  const holds = new Set();
  let active;
  page.on('pageerror', err => errors.push(err.message));
  await page.route(candidate => new URL(candidate).pathname.startsWith('/api/') &&
    new URL(candidate).origin === url, async route => {
    const req = route.request();
    const method = req.method(), path = new URL(req.url()).pathname;
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: {
        ...settings, locale: 'en-US', appearance: { ...settings.appearance, reduceMotion: true },
      } } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [...stored.values()] } });
      return route.continue();
    }
    const body = req.postDataJSON();
    const id = body?.id;
    const isCreate = method === 'POST' && path === '/api/providers' && /^prov_[a-z0-9_]+$/i.test(id);
    const isUpdate = method === 'PATCH' && typeof id === 'string' && path === '/api/providers/' + id && stored.has(id);
    if (!isCreate && !isUpdate) {
      unknown.push({ method, path });
      return route.fulfill({ status: 409, json: { error: 'Provider Editor QA never forwards writes' } });
    }
    const entry = { method, path, body };
    writes.push(entry);
    const hold = active;
    active = undefined;
    if (hold) {
      hold.arrived.resolve(entry);
      const status = await hold.release.promise;
      holds.delete(hold);
      if (status === 503) return route.fulfill({ status, json: { error: rejected } });
    }
    if (isCreate && stored.has(id)) {
      return route.fulfill({ status: 409, json: { error: 'Unexpected repeated creation' } });
    }
    const accepted = { ...stored.get(id), ...body };
    stored.set(id, accepted);
    return route.fulfill({ status: isCreate ? 201 : 200, json: { provider: accepted } });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await button(page, 'Settings').click();
  const settingsDialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await button(settingsDialog, 'Providers & Models').click();
  const edit = name => settingsDialog.getByRole('button', { name: new RegExp('^' + name + '(?:\\s|$)') }).click();
  const back = button(settingsDialog, 'Back to providers');
  const name = settingsDialog.getByPlaceholder('e.g. Primary Relay', { exact: true });
  const save = button(settingsDialog, 'Save provider');
  const advanced = () => button(settingsDialog, 'Advanced network, proxy & concurrency').click();
  const rawTimeout = () => settingsDialog.locator('input[type=number][min="5000"]');
  const response = title => page.waitForResponse(candidate => /^\/api\/providers(?:\/[^/]+)?$/.test(new URL(candidate.url()).pathname) &&
    /^(POST|PATCH)$/.test(candidate.request().method()) && candidate.request().postDataJSON()?.name === title);
  const holdSave = async title => {
    assert(!active);
    const hold = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    active = hold;
    holds.add(hold);
    const result = response(title);
    await save.click();
    await button(settingsDialog, 'Saving…').waitFor();
    return { entry: await hold.arrived.promise, release: hold.release.resolve, result };
  };
  const commit = async (title, status = 200) => {
    const result = response(title);
    await save.click();
    assert.equal((await result).status(), status);
  };
  return { page, settingsDialog, edit, back, name, save, advanced, rawTimeout, holdSave, commit, writes, stored, unknown, errors,
    async close() {
      for (const hold of holds) hold.release.resolve();
      await page.close();
    },
  };
}

export async function captureLegacyProviderEditorDraft(browser, { url }) {
  const test = await makeFixture(browser, url);
  try {
    await test.edit(originalName);
    await test.name.fill('First provider draft');
    const held = await test.holdSave('First provider draft');
    await test.name.fill('Second provider draft');
    await focused(test.page, test.name);
    assert.equal(await test.name.inputValue(), 'Second provider draft');
    held.release();
    assert((await held.result).ok());
    await test.back.waitFor({ state: 'hidden' });
    await test.edit('First provider draft');
    assert.equal(await test.name.inputValue(), 'First provider draft');
    assert.deepEqual(test.writes.map(summary), [['PATCH', 'First provider draft', 60_000]]);
    assert.deepEqual(test.unknown, []);
    console.log('Old exact Chromium: first held Provider Save closed the form and discarded a genuinely newer draft (synthetic writes only)');
  } finally {
    await test.close();
  }
}

export async function exerciseProviderEditorDraft(browser, { url }) {
  const test = await makeFixture(browser, url);
  const { page, settingsDialog, name, save, back, writes, stored } = test;
  try {
    await test.edit(originalName);
    await name.fill('First provider draft');
    const first = await test.holdSave('First provider draft');
    assert.deepEqual(summary(first.entry), ['PATCH', 'First provider draft', 60_000]);
    await name.fill('Second provider draft');
    await focused(page, name);
    first.release();
    assert((await first.result).ok());
    await save.waitFor();
    assert.equal(await name.inputValue(), 'Second provider draft');
    await focused(page, name);
    assert((await hitSamples(name)).center, 'acknowledging the old snapshot hid the active newer field');
    assert.equal(stored.get(providerId).name, 'First provider draft');
    assert.equal(writes.length, 1, 'newer typing was auto-submitted');

    await back.click();
    const guard = page.getByRole('dialog', { name: 'Discard unsaved provider changes?', exact: true });
    await guard.waitFor();
    await page.keyboard.press('Escape');
    await guard.waitFor({ state: 'hidden' });
    assert.equal(await name.inputValue(), 'Second provider draft');
    assert.equal(writes.length, 1);
    await test.commit('Second provider draft');
    await back.waitFor({ state: 'hidden' });
    await test.edit('Second provider draft');
    assert.equal(await name.inputValue(), 'Second provider draft');

    await test.advanced();
    const timeout = test.rawTimeout();
    await timeout.waitFor();
    await timeout.fill('61000');
    const numeric = await test.holdSave('Second provider draft');
    assert.deepEqual(summary(numeric.entry), ['PATCH', 'Second provider draft', 61_000]);
    // No blur, no name change: guard only the raw number being edited after Save.
    await timeout.fill('64001');
    await focused(page, timeout);
    numeric.release();
    assert((await numeric.result).ok());
    await save.waitFor();
    assert.equal(await timeout.inputValue(), '64001', 'older acknowledgement overwrote a newer raw numeric input');
    await focused(page, timeout);
    assert((await hitSamples(timeout)).center);
    assert.equal(stored.get(providerId).timeoutMs, 61_000);
    assert.equal(writes.length, 3);
    await test.commit('Second provider draft');
    await back.waitFor({ state: 'hidden' });
    assert.equal(stored.get(providerId).timeoutMs, 64_001);

    await test.edit('Second provider draft');
    await name.fill('Rejected provider draft');
    const pendingError = await test.holdSave('Rejected provider draft');
    await name.fill('Draft after rejection');
    await focused(page, name);
    pendingError.release(503);
    assert.equal((await pendingError.result).status(), 503);
    await page.getByText(rejected, { exact: true }).waitFor();
    await save.waitFor();
    await focused(page, name);
    assert.equal(await name.inputValue(), 'Draft after rejection');
    assert.equal(stored.get(providerId).name, 'Second provider draft');
    assert.equal(writes.length, 5);
    await test.commit('Draft after rejection');
    await back.waitFor({ state: 'hidden' });
    assert.equal(stored.get(providerId).name, 'Draft after rejection');

    await button(settingsDialog, 'Add provider').click();
    const template = page.getByRole('dialog', { name: 'Add model provider', exact: true });
    await template.getByRole('button', { name: /Custom Relay \/ Endpoint/i }).click();
    await name.fill('New provider first draft');
    const create = await test.holdSave('New provider first draft');
    assert.equal(create.entry.method, 'POST');
    await name.fill('New provider later draft');
    await focused(page, name);
    create.release();
    assert.equal((await create.result).status(), 201);
    await save.waitFor();
    assert.equal(await name.inputValue(), 'New provider later draft');
    await focused(page, name);
    assert.equal(stored.get(create.entry.body.id).name, 'New provider first draft');
    assert.equal(writes.length, 7);
    await test.commit('New provider later draft');
    await back.waitFor({ state: 'hidden' });
    assert.equal(writes.at(-1).path, '/api/providers/' + create.entry.body.id);
    assert.equal(stored.get(create.entry.body.id).name, 'New provider later draft');
    assert.deepEqual(writes.map(summary), [
      ['PATCH', 'First provider draft', 60_000], ['PATCH', 'Second provider draft', 60_000],
      ['PATCH', 'Second provider draft', 61_000], ['PATCH', 'Second provider draft', 64_001],
      ['PATCH', 'Rejected provider draft', 64_001], ['PATCH', 'Draft after rejection', 64_001],
      ['POST', 'New provider first draft', 60_000], ['PATCH', 'New provider later draft', 60_000],
    ]);
    assert.deepEqual(test.unknown, []);
    assert.deepEqual(test.errors, []);
    console.log('Provider Editor: older Save preserves current name/raw-number draft and focus; dirty cancel, errors, normal close, and first create then update use exact explicit synthetic writes');
  } finally {
    await test.close();
  }
}

export async function exerciseProviderEditorNestedDraft(browser, { url }, { legacy = false } = {}) {
  const test = await makeFixture(browser, url);
  const { page, settingsDialog, name, save, back, writes, stored } = test;
  try {
    await test.edit(originalName);
    await test.advanced();
    const timeout = test.rawTimeout();
    await timeout.fill('120000');
    await focused(page, timeout);
    await page.keyboard.press('Escape');
    const guard = page.getByRole('dialog', { name: 'Discard unsaved provider changes?', exact: true });
    if (legacy) {
      await settingsDialog.waitFor({ state: 'hidden' });
      assert.equal(await guard.count(), 0);
      assert.deepEqual(writes, []);
      await button(page, 'Settings').click();
      await button(settingsDialog, 'Providers & Models').click();
      await test.edit(originalName);
    } else {
      await guard.waitFor();
      await button(guard, 'Cancel').click();
      await guard.waitFor({ state: 'hidden' });
      assert.equal(await timeout.inputValue(), '120000');
      assert.deepEqual(writes, []);
      // Restore the original raw value without submitting; the pending parent save below only changes its name.
      await timeout.fill('60000');
    }

    await name.fill('Parent accepted draft');
    const pending = await test.holdSave('Parent accepted draft');
    assert.equal(pending.entry.body.models, undefined, 'parent submitted an untouched array');
    const configure = button(settingsDialog, 'Configure model: ' + fixtureModel);
    await configure.click();
    const child = page.getByRole('dialog', { name: 'Model Configuration', exact: true });
    const childName = child.getByRole('textbox', { name: nameLabel, exact: true });
    await childName.fill('Child newer draft');
    await focused(page, childName);
    const activeInput = await childName.elementHandle();
    pending.release();
    assert((await pending.result).ok());
    if (legacy) {
      await child.waitFor({ state: 'hidden' });
      await back.waitFor({ state: 'hidden' });
      assert.deepEqual(writes.map(summary), [['PATCH', 'Parent accepted draft', 60_000]]);
      assert.equal(stored.get(providerId).models[0].displayName, fixtureModel);
      console.log('Old exact Chromium: focused raw Timeout Esc skipped discard before blur; parent acknowledgement unmounted a dirty nested Model Configuration (synthetic only)');
      return;
    }
    // Parent is inert while the child owns the modal, so wait for its real button state without accessibility lookup.
    await page.locator('button').filter({ hasText: /^Save provider$/ }).waitFor();
    assert.equal(await childName.inputValue(), 'Child newer draft');
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, activeInput),
      'the acknowledged parent replaced the exact open child field or stole its focus');
    assert((await hitSamples(childName)).center);
    assert.equal(writes.length, 1);
    assert.equal(stored.get(providerId).models[0].displayName, fixtureModel);

    await button(child, 'Apply').click();
    await child.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 1, 'Apply wrote before explicit Provider Save');
    await test.commit('Parent accepted draft');
    await back.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 2);
    assert.equal(writes[1].body.preserveModelPricing, true);
    assert.equal(stored.get(providerId).models[0].displayName, 'Child newer draft');
    assert.deepEqual(test.unknown, []);
    assert.deepEqual(test.errors, []);
    console.log('Provider Editor: fresh raw-number Escape is guarded before blur, and a parent Save acknowledgement retains live child input and focus until explicit Apply then Save');
  } finally {
    await test.close();
  }
}

export async function exerciseProviderEditorRawValidation(browser, { url }, { legacy = false } = {}) {
  const test = await makeFixture(browser, url);
  const { page, settingsDialog, save, back, writes, stored } = test;
  try {
    await test.edit(originalName);
    await test.advanced();
    const timeout = test.rawTimeout();
    await timeout.fill('');
    await focused(page, timeout);
    await save.click();
    if (legacy) {
      await back.waitFor({ state: 'hidden' });
      assert.deepEqual(writes.map(summary), [['PATCH', originalName, 5000]]);
      console.log('Old exact Chromium: blank Timeout followed by native Save silently persisted a lower clamped value 5000 (synthetic only)');
      return;
    }
    await page.getByText('Enter a complete number before saving.', { exact: true }).waitFor();
    await focused(page, timeout);
    assert.equal(await timeout.getAttribute('aria-invalid'), 'true');
    assert.equal(await timeout.inputValue(), '', 'invalid unfinished input was silently replaced');
    assert.deepEqual(writes, [], 'blank native Timeout still sent an automatic clamped write');

    await timeout.fill('120000');
    await test.commit(originalName);
    await back.waitFor({ state: 'hidden' });
    assert.equal(stored.get(providerId).timeoutMs, 120_000);

    await test.edit(originalName);
    await test.advanced();
    const timeoutAfterSave = test.rawTimeout();
    await timeoutAfterSave.fill('130000');
    await button(settingsDialog, 'Close').click();
    const guard = page.getByRole('dialog', { name: 'Discard unsaved provider changes?', exact: true });
    await guard.waitFor();
    await button(guard, 'Cancel').click();
    await guard.waitFor({ state: 'hidden' });
    assert.equal(await timeoutAfterSave.inputValue(), '130000');
    assert.deepEqual(writes.map(summary), [['PATCH', originalName, 120_000]]);
    await button(settingsDialog, 'Close').click();
    await guard.waitFor();
    await button(guard, 'Discard').click();
    await settingsDialog.waitFor({ state: 'hidden' });
    assert.deepEqual(writes.map(summary), [['PATCH', originalName, 120_000]]);
    assert.equal(stored.get(providerId).timeoutMs, 120_000);
    assert.deepEqual(test.unknown, []);
    assert.deepEqual(test.errors, []);
    console.log('Provider Editor: real blank numeric blur/Save retains validation and sends no clamped write; correction explicitly saves, Settings Close guards raw draft, Cancel retains, and Discard alone leaves');
  } finally {
    await test.close();
  }
}

export async function exerciseProviderEditorLifetime(browser, { url }) {
  for (const status of [200, 503]) {
    const test = await makeFixture(browser, url, { trackFirstAck: true });
    const { page, settingsDialog, name, writes, stored } = test;
    try {
      await test.edit(originalName);
      await name.fill('First provider submitted');
      const pending = await test.holdSave('First provider submitted');
      await name.fill('First provider discarded draft');
      await button(settingsDialog, 'Close').click();
      const guard = page.getByRole('dialog', { name: 'Discard unsaved provider changes?', exact: true });
      await guard.waitFor();
      await button(guard, 'Discard').click();
      await settingsDialog.waitFor({ state: 'hidden' });

      await button(page, 'Settings').click();
      await button(settingsDialog, 'Providers & Models').click();
      await test.edit(otherName);
      await name.fill('Unsubmitted second provider');
      await focused(page, name);
      const active = await name.elementHandle();
      const staleMessage = page.getByText(status === 503 ? rejected : 'Saved', { exact: true });
      const staleCount = await staleMessage.count();
      pending.release(status);
      assert.equal((await pending.result).status(), status);
      await page.waitForFunction(() => window.qaProviderAParsed === true);
      await paint(page);
      assert(await page.evaluate(input => input.isConnected && input === document.activeElement, active));
      assert.equal(await name.inputValue(), 'Unsubmitted second provider');
      assert.equal(await staleMessage.count(), staleCount, 'an earlier Editor displayed a completion in a newer occurrence');
      assert.deepEqual(writes.map(summary), [['PATCH', 'First provider submitted', 60_000]]);
      assert.equal(stored.get(providerId).name, status === 200 ? 'First provider submitted' : originalName);
      assert.equal(stored.get(otherId).name, otherName);
      await button(settingsDialog, 'Close').click();
      await guard.waitFor();
      await button(guard, 'Cancel').click();
      await guard.waitFor({ state: 'hidden' });
      assert.equal(await name.inputValue(), 'Unsubmitted second provider', 'stale completion cleared the newer dirty guard');
      assert.equal(writes.length, 1);
      assert.deepEqual(test.unknown, []);
      assert.deepEqual(test.errors, []);
    } finally {
      await test.close();
    }
  }
  console.log('Provider Editor: actually leaving/reopening makes both old success/error inert to the replacement editor, draft, focus, notifications and dirty guard');
}

export async function exerciseProviderEditorLabels(browser, { url }) {
  const test = await makeFixture(browser, url, { isMobile: true, hasTouch: true,
    viewport: { width: 430, height: 650 } });
  const { page, settingsDialog } = test;
  try {
    await test.edit(originalName);
    for (const label of [nameLabel, endpointLabel]) {
      const textbox = settingsDialog.getByRole('textbox', { name: label, exact: true });
      const caption = settingsDialog.locator('label').filter({ hasText: new RegExp('^' + label + '$') });
      await caption.tap();
      await focused(page, textbox);
      assert.match(await textbox.ariaSnapshot(), new RegExp('textbox "' + label + '"'));
      assert((await hitSamples(textbox)).center, label + ' field is clipped after using its caption');
    }
    await test.advanced();
    const timeout = settingsDialog.getByRole('spinbutton', { name: timeoutLabel, exact: true });
    await settingsDialog.locator('label').filter({ hasText: /^Timeout \(ms\)$/ }).tap();
    await focused(page, timeout);
    await paint(page);
    assert((await hitSamples(timeout)).center);
    assert.deepEqual(test.writes, []);
    assert.deepEqual(test.unknown, []);
    assert.deepEqual(test.errors, []);
    console.log('Provider Editor: visible Display name, endpoint and Timeout captions focus precisely named native Chromium inputs via real coarse-mode touch');
  } finally {
    await test.close();
  }
}

export async function exerciseProviderPasswordTargets(browser, { url }, { legacy = false } = {}) {
  const test = await makeFixture(browser, url, { withKeys: true });
  const { page, settingsDialog, writes, unknown } = test;
  try {
    await test.edit(originalName);
    const fields = [1, 2].map(index => settingsDialog.getByLabel('API key ' + index + ' value', { exact: true }));
    for (const input of fields) {
      await input.waitFor();
      assert.equal(await input.getAttribute('type'), 'password');
    }
    if (legacy) {
      const buttons = button(settingsDialog, 'Show password');
      assert.equal(await buttons.count(), 2);
      for (const item of await buttons.all()) assert((await item.ariaSnapshot()).includes('button "Show password"'));
      await buttons.nth(1).click();
    } else {
      const one = button(settingsDialog, 'Show password: API key 1 value');
      const two = button(settingsDialog, 'Show password: API key 2 value');
      for (const [index, trigger] of [one, two].entries()) {
        assert.equal(await trigger.count(), 1);
        assert((await trigger.ariaSnapshot()).includes('button "Show password: API key ' + (index + 1) + ' value"'));
        assert.equal(await trigger.getAttribute('data-tooltip-content'), 'Show password');
      }
      await two.hover();
      await page.locator('[role=tooltip]').filter({ hasText: /^Show password$/ }).waitFor();
      await two.click();
    }
    assert.equal(await fields[0].getAttribute('type'), 'password');
    assert.equal(await fields[1].getAttribute('type'), 'text');
    const hide = button(settingsDialog, legacy ? 'Hide password' : 'Hide password: API key 2 value');
    await focused(page, hide);
    await page.keyboard.press('Space');
    assert.equal(await fields[1].getAttribute('type'), 'password');
    assert.deepEqual(writes, []);
    assert.deepEqual(unknown, []);
    assert.deepEqual(test.errors, []);
    console.log(legacy ? 'Old exact Chromium: both password reveal controls share one AX name, and clicking the second toggles only the second isolated field.'
      : 'Provider keys: ordinal field names distinguish password reveal/hide in Chromium AX while retaining short tooltip, only the chosen masked empty fixture value toggles, no writes/probes.');
  } finally {
    await test.close();
  }
}
