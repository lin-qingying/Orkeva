import assert from 'node:assert/strict';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, locator) => page.waitForFunction(
  element => element === document.activeElement, await locator.elementHandle());

async function compose(page, field, prefix, verify) {
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const key of ['Enter', 'Escape']) {
      await field.fill(prefix);
      await field.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await field.inputValue(), prefix + '中', 'true Chromium composition never entered the field');
      await page.keyboard.press(key);
      await paint(page);
      await verify(key);
      assert((await field.inputValue()).startsWith(key === 'Enter' ? prefix + '中' : prefix),
        'composing ' + key + ' discarded the active draft');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
  } finally { await cdp.detach(); }
}

async function mcpRegistration(page, url, settings, rejectedWrites) {
  const endpoint = url + '/api/settings';
  const initial = await page.request.get(endpoint);
  assert(initial.ok(), await initial.text());
  const { settings: persisted } = await initial.json();
  assert.deepEqual(persisted.mcpServers, [], 'QA will not use an existing MCP configuration');
  let staged;
  const attempts = [];
  const blocked = [];
  const tools = candidate => String(candidate).startsWith(url + '/api/tools');
  const settingsEndpoint = candidate => String(candidate) === endpoint || String(candidate).startsWith(endpoint + '/');
  const handleTools = route => {
    if (route.request().method() === 'GET' && route.request().url() === url + '/api/tools') {
      return route.fulfill({ json: { tools: [], mcpServers: [] } });
    }
    blocked.push(route.request().url());
    return route.fulfill({ status: 409, json: { error: 'Synthetic MCP QA: never start, reload or probe tools' } });
  };
  const handleSettings = async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.continue();
    const attempt = req.postDataJSON();
    attempts.push(attempt);
    if (req.method() !== 'PATCH' || req.url() !== endpoint || !staged || !Array.isArray(attempt?.mcpServers)) {
      return route.fulfill({ status: 422, json: { error: 'Synthetic MCP fixture never writes real settings' } });
    }
    const submission = staged;
    staged = undefined;
    submission.arrived.resolve(attempt);
    const status = await submission.release.promise;
    return route.fulfill(status === 200
      ? { status, json: { settings: { ...persisted, mcpServers: attempt.mcpServers } } }
      : { status, json: { error: 'Synthetic MCP settings rejected without registration' } });
  };
  await page.route(tools, handleTools);
  await page.route(settingsEndpoint, handleSettings);
  try {
    await button(settings, 'Tools & MCP').click();
    const name = settings.getByRole('textbox', { name: 'Server name', exact: true });
    const command = settings.getByRole('textbox', { name: 'Command', exact: true });
    const add = button(settings, 'Add');
    const prefix = 'orkeva-qa-nonexistent-stdio-command-';
    const initialName = 'QA synthetic MCP service (never started)';
    await name.fill(initialName);
    await compose(page, command, prefix, async key => {
      assert.equal(attempts.length, 0, 'composing ' + key + ' attempted to register an enabled MCP service');
      assert(await settings.isVisible());
      assert.equal(await name.inputValue(), initialName);
      await focused(page, command);
    });
    await command.fill(prefix + 'modified-enter');
    for (const key of ['Shift+Enter', 'Control+Enter', 'Meta+Enter', 'Alt+Enter']) {
      await command.press(key);
    }
    await paint(page);
    assert.deepEqual(attempts, [], 'modified Enter implicitly submitted a native MCP form');
    assert.equal(await command.inputValue(), prefix + 'modified-enter');

    const checkValues = async (expectedName, expectedCommand) => {
      assert.equal(await name.inputValue(), expectedName);
      assert.equal(await command.inputValue(), expectedCommand);
    };
    const submit = async ({ via, original, outcome, edit }) => {
      const before = attempts.length;
      await name.fill(original[0]);
      await command.fill(original[1]);
      const phase = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      staged = phase;
      const response = page.waitForResponse(res => res.url() === endpoint && res.request().method() === 'PATCH');
      // If an assertion stops the phase before a request, the deadline below
      // identifies it without risking an unhandled waitForResponse rejection.
      void response.catch(() => {});
      try {
        await (via === 'click' ? add.click() : command.press('Enter'));
        const attempt = await Promise.race([phase.arrived.promise, response.then(() => { throw new Error('MCP write escaped the staged response'); })]);
        assert.deepEqual(Object.keys(attempt), ['mcpServers']);
        const server = attempt.mcpServers.at(-1);
        assert.match(server.id, /^mcp_/);
        assert.deepEqual(server, {
          id: server.id, name: original[0], command: original[1], args: [], env: {}, enabled: true,
        });
        await checkValues(...original); // Unacknowledged writes preserve the usable draft.
        if (edit) {
          await name.fill(edit[0]);
          await command.fill(edit[1]);
          await command.press('Enter'); // The same actual form cannot enqueue a duplicate while pending.
        }
        await paint(page);
        assert.equal(attempts.length, before + 1);
        phase.release.resolve(outcome);
        assert.equal((await response).status(), outcome);
        await paint(page);
        assert.equal(attempts.length, before + 1);
        if (outcome !== 200) {
          await settings.getByRole('alert').filter({ hasText: /^Could not add the MCP server\. Your draft was kept\. Try again\.$/ }).waitFor();
          await checkValues(...(edit ?? original));
          rejectedWrites.push(server.name);
        } else if (edit) {
          await checkValues(...edit);
          await settings.getByText(server.name, { exact: true }).waitFor();
        } else {
          await checkValues('', '');
          await settings.getByText(server.name, { exact: true }).waitFor();
        }
      } finally {
        staged = undefined;
        phase.release.resolve(422);
      }
    };

    await submit({ via: 'enter', outcome: 422, original: [initialName, prefix + 'rejected'] });
    await submit({
      via: 'click', outcome: 422, original: ['QA rejected pending registration', prefix + 'pending-rejected'],
      edit: ['QA newer retained after rejection', prefix + 'newer-rejected'],
    });
    await submit({
      via: 'enter', outcome: 200, original: ['QA accepted pending registration', prefix + 'pending-accepted'],
      edit: ['QA newer retained after acknowledgement', prefix + 'newer-accepted'],
    });
    await submit({ via: 'click', outcome: 200, original: ['QA accepted and cleared', prefix + 'accepted'] });
    assert.equal(attempts.length, 4);
    assert.deepEqual(blocked, [], 'accepting a synthetic setting must not try to start/probe/reload MCP');
    const actual = await page.request.get(endpoint);
    assert(actual.ok(), await actual.text());
    assert.deepEqual((await actual.json()).settings.mcpServers, [], 'synthetic settings reached the real server');
  } finally {
    await page.unroute(settingsEndpoint, handleSettings);
    await page.unroute(tools, handleTools);
  }
}

