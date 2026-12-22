import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

async function groupAX(cdp, group, label, description, { explicit = false } = {}) {
  const properties = await group.evaluate(element => {
    const doc = element.ownerDocument;
    const labelled = element.getAttribute('aria-labelledby');
    const described = element.getAttribute('aria-describedby');
    return {
      labelled, described, name: element.getAttribute('aria-label'),
      labelText: labelled && doc.getElementById(labelled)?.textContent,
      descriptionText: described && doc.getElementById(described)?.textContent,
      labelVisible: labelled && Boolean(doc.getElementById(labelled)?.getClientRects().length),
    };
  });
  if (explicit) {
    assert.equal(properties.name, label, 'the explicit File picker label contract was replaced');
  } else {
    assert(properties.labelled && properties.labelVisible, 'field group is not linked to a real visible field label');
    assert.equal(properties.labelText, label);
  }
  assert(properties.described, 'field group lost its descriptive text');
  assert.equal(properties.descriptionText, description);
  const selector = explicit ? '[role=group][aria-label=' + JSON.stringify(label) + ']'
    : '[role=group][aria-labelledby=' + JSON.stringify(properties.labelled) + ']';
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert(nodeId);
  const { node } = await cdp.send('DOM.describeNode', { nodeId });
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const exposed = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
  assert.deepEqual([exposed?.ignored, exposed?.role?.value, exposed?.name?.value, exposed?.description?.value],
    [false, 'group', label, description]);
  const byId = new Map(nodes.map(item => [item.nodeId, item]));
  const systems = nodes.filter(item => item.role?.value === 'button' && item.name?.value === 'System' &&
    byId.get(item.parentId)?.nodeId === exposed.nodeId);
  assert.equal(systems.length, 1, 'Chromium accessibility tree did not attach System to the specific named group');
  const pressed = systems[0].properties?.find(item => item.name === 'pressed')?.value.value;
  return pressed;
}

export async function exerciseSettingsSegmentedAccessibility(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const settingsPath = url + '/api/settings';
  const capsPath = url + '/api/workspace/native-picker';
  const writes = [], capabilities = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    const previous = await page.request.get(settingsPath);
    assert(previous.ok(), await previous.text());
    const { settings: untouched } = await previous.json();
    let state = { ...untouched, locale: 'en-US', appearance: { ...untouched.appearance, theme: 'light' }, filePickerProvider: 'orkeva' };
    await page.route(settingsPath, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { settings: state } });
      if (request.method() !== 'PATCH') return route.abort();
      const patch = request.postDataJSON();
      writes.push(patch);
      state = { ...state, ...patch, appearance: { ...state.appearance, ...patch.appearance } };
      return route.fulfill({ json: { settings: state } }); // Actual UI save, no real preference mutation.
    });
    await page.route(capsPath, route => {
      const body = route.request().postDataJSON();
      capabilities.push(body);
      return route.fulfill({ json: { status: 'capability', available: false, reason: 'platform' } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    const lang = dialog.getByRole('group', { name: 'Language', exact: true });
    const theme = dialog.getByRole('group', { name: 'Appearance', exact: true });
    const file = dialog.getByRole('group', { name: 'File picker', exact: true });
    await file.waitFor();
    assert.equal(await lang.count(), 1, 'the System language choice is not under a named accessible group');
    assert.equal(await theme.count(), 1, 'the System appearance choice is not under a named accessible group');
    assert.equal(await dialog.getByRole('button', { name: 'System', exact: true }).count(), 3);
    const descriptions = [
      'Switch interface language and date formatting',
      'Updates window chrome, canvas surface, nodes, and diffs',
      'System opens attachments and imports through the browser, and project paths through Windows when available.',
    ];
    const langSystem = button(lang, 'System'), themeSystem = button(theme, 'System'), fileSystem = button(file, 'System');
    const exe = await page.context().newCDPSession(page);
    await exe.send('Accessibility.enable');
    try {
      const groups = async selected => {
        // DOM.getDocument generates new frontend IDs. Complete each AX
        // lookup before opening another frontend document snapshot.
        const ax = [
          await groupAX(exe, lang, 'Language', descriptions[0]),
          await groupAX(exe, theme, 'Appearance', descriptions[1]),
          await groupAX(exe, file, 'File picker', descriptions[2], { explicit: true }),
        ];
        assert.deepEqual(ax, selected.map(String), 'pressed role/state exposed under the wrong named group');
      };
      await groups([false, false, false]);
      for (const initial of [button(lang, 'English'), button(theme, 'Light'), button(file, 'Orkeva')]) {
        assert.equal(await initial.getAttribute('aria-pressed'), 'true');
      }
      const patch = async (action, expected) => {
        const before = writes.length;
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url() === settingsPath && res.request().method() === 'PATCH'),
          action(),
        ]);
        assert(response.ok(), await response.text());
        assert.deepEqual(writes.slice(before), [expected]);
      };

      await langSystem.focus();
      await page.keyboard.press('Tab');
      await focused(page, button(lang, '中文'));
      await page.keyboard.press('Tab');
      await focused(page, button(lang, 'English'));
      await page.keyboard.press('Tab');
      await focused(page, themeSystem);
      await page.keyboard.press('Shift+Tab');
      await focused(page, button(lang, 'English'));
      assert.deepEqual(writes, [], 'native grouped Tab changed a preference');

      await langSystem.focus();
      await langSystem.evaluate(element => {
        const win = element.ownerDocument.defaultView;
        win.__orkevaSegmentRepeat = null;
        win.addEventListener('keydown', function capture(event) {
          if (!event.repeat || event.key !== 'Enter') return;
          win.removeEventListener('keydown', capture, true);
          win.__orkevaSegmentRepeat = { trusted: event.isTrusted, target: event.target === element };
        }, true);
      });
      try {
        await patch(() => page.keyboard.down('Enter'), { locale: 'system' });
        await focused(page, langSystem);
        await page.keyboard.down('Enter');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual(await page.evaluate(() => window.__orkevaSegmentRepeat), { trusted: true, target: true });
        assert.deepEqual(writes, [{ locale: 'system' }], 'holding Language System repeated its preference write');
      } finally { await page.keyboard.up('Enter'); }
      await focused(page, langSystem);
      assert.equal(await langSystem.getAttribute('aria-pressed'), 'true');
      await groups([true, false, false]);

      await themeSystem.focus();
      await patch(() => page.keyboard.press('Space'), { appearance: { theme: 'system' } });
      await focused(page, themeSystem);
      assert.equal(await themeSystem.getAttribute('aria-pressed'), 'true');
      await groups([true, true, false]);

      await button(file, 'Orkeva').focus();
      await page.keyboard.press('Tab');
      await focused(page, fileSystem);
      await Promise.all([
        page.waitForResponse(res => res.url() === capsPath && res.request().method() === 'POST'),
        patch(() => page.keyboard.press('Enter'), { filePickerProvider: 'system' }),
      ]);
      await groups([true, true, true]);
      assert.equal(await fileSystem.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(capabilities, [{ action: 'capability' }], 'a Settings preference unexpectedly launched a file chooser');

      const after = await page.request.get(settingsPath);
      assert(after.ok(), await after.text());
      assert.deepEqual((await after.json()).settings, untouched, 'synthetic settings were written to the real service');
      assert.deepEqual(errors, []);
    } finally { await exe.detach(); }
    console.log('Settings groups: Chromium AX distinctly names and describes all three System choices, with real Tab/Enter/Space and isolated pressed states; no actual preference or native picker action');
  } finally { await page.close(); }
}
