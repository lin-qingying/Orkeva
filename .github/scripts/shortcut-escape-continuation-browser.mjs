import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseShortcutEscapeContinuation(browser, { url }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'en-US', reducedMotion: 'reduce' });
  const errors = [], writes = [];
  try {
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
      window.__escapeTrace = [];
      window.addEventListener('keydown', event => {
        if (event.key === 'Escape') window.__escapeTrace.push(event.isTrusted);
      }, true);
    });
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => socket.close());
    const address = url + '/api/settings';
    const initial = await page.request.get(address);
    assert(initial.ok(), await initial.text());
    let { settings: current } = await initial.json();
    current = { ...current, locale: 'en-US', keybindings: {}, keymap: { version: 1, user: [
      { op: 'bind', binding: { id: 'openSettings', commandId: 'openSettings', scope: 'global',
        combo: 'Seq:Mod+F8>>Escape', allowWithModal: true } },
      { op: 'bind', binding: { id: 'review.short', commandId: 'toggleSidebar', scope: 'global', combo: 'Mod+F9' } },
      { op: 'bind', binding: { id: 'review.long', commandId: 'toggleSidebar', scope: 'global', combo: 'Seq:Mod+F9>>F10' } },
    ], profiles: [], workspaces: [] } };
    await page.route(address, route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { settings: current } });
      assert.equal(route.request().method(), 'PATCH');
      const attempt = route.request().postDataJSON();
      assert(attempt.keymap);
      writes.push(attempt);
      current = { ...current, ...attempt };
      return route.fulfill({ json: { settings: current } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const collapse = button(page, 'Collapse sidebar');
    const expand = button(page, 'Expand sidebar');
    const nextHint = page.getByText('Next shortcut keys:', { exact: true });
    await collapse.focus();
    await page.keyboard.press('Control+F8');
    await nextHint.waitFor();
    assert.match(await nextHint.locator('..').innerText(), /Esc/);
    await page.keyboard.press('Escape');
    await paint(page);
    assert(await settings.isVisible(), 'explicit Escape continuation was advertised but did not execute');

    // A native modal owns bare Escape; the same configured sequence must not
    // announce an unreachable continuation inside its Settings close frame.
    await button(settings, 'Close').focus();
    await page.keyboard.press('Control+F8');
    await paint(page);
    assert.equal(await nextHint.count(), 0);
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await collapse.waitFor();

    // Record a real modifier first stroke and the literal Escape from the
    // second-stroke special-key menu. Do not fake the UI's saved gesture.
    await button(page, 'Settings').click();
    await button(settings, 'Keybindings').click();
    await settings.getByRole('textbox', { name: /^Search by command, shortcut/ }).fill('toggleSidebar');
    await settings.locator('[data-keymap-binding="toggleSidebar"]').click();
    const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
    const first = button(editor, 'First stroke');
    await first.click();
    await page.keyboard.press('Control+j');
    await editor.getByRole('checkbox', { name: 'Second stroke' }).check();
    await button(editor, 'Special keys for second stroke').click();
    const special = editor.getByRole('group', { name: 'Special keys for second stroke', exact: true });
    await button(special, 'Esc').click();
    await button(editor, 'Advanced').click();
    assert.equal(await editor.getByRole('textbox', { name: 'Shortcut expression', exact: true }).inputValue(), 'Seq:Mod+J>>Escape');
    await button(editor, 'OK').click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(writes.at(-1).keymap.user.find(patch => patch.binding?.id === 'toggleSidebar').binding.combo, 'Seq:Mod+J>>Escape');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await collapse.focus();
    await page.keyboard.press('Control+j');
    await nextHint.waitFor();
    assert.match(await nextHint.locator('..').innerText(), /Esc/);
    await page.keyboard.press('Escape');
    await expand.waitFor();
    await paint(page);
    assert.equal(await nextHint.count(), 0);
    await page.keyboard.press('Control+j');
    await nextHint.waitFor();
    await page.keyboard.press('Escape');
    await collapse.waitFor();

    // No Escape continuation configured for the other prefix. Escape is
    // cancellation, not fallback action or delayed invocation.
    await collapse.focus();
    await page.keyboard.press('Control+F9');
    await nextHint.waitFor();
    assert.match(await nextHint.locator('..').innerText(), /F10/);
    await page.keyboard.press('Escape');
    await nextHint.waitFor({ state: 'hidden' });
    await paint(page);
    assert(await collapse.isVisible());
    assert.equal(await expand.count(), 0);
    assert.equal(writes.length, 1);
    assert((await page.evaluate(() => window.__escapeTrace)).every(Boolean));
    assert.deepEqual(errors, []);
    console.log('Escape continuation: settings and sidebar real sequences execute; literal second stroke saved in editor; native modal Escape and unrelated prefix cancellation preserved');
  } finally { await page.close(); }
}
