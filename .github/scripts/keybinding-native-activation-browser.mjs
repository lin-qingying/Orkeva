import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());
const settingsEndpoint = '/api/settings';

async function setup(browser, url) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.context().route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort('blockedbyclient'));
  await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  // ABI proof comes from the actual browser event, before any production
  // capture listener may stop it or a Button handles it on the way down.
  await page.addInitScript(() => {
    window.addEventListener('keydown', event => {
      if (!event.repeat) return;
      window.__orkevaUiRepeat = {
        key: event.key, trusted: event.isTrusted, expectedTarget: event.target === window.__orkevaExpectedRepeat,
      };
    }, true);
  });
  return { page, errors };
}

async function repeat(page, key) {
  await page.evaluate(() => {
    window.__orkevaExpectedRepeat = document.activeElement;
    window.__orkevaUiRepeat = null;
  });
  await page.keyboard.down(key); // Same key, deliberately no intervening keyup.
  assert.deepEqual(await page.evaluate(() => window.__orkevaUiRepeat), {
    key: key === 'Space' ? ' ' : key, trusted: true, expectedTarget: true,
  });
  await paint(page);
}

async function editorActions(page, settings, writes) {
  const search = settings.getByRole('textbox', { name: /^Search by command, shortcut/ });
  const row = settings.locator('[data-keymap-command="filePicker.focusLocation"]');
  const binding = row.locator('[data-keymap-binding="filePicker.focusLocation"]');
  const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  const first = button(editor, 'First stroke');
  const special = button(editor, 'Special keys for first stroke');
  const specialGroup = editor.getByRole('group', { name: 'Special keys for first stroke', exact: true });
  const enter = button(specialGroup, 'Enter');
  const advanced = button(editor, 'Advanced');
  const expression = editor.getByRole('textbox', { name: 'Shortcut expression', exact: true });
  await search.fill('filePicker.focusLocation');
  await binding.click();
  await editor.waitFor();
  assert.equal((await first.locator('kbd').allTextContents()).join(''), 'F2');
  assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');

  // Actual Tab traverses the idle recorder before the Special key opener.
  // The dialog can first visit its header Close from its neutral opening focus.
  for (let i = 0; i < 4 && !await first.evaluate(element => document.activeElement === element); i++) {
    await page.keyboard.press('Tab');
  }
  await focused(page, first);
  await page.keyboard.press('Tab');
  await focused(page, special);
  await page.keyboard.down('Enter');
  try {
    await specialGroup.waitFor();
    await focused(page, enter);
    await repeat(page, 'Enter');
    assert(await specialGroup.isVisible(), 'held opener Enter selected a special key without a fresh press');
    await focused(page, enter);
    assert.equal((await first.locator('kbd').allTextContents()).join(''), 'F2');
    assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
  } finally { await page.keyboard.up('Enter'); }

  // A separate real press chooses the literal. That same held press must
  // not activate the first-stroke button when focus returns to it.
  await page.keyboard.down('Enter');
  try {
    await specialGroup.waitFor({ state: 'hidden' });
    await focused(page, first);
    assert.equal((await first.locator('kbd').allTextContents()).join(''), 'Enter');
    await repeat(page, 'Enter');
    assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle',
      'held choice Enter activated the newly focused recorder');
    assert.equal((await first.locator('kbd').allTextContents()).join(''), 'Enter');
  } finally { await page.keyboard.up('Enter'); }

  await page.keyboard.press('Enter');
  await focused(page, first);
  assert.equal(await first.getAttribute('data-shortcut-capture'), 'active');
  await page.keyboard.down('j');
  try {
    await repeat(page, 'j');
    await repeat(page, 'j');
  } finally { await page.keyboard.up('j'); }
  assert.equal((await first.locator('kbd').allTextContents()).join(''), 'J');
  assert.equal(await first.getByText(/×d/).count(), 0, 'OS repeat turned a single physical press into a multi-tap');

  // Two deliberately completed Shift presses remain the supported gesture.
  await page.keyboard.press('Shift');
  await page.keyboard.press('Shift');
  assert.equal((await first.locator('kbd').allTextContents()).join(''), 'Shift');
  await first.getByText('×2', { exact: true }).waitFor();
  await page.keyboard.press('Tab');
  await focused(page, special);
  assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle', 'Tab did not pause explicit recording');
  assert.deepEqual(writes, [], 'draft recording wrote a shortcut without deliberate confirmation');

  await advanced.focus();
  await page.keyboard.down('Enter');
  try {
    await expression.waitFor();
    await repeat(page, 'Enter');
    await repeat(page, 'Enter');
    assert.equal(await advanced.getAttribute('aria-expanded'), 'true',
      'OS repeat toggled Advanced after the initial activation');
  } finally { await page.keyboard.up('Enter'); }
  await page.keyboard.press('Enter');
  await expression.waitFor({ state: 'hidden' });
  assert.equal(await advanced.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Space');
  await expression.waitFor();
  assert.equal(await expression.inputValue(), 'Tap:2:Shift');

  // Advanced Repeat syntax is specifically authored; it must not be
  // confused with either native widget repeat or a multi-tap burst.
  await expression.fill('Repeat:ArrowDown');
  assert.equal(await expression.inputValue(), 'Repeat:ArrowDown');
  assert(await first.locator('[title$=", on repeat"]').isVisible());
  const done = button(editor, 'OK');
  assert(await done.isEnabled());
  const [rejected] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === settingsEndpoint &&
      response.request().method() === 'PATCH'),
    done.click(),
  ]);
  assert.equal(rejected.status(), 422);
  assert.equal(writes.length, 1);
  const proposed = writes[0].keymap.user.find(item => item.binding?.id === 'filePicker.focusLocation');
  assert.equal(proposed?.binding.combo, 'Repeat:ArrowDown');
  await editor.getByRole('alert').waitFor();
  assert.equal(await expression.inputValue(), 'Repeat:ArrowDown');
  await button(editor, 'Cancel').click();
  await editor.waitFor({ state: 'hidden' });
  assert.equal((await binding.locator('kbd').allTextContents()).join(''), 'F2',
    'cancelling the unsaved draft changed the original F2');
  await search.fill('');
  assert.equal(writes.length, 1);
}

