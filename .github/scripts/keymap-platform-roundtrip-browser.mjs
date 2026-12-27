import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
function rule(id, combo, platformCombos) {
  return { op: 'bind', binding: { id, commandId: id, scope: 'global', combo, platformCombos } };
}
function document(user) {
  return { format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user, profiles: [], workspaces: [] } };
}
async function importDocument(page, settings, user) {
  await button(settings, 'More shortcut actions').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings' && response.request().method() === 'PATCH');
  await (await chooser).setFiles({ name: 'synthetic-platform-keymap.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(document(user))) });
  assert((await receipt).ok());
  await settings.getByText('Keybinding configuration imported', { exact: true }).waitFor();
}
async function edit(page, settings, id, expectedGesture, priority, replaceGesture) {
  await settings.getByRole('textbox', { name: /^Search by command, shortcut/ }).fill(id);
  const row = settings.locator('[data-keymap-command="' + id + '"]');
  await row.waitFor();
  const cap = row.locator('[data-keymap-binding="' + id + '"]');
  if (expectedGesture) await cap.click();
  else { await row.focus(); await page.keyboard.press('Enter'); }
  const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  await editor.waitFor();
  assert.equal((await button(editor, 'First stroke').locator('kbd').allTextContents()).join(''), expectedGesture);
  await button(editor, 'Advanced').click();
  assert.equal(await editor.getByRole('textbox', { name: 'Shortcut expression' }).inputValue(), expectedGesture);
  if (replaceGesture !== undefined) await editor.getByRole('textbox', { name: 'Shortcut expression' }).fill(replaceGesture);
  await editor.getByRole('spinbutton', { name: 'Priority' }).fill(String(priority));
  await button(editor, 'OK').click();
  await editor.waitFor({ state: 'hidden' });
}
async function exportDocument(page, settings) {
  await button(settings, 'More shortcut actions').click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export', exact: true }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const bytes = [];
  for await (const chunk of stream) bytes.push(chunk);
  return JSON.parse(Buffer.concat(bytes).toString());
}

export async function exerciseKeymapPlatformRoundtrip(browser, { url }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'en-US', acceptDownloads: true, reducedMotion: 'reduce' });
  const errors = [];
  const writes = [];
  try {
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' }));
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => socket.close());
    const address = url + '/api/settings';
    const initial = await page.request.get(address);
    assert(initial.ok(), await initial.text());
    let { settings: current } = await initial.json();
    current = { ...current, locale: 'en-US', filePickerProvider: 'system' };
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
    assert.equal(await page.evaluate(() => navigator.platform), 'Win32');
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settings, 'Keybindings').click();

    const ordinary = rule('toggleSidebar', 'F15', { windows: 'F16', mac: 'F17' });
    await importDocument(page, settings, [ordinary]);
    await edit(page, settings, ordinary.binding.id, 'F16', 41);
    let exported = await exportDocument(page, settings);
    let saved = exported.keymap.user.find(p => p.binding?.id === ordinary.binding.id).binding;
    assert.equal(saved.combo, 'F15', 'editing metadata must not replace absent-platform fallback');
    assert.deepEqual(saved.platformCombos, ordinary.binding.platformCombos);
    assert.equal(saved.priority, 41);
    await edit(page, settings, ordinary.binding.id, 'F16', 42, 'F18');
    exported = await exportDocument(page, settings);
    saved = exported.keymap.user.find(p => p.binding?.id === ordinary.binding.id).binding;
    assert.equal(saved.combo, 'F15');
    assert.deepEqual(saved.platformCombos, { windows: 'F18', mac: 'F17' });

    const explicitBlank = rule('toggleAssistant', 'F19', { windows: '', mac: 'F20' });
    const platformOnly = rule('newTask', '', { windows: 'F21' });
    await importDocument(page, settings, [explicitBlank, platformOnly]);
    await edit(page, settings, 'toggleAssistant', '', 43);
    exported = await exportDocument(page, settings);
    const blankAfterMeta = exported.keymap.user.find(p => p.binding?.id === 'toggleAssistant').binding;
    assert.equal(blankAfterMeta.combo, 'F19');
    assert.deepEqual(blankAfterMeta.platformCombos, { windows: '', mac: 'F20' });
    assert.equal(blankAfterMeta.priority, 43);
    await edit(page, settings, 'toggleAssistant', '', 44, 'F22');
    await edit(page, settings, 'newTask', 'F21', 45, 'F23');
    exported = await exportDocument(page, settings);
    const byId = id => exported.keymap.user.find(p => p.binding?.id === id).binding;
    assert.equal(byId('toggleAssistant').combo, 'F19');
    assert.deepEqual(byId('toggleAssistant').platformCombos, { windows: 'F22', mac: 'F20' });
    assert.equal(byId('toggleAssistant').priority, 44);
    assert.equal(byId('newTask').combo, '');
    assert.deepEqual(byId('newTask').platformCombos, { windows: 'F23' });
    assert.equal(byId('newTask').priority, 45);
    assert.equal(writes.length, 7);
    assert.deepEqual(errors, []);
    console.log('Keymap imported, edited and exported: fallback/remote-platform values preserved, Windows explicit blank and platform-only definitions remain distinct; seven intercepted writes');
  } finally { await page.close(); }
}
