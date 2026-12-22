import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function exerciseWorkspacePickerShortcuts(page, { visits, requests }) {
  const add = page.getByRole('button', { name: 'Add local project', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Select folder', exact: true });
  const location = dialog.getByRole('textbox', { name: 'Location', exact: true });
  const filter = dialog.getByRole('textbox', { name: 'Filter by name', exact: true });
  const list = dialog.getByRole('listbox', { name: 'Folders', exact: true });
  const projectPath = page.getByLabel('Directory path', { exact: true });
  const row = name => list.getByRole('option', { name, exact: true });
  const key = value => page.keyboard.press(value);
  const browseCount = () => requests.filter(r => r.route === '/api/workspace/picker' && r.body.action === 'browse').length;
  const projectWrites = () => requests.filter(r => r.route === '/api/projects').length;
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const focus = async locator => {
    const target = await locator.elementHandle();
    await page.waitForFunction(element => element === document.activeElement, target);
  };
  const at = async index => {
    const { dir, visible } = visits[index];
    await row(path.basename(visible)).waitFor();
    assert.equal(await location.inputValue(), dir);
  };
  const open = async () => { await add.click(); await at(0); };
  const go = async index => {
    await key('F2');
    await focus(location);
    await location.fill(visits[index].dir);
    await key('Enter');
    await at(index);
    await focus(list);
  };
  const dismissForm = async () => {
    await key('Escape');
    await projectPath.waitFor({ state: 'hidden' });
    await focus(add);
  };

  await dismissForm(); // Registration dialog opened by the preceding race/selection test.
  await open();
  await focus(list);
  await key('Shift+Tab');
  assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'Shift+Tab escaped the picker');
  assert(!(await list.evaluate(node => node === document.activeElement)), 'Shift+Tab did not move focus');
  await key('Tab');
  await focus(list);
  await key('Enter');
  await at(1);
  await focus(list);
  await key('Backspace');
  await at(0);
  await focus(list);
  await key('/');
  await focus(filter);
  await key('F2');
  await focus(location);
  await key('Tab');
  assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'Tab escaped the picker');
  assert(!(await location.evaluate(node => node === document.activeElement)), 'Tab did not move focus');
  await key('Shift+Tab');
  await focus(location);

  await location.press('End');
  const original = await location.inputValue();
  const beforeText = browseCount();
  await key('x');
  assert.equal(await location.inputValue(), original + 'x', 'ordinary address typing was intercepted');
  await key('Backspace');
  assert.equal(await location.inputValue(), original, 'Backspace in address navigated instead of deleting text');
  assert.equal(browseCount(), beforeText);

  // Use Chromium's editing protocol, not an invented keybinding event.
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const composingKey of ['Enter', 'Escape']) {
      await location.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.match(await location.inputValue(), /中/u, 'Chromium did not start a real composing edit');
      const before = browseCount();
      await key(composingKey);
      await nextPaint();
      assert(await dialog.isVisible(), 'IME key closed the picker');
      assert.equal(await projectPath.count(), 0, 'IME key confirmed a project directory');
      assert.equal(browseCount(), before, 'IME key browsed a provisional address');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      await location.fill(original);
    }
  } finally { await cdp.detach(); }

  await go(1);
  await focus(list);
  await key('Alt+Shift+ArrowLeft');
  await at(0);
  await key('Alt+Shift+ArrowRight');
  await at(1);
  await key('Alt+ArrowUp');
  await at(0);
  await focus(list);
  await key('End');
  const last = await list.getAttribute('aria-activedescendant');
  await key('ArrowUp');
  assert.notEqual(await list.getAttribute('aria-activedescendant'), last);
  await key('ArrowDown');
  assert.equal(await list.getAttribute('aria-activedescendant'), last);
  await key('Home');
  await key('Enter');
  await at(1);
  await focus(list);
  await key('Backspace');
  await at(0);

  const added = 'created during keyboard refresh';
  await mkdir(path.join(visits[0].dir, added));
  await key('F8');
  await row(added).waitFor();
  assert(requests.some(r => r.route === '/api/workspace/picker' && r.body.refresh === true), 'F8 did not issue a guarded refresh');

  await go(1);
  await key('F2');
  await focus(location);
  await key('Control+Enter');
  await projectPath.waitFor();
  assert.equal(await projectPath.inputValue(), visits[1].dir);
  assert.equal(projectWrites(), 0, 'keyboard confirm created a project before form submission');
  await dismissForm();
  await open();
  await focus(list);
  await key('F2');
  await focus(location);
  await key('End');
  await key('x');
  const beforeDirty = browseCount();
  await key('Control+Enter');
  await nextPaint();
  assert(await dialog.isVisible(), 'Control+Enter confirmed an edited address before validation');
  assert.equal(await projectPath.count(), 0);
  assert.equal(browseCount(), beforeDirty, 'Control+Enter became a native submit for an edited address');
  await key('Escape');
  await at(0); // First Escape restores the edited address without closing the picker.
  await focus(list);
  await key('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await focus(add);

  // Write real user keymap changes from the settings editor, not API setup or mocks.
  const settings = page.getByRole('button', { name: 'Keybindings', exact: true });
  const search = page.getByRole('textbox', { name: /^Search by command, shortcut/i });
  const binding = id => page.locator('[data-keymap-command="' + id + '"]');
  const edit = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  const settingsWrite = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings'
    && response.request().method() === 'PATCH' && response.ok());
  const rebind = async (id, combo, expected) => {
    await search.fill(id);
    await binding(id).locator('button[data-keymap-binding]').first().click();
    await edit.getByRole('button', { name: 'First stroke', exact: true }).click();
    await edit.locator('[data-shortcut-capture=active]').waitFor();
    await key(combo);
    const [response] = await Promise.all([settingsWrite(), edit.getByRole('button', { name: /^(OK|Keep both)$/ }).click()]);
    const { settings: saved } = await response.json();
    const patch = saved.keymap.user.find(rule => rule.op === 'bind' && rule.binding.commandId === id);
    assert.match(patch?.binding.combo ?? '', expected, 'settings did not save the recorded shortcut for ' + id);
    await edit.waitFor({ state: 'hidden' });
  };
  await key('Control+,');
  await settings.click();
  await rebind('filePicker.up', 'Control+b', /^(?:Mod|Ctrl)\+B$/i);
  await rebind('filePicker.cancel', 'Control+Shift+F9', /^(?:Mod|Ctrl)\+Shift\+F9$/i);
  await search.fill('filePicker.refresh');
  await binding('filePicker.refresh').locator('button[data-keymap-binding]').first().click({ button: 'right' });
  const [disabledResponse] = await Promise.all([settingsWrite(), page.getByRole('menuitem', { name: 'Unbind', exact: true }).click()]);
  const { settings: disabled } = await disabledResponse.json();
  assert(disabled.keymap.user.some(rule => rule.op === 'disable' && rule.id === 'filePicker.refresh'));
  await page.reload({ waitUntil: 'domcontentloaded' });

  await open();
  assert.match(await dialog.getByRole('button', { name: 'Up', exact: true }).getAttribute('data-tooltip-content'), /Ctrl.*B/i);
  assert.match(await dialog.getByRole('button', { name: 'Cancel', exact: true }).getAttribute('data-tooltip-content'), /F9/);
  assert.equal(await dialog.getByRole('button', { name: 'Refresh location', exact: true }).getAttribute('data-tooltip-content'), 'Refresh location');
  await go(1);
  await focus(list);
  const beforeOld = browseCount();
  await key('Alt+ArrowUp');
  await key('F8');
  await key('Escape');
  await nextPaint();
  assert(await dialog.isVisible(), 'Escape closed the picker despite the saved replacement');
  assert.equal(await location.inputValue(), visits[1].dir, 'old Up shortcut still handled the key');
  assert.equal(browseCount(), beforeOld, 'old Up or unbound Refresh still made a request');
  await key('Control+b');
  await at(0);
  assert(await add.isVisible(), 'picker shortcut leaked into Toggle sidebar');
  await key('F2');
  await focus(location);
  await key('Control+Shift+F9');
  await dialog.waitFor({ state: 'hidden' });
  await focus(add);
  await key('Control+b');
  await add.waitFor({ state: 'hidden' }); // Outside the chooser the ordinary application command is restored.
  await key('Control+b');
  await add.waitFor();
  assert.equal(projectWrites(), 0);
  console.log('Picker shortcuts: defaults, address/Tab/IME, guarded confirm, saved replacement and unbind, exclusive scope and focus restoration passed');
}
