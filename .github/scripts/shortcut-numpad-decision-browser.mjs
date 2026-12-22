import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const endpoint = '/api/settings';
const rule = (id, commandId, combo, priority) => ({ op: 'bind', binding: {
  id, commandId, scope: 'global', combo, priority,
} });
const rules = [
  rule('toggleSidebar', 'toggleSidebar', 'Ctrl+NumpadEnter', 500),
  rule('openSettings', 'openSettings', 'Ctrl+Code:NumpadEnter', 20),
  rule('audit.settings-reachable', 'openSettings', 'Alt+J', 5),
];
const shown = (scope, command) => scope.locator(
  '[data-shortcut-command="' + command + '"][data-shortcut-visible=true]');

export async function exerciseNumpadShortcutDecision(browser, { url }) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let original;
  try {
    await context.route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await context.routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    const previous = await context.request.get(url + endpoint);
    assert(previous.ok(), await previous.text());
    ({ settings: original } = await previous.json());
    // Only the browser-owned byte chooser is substituted by Playwright's
    // local file fixture. Settings import is the real production path.
    const system = await context.request.patch(url + endpoint, { data: { locale: 'en-US', filePickerProvider: 'system' } });
    assert(system.ok(), await system.text());
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const settingsButton = button(page, 'Settings');
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const collapse = button(page, 'Collapse sidebar');
    const expand = button(page, 'Expand sidebar');
    await settingsButton.click();
    await button(settings, 'Keybindings').click();
    await button(settings, 'More shortcut actions').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: 'Import', exact: true }).click(),
    ]);
    const [saved] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === endpoint && res.request().method() === 'PATCH' &&
        res.request().postDataJSON()?.keymap?.user?.some(patch => patch.binding?.id === 'audit.settings-reachable')),
      chooser.setFiles({
        name: 'numpad-shortcut-audit.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({
          format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user: rules },
        })),
      }),
    ]);
    assert(saved.ok(), await saved.text());
    assert.deepEqual((await saved.json()).settings.keymap.user.map(p => p.binding?.id), rules.map(p => p.binding.id));
    await settings.getByText('Keybinding configuration imported', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await collapse.focus();
    await paint(page);

    // The logical Numpad chord cannot be represented in ARIA as ordinary
    // Enter. Settings, however, has a truthful ordinary Alt+J fallback.
    assert.equal(await settingsButton.getAttribute('aria-keyshortcuts'), 'Alt+J');
    assert.doesNotMatch((await settingsButton.getAttribute('aria-description')) ?? '', /Numpad/i);
    const tooltip = page.locator('[role=tooltip]').filter({ hasText: /^Settings \(/ });
    await settingsButton.hover();
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /Alt\s*\+\s*J/);
    assert.doesNotMatch(await tooltip.innerText(), /Numpad|Enter/i);
    await page.mouse.move(1000, 290);
    await tooltip.waitFor({ state: 'hidden' });
    await collapse.focus();
    await page.keyboard.down('Control');
    try {
      const sidebarCap = shown(collapse, 'toggleSidebar');
      await sidebarCap.waitFor();
      assert.match(await sidebarCap.innerText(), /Numpad\s*Enter/i);
      assert.equal(await shown(settingsButton, 'openSettings').count(), 0,
        'holding Control advertised the Settings binding it cannot execute');
    } finally { await page.keyboard.up('Control'); }
    await paint(page);

    await page.evaluate(() => {
      window.__orkevaNumpadInput = null;
      window.addEventListener('keydown', function capture(event) {
        if (event.code !== 'NumpadEnter') return;
        window.removeEventListener('keydown', capture, true);
        window.__orkevaNumpadInput = {
          key: event.key, code: event.code, location: event.location, ctrl: event.ctrlKey, trusted: event.isTrusted,
        };
      }, true);
    });
    await page.keyboard.press('Control+NumpadEnter');
    await expand.waitFor();
    assert.deepEqual(await page.evaluate(() => window.__orkevaNumpadInput), {
      key: 'Enter', code: 'NumpadEnter', location: 3, ctrl: true, trusted: true,
    });
    assert.equal(await settings.count(), 0, 'one physical keypad gesture also opened Settings');
    await page.keyboard.press('Control+NumpadEnter');
    await collapse.waitFor();

    await page.keyboard.down('Alt');
    try {
      const settingsCap = shown(settingsButton, 'openSettings');
      await settingsCap.waitFor();
      assert.match(await settingsCap.innerText(), /Alt\s*\+\s*J/);
      assert.doesNotMatch(await settingsCap.innerText(), /Numpad|Enter/i);
    } finally { await page.keyboard.up('Alt'); }
    await page.keyboard.press('Alt+j');
    await settings.waitFor();
    assert.equal(await expand.count(), 0, 'Settings fallback unexpectedly invoked Sidebar');
    assert.deepEqual(errors, []);
    console.log('Numpad keymap precedence: real v2 Import and trusted Ctrl+NumpadEnter only invoke Sidebar, while Settings advertises and executes only Alt+J');
  } finally {
    await page.close();
    try {
      if (original) {
        const restored = await context.request.patch(url + endpoint, { data: {
          locale: original.locale, filePickerProvider: original.filePickerProvider,
          keymap: original.keymap, keybindings: original.keybindings,
          keybindingTapIntervalMs: original.keybindingTapIntervalMs,
        } });
        assert(restored.ok(), await restored.text());
      }
    } finally { await context.close(); }
  }
}