async function treeAndRowActions(page, settings) {
  const workbench = settings.locator('[data-keymap-category="workbench"]');
  const entries = workbench.locator('[data-keymap-command]');
  await workbench.waitFor();
  if ((await workbench.getAttribute('aria-expanded')) !== 'true') {
    await workbench.focus();
    await page.keyboard.press('ArrowRight');
  }
  assert(await entries.count() >= 2);
  await workbench.focus();
  await page.keyboard.down('Enter');
  try {
    assert.equal(await workbench.getAttribute('aria-expanded'), 'false');
    await repeat(page, 'Enter');
    assert.equal(await workbench.getAttribute('aria-expanded'), 'false', 'held Enter re-expanded the category');
  } finally { await page.keyboard.up('Enter'); }
  await page.keyboard.press('Enter');
  assert.equal(await workbench.getAttribute('aria-expanded'), 'true');
  await page.keyboard.down('ArrowDown');
  try {
    await focused(page, entries.nth(0));
    await repeat(page, 'ArrowDown');
    await focused(page, entries.nth(1));
  } finally { await page.keyboard.up('ArrowDown'); }

  const row = settings.locator('[data-keymap-command="toggleSidebar"]');
  const actions = button(settings, 'Actions: Toggle sidebar');
  const menu = page.getByRole('menu', { name: 'Actions', exact: true });
  const first = menu.getByRole('menuitem').first();
  await row.hover();
  await actions.click();
  await menu.waitFor();
  await focused(page, first);
  assert.equal(await actions.getAttribute('aria-expanded'), 'true');
  await actions.click();
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await actions.getAttribute('aria-expanded'), 'false', 'same Actions opener did not toggle like More');
  await focused(page, actions);

  // A genuine keyboard press from that same focused opener enters its menu;
  // native Escape restores it, and subsequent Space still activates it.
  await page.keyboard.press('Enter');
  await menu.waitFor();
  await focused(page, first);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await focused(page, actions);
  await page.keyboard.press('Space');
  await menu.waitFor();
  await focused(page, first);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await focused(page, actions);
}

