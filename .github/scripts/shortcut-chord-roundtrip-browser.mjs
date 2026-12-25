import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Actual editor recordings and trusted Chromium keyboard events on harmless sidebar actions. */
export async function exerciseShortcutChordRoundtrip(browser, { url }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'en-US', reducedMotion: 'reduce' });
  const errors = [], writes = [];
  try {
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
      window.__chordKeys = [];
      for (const type of ['keydown', 'keyup']) window.addEventListener(type, event => {
        if (/^(Control|Shift)(Left|Right)$/.test(event.code) || event.code === 'KeyJ') {
          window.__chordKeys.push({ type, code: event.code, trusted: event.isTrusted });
        }
      }, true);
    });
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => socket.close());
    const address = url + '/api/settings';
    const initial = await page.request.get(address);
    assert(initial.ok(), await initial.text());
    let { settings: current } = await initial.json();
    current = { ...current, locale: 'en-US', keybindings: {}, keymap: { version: 1, user: [], profiles: [], workspaces: [] } };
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

    async function record(keys, expected, physical = false) {
      await button(page, 'Settings').click();
      await button(settings, 'Keybindings').click();
      await settings.getByRole('textbox', { name: /^Search by command, shortcut/ }).fill('toggleSidebar');
      await settings.locator('[data-keymap-binding="toggleSidebar"]').click();
      const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
      const first = button(editor, 'First stroke');
      assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
      await button(editor, 'Advanced').click();
      if (physical) await editor.getByRole('checkbox', { name: 'Physical key codes', exact: true }).check();
      await first.click();
      assert.equal(await first.getAttribute('data-shortcut-capture'), 'active');
      for (const key of keys) await page.keyboard.down(key);
      // Observe actual grammar after full release, with no individual modifier
      // residue. The field remains active until deliberately left.
      for (const key of [...keys].reverse()) await page.keyboard.up(key);
      const expression = editor.getByRole('textbox', { name: 'Shortcut expression', exact: true });
      assert.equal(await expression.inputValue(), expected);
      await button(editor, 'OK').click();
      await editor.waitFor({ state: 'hidden' });
      const latest = writes.at(-1).keymap.user.find(patch => patch.binding?.id === 'toggleSidebar').binding;
      assert.equal(latest.combo, expected);
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      await collapse.waitFor();
      await collapse.focus();
    }

    async function invoke(keys, shouldToggle) {
      // The first key must not dispatch the whole chord.
      await page.keyboard.down(keys[0]);
      await paint(page);
      assert(await collapse.isVisible(), 'partial chord fired');
      for (const key of keys.slice(1)) await page.keyboard.down(key);
      if (shouldToggle) await expand.waitFor();
      else { await paint(page); assert(await collapse.isVisible(), 'wrong physical side invoked command'); }
      for (const key of [...keys].reverse()) await page.keyboard.up(key);
      await paint(page);
      if (shouldToggle) {
        assert(await expand.isVisible(), 'release dispatched a second sidebar action');
        await expand.click();
        await collapse.waitFor();
        await collapse.focus();
      } else assert(await collapse.isVisible());
    }

    await record(['ControlLeft', 'ShiftRight'], 'Mod+Shift');
    await invoke(['ControlLeft', 'ShiftRight'], true);
    await invoke(['ShiftRight', 'ControlLeft'], true);

    await record(['j', 'ControlLeft'], 'Mod+J');
    await invoke(['j', 'ControlLeft'], true);
    await invoke(['ControlLeft', 'j'], true);

    await record(['ControlRight', 'j'], 'Code:ControlRight+Code:KeyJ', true);
    await invoke(['ControlLeft', 'j'], false);
    await invoke(['ControlRight', 'j'], true);
    await invoke(['j', 'ControlRight'], true);

    const observed = await page.evaluate(() => window.__chordKeys);
    assert(observed.length > 30 && observed.every(event => event.trusted));
    assert(observed.some(event => event.code === 'ControlLeft'));
    assert(observed.some(event => event.code === 'ControlRight'));
    assert.equal(writes.length, 3);
    assert.deepEqual(errors, []);
    console.log('Gesture capture and dispatch: pure modifier chord, modifier-last order, and physical left/right tested in actual editor and harmless workbench action; three intercepted preference writes');
  } finally { await page.close(); }
}
