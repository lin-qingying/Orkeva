import assert from 'node:assert/strict';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const frames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const refreshId = 'filePicker.refresh';
const pickerRoute = '/api/workspace/picker';
const keyboard = { ctrl: /Ctrl.*A/i };

export async function exercisePickerEditableShortcut(page, { url, requests }) {
  const preference = await page.request.patch(url + '/api/settings', { data: { filePickerProvider: 'orkeva' } });
  assert(preference.ok(), await preference.text());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await button(page, 'Settings').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await button(settings, 'Keybindings').click();
  await settings.getByRole('textbox', { name: /^Search by command, shortcut/i }).fill(refreshId);
  const binding = settings.locator('[data-keymap-command="' + refreshId + '"] button[data-keymap-binding]').first();
  await binding.click();
  const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  await button(editor, 'First stroke').click();
  await editor.locator('[data-shortcut-capture=active]').waitFor();
  await page.keyboard.press('Control+a');
  await button(editor, 'Advanced').click();
  await editor.getByRole('checkbox', { name: 'Allow while typing', exact: true }).check();
  const [saved] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname === '/api/settings' && response.ok()),
    editor.getByRole('button', { name: /^(OK|Keep both)$/ }).click(),
  ]);
  const { settings: updated } = await saved.json();
  const assigned = updated.keymap.user.find(patch => patch.op === 'bind' && patch.binding.commandId === refreshId);
  assert.equal(assigned?.binding.allowWhileTyping, true, 'real editor did not store the typing permission');
  assert.match(assigned?.binding.combo ?? '', /^(?:Mod|Ctrl)\+A$/i);
  await editor.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });

  await button(page, 'Add local project').click();
  const picker = page.getByRole('dialog', { name: 'Select folder', exact: true });
  const list = picker.getByRole('listbox', { name: 'Folders', exact: true });
  const location = picker.getByRole('textbox', { name: 'Location', exact: true });
  const refresh = button(picker, 'Refresh location');
  const visibleRefresh = refresh.locator('[data-shortcut-command="' + refreshId + '"][data-shortcut-visible="true"]');
  await list.waitFor();
  await list.getByRole('option').first().waitFor();
  await page.waitForFunction(element => document.activeElement === element, await list.elementHandle());
  await page.waitForFunction(element => element.getAttribute('aria-keyshortcuts') === 'Control+A', await refresh.elementHandle());
  await refresh.hover();
  const tooltip = page.locator('[role="tooltip"]').filter({ hasText: /^Refresh location/ });
  await tooltip.waitFor();
  assert.match((await tooltip.textContent()) ?? '', keyboard.ctrl);
  await page.mouse.move(700, 230);
  await tooltip.waitFor({ state: 'hidden' });
  await page.keyboard.down('Control');
  try {
    await visibleRefresh.waitFor();
    assert.match((await visibleRefresh.textContent()) ?? '', keyboard.ctrl);
  } finally { await page.keyboard.up('Control'); }

  const [refreshed] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === pickerRoute && response.request().postDataJSON()?.refresh === true),
    page.keyboard.press('Control+a'),
  ]);
  assert(refreshed.ok(), await refreshed.text());
  await list.getByRole('option').first().waitFor();
  const browseCount = () => requests.filter(request => request.route === pickerRoute && request.body.action === 'browse').length;
  await location.click();
  await page.waitForFunction(element => document.activeElement === element, await location.elementHandle());
  await frames(page);
  assert.equal(await refresh.getAttribute('aria-keyshortcuts'), null, 'Location falsely announces its native Ctrl+A as Refresh');
  await refresh.hover();
  await tooltip.waitFor();
  assert.equal((await tooltip.textContent())?.trim(), 'Refresh location', 'Location falsely advertises Ctrl+A on the Refresh tooltip');
  await page.mouse.move(700, 230);
  await tooltip.waitFor({ state: 'hidden' });
  await page.keyboard.down('Control');
  try {
    await frames(page);
    assert.equal(await visibleRefresh.count(), 0, 'Location falsely revealed the Refresh chord');
  } finally { await page.keyboard.up('Control'); }
  const original = await location.inputValue();
  const before = browseCount();
  await location.press('End');
  await page.keyboard.press('Control+a');
  await frames(page);
  assert.equal(await location.inputValue(), original);
  assert.deepEqual(await location.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, original.length]);
  assert.equal(browseCount(), before, 'selecting the address text performed a browse');
  await button(picker, 'Cancel').click();
  await picker.waitFor({ state: 'hidden' });
  console.log('Picker reservation: real Ctrl+A + allow while typing saved; list advertises/runs Refresh, Location only selects its address with no badge/ARIA/tooltip or browse');
}