export async function exerciseKeybindingNativeActivation(browser, { url }) {
  const { page, errors } = await setup(browser, url);
  try {
    const address = url + settingsEndpoint;
    const initial = await page.request.get(address);
    assert(initial.ok(), await initial.text());
    const { settings: original } = await initial.json();
    const writes = [];
    await page.route(address, route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { error: 'Synthetic shortcut test never changes the keymap' } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settings, 'Keybindings').click();
    await editorActions(page, settings, writes);
    await treeAndRowActions(page, settings);
    assert.equal(writes.length, 1, 'native navigation or same-menu toggle wrote a preference');
    const retained = await page.request.get(address);
    assert(retained.ok(), await retained.text());
    assert.deepEqual((await retained.json()).settings.keymap, original.keymap);
    assert.deepEqual(errors, []);
    console.log('Keybinding native activation: trusted repeats do not open/select/record twice or toggle Advanced/category; Arrow still repeats, distinct Shift taps and advanced Repeat draft preserved; Actions toggles with proper focus');
  } finally { await page.close(); }
}

export async function exerciseSharedSwitchActivation(browser, { url }) {
  const { page, errors } = await setup(browser, url);
  const address = url + settingsEndpoint;
  try {
    const initial = await page.request.get(address);
    assert(initial.ok(), await initial.text());
    const { settings: original } = await initial.json();
    let settings = { ...original, appearance: { ...original.appearance, reduceMotion: false } };
    const writes = [];
    await page.route(address, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { settings } });
      if (request.method() !== 'PATCH') return route.abort();
      const data = request.postDataJSON();
      writes.push(data);
      settings = { ...settings, ...data, appearance: { ...settings.appearance, ...data.appearance } };
      return route.fulfill({ json: { settings } }); // Pure UI acknowledgement; local persisted settings unchanged.
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    const motion = dialog.getByRole('switch', { name: 'Reduce motion', exact: true });
    await motion.focus();
    assert.equal(await motion.getAttribute('aria-checked'), 'false');
    const acknowledged = () => page.waitForResponse(res => res.url() === address && res.request().method() === 'PATCH');
    const first = acknowledged();
    void first.catch(() => {});
    await page.keyboard.down('Enter');
    try {
      assert((await first).ok());
      assert.equal(await motion.getAttribute('aria-checked'), 'true');
      await repeat(page, 'Enter');
      await repeat(page, 'Enter');
      assert.deepEqual(writes, [{ appearance: { reduceMotion: true } }],
        'held native switch activation fired more than one settings action');
      assert.equal(await motion.getAttribute('aria-checked'), 'true');
    } finally { await page.keyboard.up('Enter'); }

    await page.keyboard.down('Space');
    try {
      await repeat(page, 'Space');
      assert.equal(writes.length, 1, 'Space fired before the native release');
      assert.equal(await motion.getAttribute('aria-checked'), 'true');
    } finally {
      const released = acknowledged();
      void released.catch(() => {});
      await page.keyboard.up('Space');
      assert((await released).ok());
    }
    assert.equal(await motion.getAttribute('aria-checked'), 'false');
    assert.deepEqual(writes, [{ appearance: { reduceMotion: true } }, { appearance: { reduceMotion: false } }]);
    await focused(page, motion);
    const retained = await page.request.get(address);
    assert(retained.ok(), await retained.text());
    assert.deepEqual((await retained.json()).settings, original);
    assert.deepEqual(errors, []);
    console.log('Shared switch: three trusted Enter downs send one preference PATCH, and a distinct held Space activates exactly once on native release; pressed state and focus verified, no preference persisted');
  } finally { await page.close(); }
}