async function manualProviderDraft(page, url, settings) {
  const writes = [];
  const lookups = [];
  const delayedId = 'qa-unsaved-model-delayed';
  const preservationId = 'qa-unsaved-model-first-pending-draft';
  const newerId = 'qa-unsaved-model-newer-during-lookup';
  const gates = new Map([delayedId, preservationId].map(id => [id, Promise.withResolvers()]));

  const providerApi = candidate => String(candidate) === url + '/api/providers' || String(candidate).startsWith(url + '/api/providers/');
  const lookupApi = candidate => String(candidate).startsWith(url + '/api/catalog/lookup?');
  const handleProvider = route => {
    if (route.request().method() === 'GET') return route.continue();
    writes.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 409, json: { error: 'Synthetic provider draft never persisted or probed' } });
  };
  const handleLookup = async route => {
    const id = new URL(route.request().url()).searchParams.get('modelId');
    lookups.push(id);
    await gates.get(id)?.promise;
    // A lookup failure must not turn a syntactically valid manual ID into
    // an unusable one. Nothing in this test contacts a provider.
    return route.fulfill(id === newerId
      ? { status: 503, json: { error: 'Synthetic local catalog unavailable' } }
      : { json: { fact: null } });
  };
  await page.route(providerApi, handleProvider);
  await page.route(lookupApi, handleLookup);
  try {
    await button(settings, 'Providers & Models').click();
    await button(settings, 'Add provider').click();
    const template = page.getByRole('dialog', { name: 'Add model provider', exact: true });
    await template.getByRole('button', { name: /Custom Relay \/ Endpoint/i }).click();
    const field = settings.getByPlaceholder('Add model ID manually (for upstreams without /models)');
    const prefix = 'qa-unsaved-model-';
    await compose(page, field, prefix, async key => {
      assert.deepEqual(lookups, [], 'composing ' + key + ' launched a model lookup');
      assert.deepEqual(writes, []);
      assert.equal(await button(settings, prefix + '中').count(), 0, 'composing ' + key + ' created a model chip');
      await focused(page, field);
    });
    const add = button(settings, 'Add');
    for (const [suffix, trigger] of [
      ['enter', () => field.press('Enter')],
      ['click', () => add.click()],
    ]) {
      const id = prefix + suffix;
      await field.fill(id);
      await trigger();
      const editor = page.getByRole('dialog', { name: /Model configuration/i });
      await editor.waitFor();
      assert.equal(await field.inputValue(), '');
      if (suffix === 'enter') {
        const enable = editor.getByRole('switch', { name: 'Reasoning / Thinking', exact: true });
        await enable.click();
        assert.equal(await enable.getAttribute('aria-checked'), 'true');
        const effort = editor.getByPlaceholder('Custom effort level (e.g. ultra)');
        const effortPrefix = 'qa-unsaved-effort-';
        await compose(page, effort, effortPrefix, async key => {
          assert(await editor.isVisible(), 'composing ' + key + ' dismissed Model Configuration');
          assert.equal(await button(editor, effortPrefix + '中').count(), 0,
            'composing ' + key + ' added a provisional custom effort');
          await focused(page, effort);
          assert.deepEqual(writes, []);
        });
        for (const [name, submit] of [
          [effortPrefix + 'enter', () => effort.press('Enter')],
          [effortPrefix + 'click', () => button(editor, 'Add').click()],
        ]) {
          await effort.fill(name);
          await submit();
          assert.equal(await effort.inputValue(), '');
          assert.equal(await button(editor, name).count(), 1, 'explicit custom effort added more than once');
        }
      }
      await page.keyboard.press('Escape');
      await editor.waitFor({ state: 'hidden' });
      await button(settings, id).waitFor();
    }
    // Open one request, hold the physical Enter long enough to generate a
    // repeat, issue a second physical press, and hit the still-disabled Add
    // with a real pointer. A newer draft remains editable while it is busy.
    const editor = page.getByRole('dialog', { name: 'Model Configuration', exact: true });
    await field.fill(delayedId);
    const request = page.waitForRequest(req => lookupApi(req.url()) && new URL(req.url()).searchParams.get('modelId') === delayedId);
    void request.catch(() => {});
    await page.keyboard.down('Enter');
    try {
      await request;
      assert(await add.isDisabled());
      assert.equal(await add.getAttribute('aria-busy'), 'true');
      assert.equal(await field.inputValue(), delayedId);
      await page.keyboard.down('Enter');
    } finally { await page.keyboard.up('Enter'); }
    await field.press('Enter');
    const box = await add.boundingBox();
    assert(box, 'pending Add control disappeared');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await paint(page);
    assert.equal(lookups.filter(id => id === delayedId).length, 1, 'duplicate request while Model ID lookup was pending');
    assert.equal(await editor.count(), 0);
    gates.get(delayedId).resolve();
    await editor.waitFor();
    assert.equal(await field.inputValue(), '');
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await button(settings, delayedId).count(), 1);

    await field.fill(preservationId);
    await Promise.all([
      page.waitForRequest(req => lookupApi(req.url()) && new URL(req.url()).searchParams.get('modelId') === preservationId),
      field.press('Enter'),
    ]);
    assert(await add.isDisabled());
    await field.fill(newerId);
    gates.get(preservationId).resolve();
    await button(settings, preservationId).waitFor();
    assert.equal(await editor.count(), 0, 'previous model confirmation interrupted work on newer draft');
    assert.equal(await field.inputValue(), newerId, 'lookup confirmation erased a newer Model ID draft');
    await add.click();
    await editor.waitFor();
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await button(settings, newerId).count(), 1, 'local catalog error prevented valid manual entry');
    assert.deepEqual(lookups, [prefix + 'enter', prefix + 'click', delayedId, preservationId, newerId]);
    assert.deepEqual(writes, [], 'manually adding draft models persisted or tested a provider');
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await page.unroute(providerApi, handleProvider);
    await page.unroute(lookupApi, handleLookup);
  }
}

export async function exerciseSettingsTransactions(browser, { url }) {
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
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(page, 'Settings').click();
    const rejected = [];
    await mcpRegistration(page, url, settings, rejected);
    await manualProviderDraft(page, url, settings);
    assert.equal(rejected.length, 2);
    assert.deepEqual(errors, []);
    console.log('Settings submit smoke: true MCP/Model ID Enter and Escape IME, guarded deferred MCP 422/200 drafts, four intercepted explicit settings writes and zero real MCP/provider writes or probes');
  } finally { await page.close(); }
}
