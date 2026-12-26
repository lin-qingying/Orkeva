import assert from 'node:assert/strict';
import path from 'node:path';
import { measureKeycapText } from './shortcut-contrast-browser.mjs';

const labels = {
  'en-US': { add: 'Add local project', picker: 'Select folder', location: 'Location', list: 'Folders', back: 'Back', forward: 'Forward', go: 'Go', cancel: 'Cancel', attach: 'Add items' },
  'zh-CN': { add: '添加本地项目', picker: '选择文件夹', location: '位置', list: '文件夹', back: '后退', forward: '前进', go: '前往', cancel: '取消', attach: '添加素材或工具' },
};
const backId = 'filePicker.back';
const forwardId = 'filePicker.forward';
const backPattern = /(?=.*Shift)(?=.*Alt)(?=.*(?:Left|←))/i;
const remappedPattern = /Ctrl.*F9/i;
const visibleBadge = id => '[data-shortcut-command="' + id + '"][data-shortcut-visible="true"]';

export async function exerciseWorkspacePickerAffordances(page, { url, visits, requests }) {
  const roomy = page.viewportSize();
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const browse = () => requests.filter(request => request.route === '/api/workspace/picker' && request.body.action === 'browse');
  const button = (parent, name) => parent.getByRole('button', { name, exact: true });
  const controls = (locale = 'en-US') => {
    const text = labels[locale];
    const dialog = page.getByRole('dialog', { name: text.picker, exact: true });
    const list = dialog.getByRole('listbox', { name: text.list, exact: true });
    return {
      text, dialog, list, add: button(page, text.add), back: button(dialog, text.back), forward: button(dialog, text.forward),
      go: button(dialog, text.go), confirm: button(dialog, text.picker), cancel: button(dialog, text.cancel),
      address: dialog.getByRole('textbox', { name: text.location, exact: true }),
      row: index => list.getByRole('option', { name: path.basename(visits[index].visible), exact: true }),
    };
  };
  const focused = async (element) => {
    await page.waitForFunction(node => node === document.activeElement, await element.elementHandle());
  };
  const neutral = async (dialog, list) => {
    await focused(list);
    assert(await dialog.evaluate(node => {
      const focused = document.activeElement;
      return node.contains(focused) && !focused?.closest('input, textarea, select, [contenteditable], [role="textbox"]');
    }), 'opening the picker entered a text editor');
  };
  const noPanelRing = async dialog => {
    const outline = await dialog.evaluate(node => {
      const css = getComputedStyle(node);
      return { style: css.outlineStyle, width: parseFloat(css.outlineWidth), color: css.outlineColor };
    });
    assert(outline.style === 'none' || outline.style === 'hidden' || !outline.width ||
      outline.color === 'transparent' || /rgba\([^)]*, 0\)$/.test(outline.color),
    'pointer opening followed by lone Shift drew a browser ring around the whole dialog: ' + JSON.stringify(outline));
  };
  const goIsIcon = async ui => {
    assert.equal(await ui.go.getAttribute('aria-label'), ui.text.go);
    assert.equal(await ui.go.getAttribute('type'), 'submit');
    const icon = ui.go.locator('svg');
    assert(await icon.isVisible());
    assert(await icon.evaluate(node => Boolean(node.closest('[aria-hidden="true"]'))));
    assert.equal((await ui.go.innerText()).trim(), '', 'Go displays text instead of only an icon');
  };
  const goTooltip = async ui => {
    const heading = ui.dialog.getByRole('heading', { name: ui.text.picker, exact: true });
    const tooltip = page.locator('[role="tooltip"]').filter({ hasText: new RegExp('^' + ui.text.go + '$') });
    await heading.hover();
    assert.equal(await ui.go.getAttribute('data-tooltip-content'), ui.text.go);
    assert.equal(await ui.go.getAttribute('title'), null, 'Go has a competing native tooltip');
    await ui.go.hover();
    await tooltip.waitFor();
    assert.equal(await tooltip.getAttribute('aria-hidden'), 'true', 'tooltip repeated the Go accessible name');
    assert.notEqual(await ui.go.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));
    await heading.hover();
    await tooltip.waitFor({ state: 'hidden' });
  };
  const clickPanelBorder = async ui => {
    const point = await ui.dialog.evaluate(panel => {
      const rect = panel.getBoundingClientRect();
      const css = getComputedStyle(panel);
      const middleX = Math.round(rect.left + rect.width / 2);
      const middleY = Math.round(rect.top + rect.height / 2);
      const ratios = [0.05, 0.25, 0.5, 0.75, 0.92];
      const candidates = ratios.flatMap(ratio => [
        { x: rect.left + parseFloat(css.borderLeftWidth) * ratio, y: middleY },
        { x: rect.right - parseFloat(css.borderRightWidth) * ratio, y: middleY },
        { x: middleX, y: rect.top + parseFloat(css.borderTopWidth) * ratio },
        { x: middleX, y: rect.bottom - parseFloat(css.borderBottomWidth) * ratio },
      ]);
      const hit = candidates.find(({ x, y }) => document.elementFromPoint(x, y) === panel);
      if (hit) document.addEventListener('pointerdown', event => { panel.dataset.qaBorderHit = String(event.target === panel); },
        { capture: true, once: true });
      return hit;
    });
    assert(point, 'test pointer could not locate an actual pane border hit');
    await page.mouse.click(point.x, point.y);
    assert.equal(await ui.dialog.getAttribute('data-qa-border-hit'), 'true', 'pointer click did not target the actual pane');
    await ui.dialog.evaluate(panel => { delete panel.dataset.qaBorderHit; });
  };
  const open = async (locale = 'en-US') => {
    const ui = controls(locale);
    await ui.add.click();
    await ui.dialog.waitFor();
    await neutral(ui.dialog, ui.list); // Do not wait for a completed listing to check initial focus.
    await ui.row(0).waitFor();
    assert.equal(await ui.address.inputValue(), visits[0].dir);
    await neutral(ui.dialog, ui.list);
    await goIsIcon(ui);
    return ui;
  };
  const goChild = async (ui, method = 'click') => {
    const previous = browse().length;
    if (method === 'Enter') await page.keyboard.press('F2');
    else await ui.address.click();
    await focused(ui.address);
    await ui.address.fill(visits[1].dir);
    if (method === 'Enter') await page.keyboard.press('Enter');
    else await ui.go.click();
    await ui.row(1).waitFor();
    await neutral(ui.dialog, ui.list);
    assert.equal(await ui.address.inputValue(), visits[1].dir);
    assert.deepEqual(browse().slice(previous).map(request => request.body.path), [visits[1].dir],
      method + ' must submit exactly one browse into the child directory');
  };
  const keys = async (held, verify) => {
    for (const key of held) await page.keyboard.down(key);
    try { await verify(); }
    finally { for (const key of [...held].reverse()) await page.keyboard.up(key); }
    await nextPaint();
  };
  const isPainted = (element) => {
    if (!element?.getClientRects().length) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) < 0.5) return false;
    }
    return true;
  };
  const expectBadge = async (parent, id, text) => {
    const badge = parent.locator(visibleBadge(id));
    const element = await badge.elementHandle();
    await page.waitForFunction(isPainted, element);
    assert.match((await badge.textContent()) ?? '', text, id + ' displayed the wrong key');
    const contrast = await measureKeycapText(badge);
    assert(contrast.length && contrast.every(item => item.contrast >= 4.5), id + ' advertised an unreadable active shortcut: ' + JSON.stringify(contrast));
  };
  const expectQuiet = async (parent, detail, id) => {
    await nextPaint();
    const selector = id ? visibleBadge(id) : '[data-shortcut-visible="true"]';
    assert.equal(await parent.locator(selector).count(), 0, detail);
    const candidates = await parent.locator(id ? '[data-shortcut-command="' + id + '"]' : '[data-shortcut-command]').elementHandles();
    assert(!(await Promise.all(candidates.map(element => page.evaluate(isPainted, element)))).some(Boolean), detail + ' (painted)');
  };
  const enabledAndInactive = async (ui, expectedTitle, expectedKeys = ['Alt', 'Shift', 'ArrowLeft']) => {
    assert(!(await ui.back.isDisabled()), 'Back must be enabled after one navigation');
    assert(await ui.forward.isDisabled(), 'Forward must be disabled before history is traversed backward');
    assert.match((await ui.back.getAttribute('data-tooltip-content')) ?? '', expectedTitle);
    assert.deepEqual(((await ui.back.getAttribute('aria-keyshortcuts')) ?? '').split('+').sort(),
      [...expectedKeys].sort(), 'Back exposes the wrong accessible shortcut');
    const forwardTitle = await ui.forward.getAttribute('data-tooltip-content');
    assert.equal(forwardTitle, ui.text.forward, 'disabled Forward advertises a shortcut in its tooltip');
    assert(!(await ui.forward.getAttribute('aria-keyshortcuts')), 'disabled Forward advertises an accessible key');
  };
  const narrow = async (ui, modifier, expectedTitle, expectedKeys) => {
    await page.setViewportSize({ width: 392, height: 692 });
    try {
      await neutral(ui.dialog, ui.list);
      await goIsIcon(ui);
      await goTooltip(ui);
      await expectQuiet(ui.dialog, 'shortcut visible at rest in ' + ui.text.picker);
      await enabledAndInactive(ui, expectedTitle, expectedKeys);
      const box = async () => Promise.all([ui.back, ui.forward, ui.go, ui.confirm].map(control => control.boundingBox()));
      const before = await box();
      assert(before.every(rect => rect && rect.x >= 0 && rect.x + rect.width <= 392 && rect.y + rect.height <= 692));
      await keys([modifier], async () => {
        await expectBadge(ui.dialog, backId, expectedTitle);
        const badge = ui.dialog.locator(visibleBadge(backId));
        const painted = await badge.boundingBox();
        assert(painted && painted.x >= 0 && painted.x + painted.width <= 392 && painted.y >= 0);
        assert(await badge.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'narrow Back badge clipped its key text');
        await expectQuiet(ui.dialog, 'disabled Forward revealed at narrow width', forwardId);
        assert.deepEqual(await box(), before, 'held shortcut badges shifted controls at 392px');
      });
      await expectQuiet(ui.dialog, 'narrow badge remained visible after release');
      assert(await ui.dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'narrow picker overflowed horizontally');
    } finally { await page.setViewportSize(roomy); }
  };

  await controls().add.focus();
  await keys(['Control'], () => expectBadge(page, 'newTask', /Ctrl.*N/i));
  await button(page, 'Search Everywhere').click();
  const palette = page.getByPlaceholder('Search commands, projects, tasks, or nodes…');
  await palette.fill('new task');
  await expectBadge(page, 'newTask', /Ctrl.*N/i); // A discoverability surface, not a passive badge.
  const discovered = page.getByRole('dialog', { name: 'Search Everywhere', exact: true })
    .getByRole('option', { name: 'New task', exact: true })
    .filter({ has: page.locator(visibleBadge('newTask')) });
  assert.equal(await discovered.getAttribute('aria-keyshortcuts'), 'Control+N');
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });

  let ui = await open();
  await expectQuiet(ui.dialog, 'pointer opening made a hint visible before any key was held');
  assert(await ui.back.isDisabled() && await ui.forward.isDisabled());
  await keys(['Control'], async () => {
    await expectBadge(ui.dialog, 'filePicker.confirm', /Ctrl.*Enter/i);
    await expectQuiet(page, 'a global hint leaked behind the newly opened picker', 'newTask');
  });
  await keys(['Shift'], async () => {
    await expectQuiet(ui.dialog, 'Back was advertised before visiting another folder', backId);
    await expectQuiet(ui.dialog, 'Forward was advertised with no history', forwardId);
    await noPanelRing(ui.dialog);
  });
  await page.keyboard.press('F2');
  await focused(ui.address);
  await ui.dialog.getByRole('heading', { name: ui.text.picker, exact: true }).click();
  await neutral(ui.dialog, ui.list);
  await keys(['Shift'], () => noPanelRing(ui.dialog));
  await keys(['Control'], () => expectBadge(ui.dialog, 'filePicker.confirm', /Ctrl.*Enter/i));
  await page.keyboard.press('F2');
  await focused(ui.address);
  await clickPanelBorder(ui);
  await neutral(ui.dialog, ui.list);
  await keys(['Shift'], () => noPanelRing(ui.dialog));

  await goChild(ui);
  await expectQuiet(ui.dialog, 'shortcut visible by default after Go');
  await enabledAndInactive(ui, backPattern);
  for (const modifiers of [['Shift'], ['Alt'], ['Alt', 'Shift'], ['Shift', 'Alt']]) {
    await keys(modifiers, async () => {
      await expectBadge(ui.dialog, backId, backPattern);
      const emphasized = await ui.dialog.locator(visibleBadge(backId) + ' kbd span').evaluateAll(spans =>
        spans.filter(span => Number(getComputedStyle(span).fontWeight) >= 600).map(span => span.textContent?.trim()));
      assert.deepEqual([...emphasized].sort(), [...modifiers].sort(), 'visually emphasized keys did not match held modifiers');
      await expectQuiet(ui.dialog, 'disabled Forward was revealed', forwardId);
    });
    await expectQuiet(ui.dialog, 'releasing ' + modifiers.join('+') + ' kept a shortcut visible');
  }
  await narrow(ui, 'Shift', backPattern);
  await keys(['Shift', 'x'], () => expectQuiet(ui.dialog, 'an unrelated key did not narrow the held suggestions'));
  await ui.cancel.click();
  await ui.dialog.waitFor({ state: 'hidden' });
  await focused(ui.add);
  ui = await open();
  await goChild(ui, 'Enter');
  await keys(['Shift'], () => expectBadge(ui.dialog, backId, backPattern));
  await page.keyboard.press('F2');
  await focused(ui.address);
  await keys(['Shift', 'Alt'], () => expectQuiet(ui.dialog, 'editable focus revealed keyboard hints'));
  const cdp = await page.context().newCDPSession(page);
  try {
    await ui.address.press('End');
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    assert.match(await ui.address.inputValue(), /中/u);
    await keys(['Shift', 'Alt'], () => expectQuiet(ui.dialog, 'IME composition revealed keyboard hints'));
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await ui.address.fill(visits[1].dir + ' invalid');
  } finally { await cdp.detach(); }

  // Cancel is remapped in the preceding live keymap smoke. Its first press
  // restores the edited address and returns to neutral browsing.
  await page.keyboard.press('Control+Shift+F9');
  await neutral(ui.dialog, ui.list);
  assert.equal(await ui.address.inputValue(), visits[1].dir);
  await keys(['Control'], async () => {
    await expectBadge(ui.dialog, 'filePicker.confirm', /Ctrl.*Enter/i);
    await expectQuiet(page, 'a global hint leaked behind the picker', 'newTask');
  });
  await ui.confirm.click();
  const form = page.getByRole('dialog', { name: 'Add local project', exact: true });
  await form.getByLabel('Directory path', { exact: true }).waitFor();
  const reopen = button(form, 'Choose folder…');
  await reopen.click();
  await ui.dialog.waitFor();
  await neutral(ui.dialog, ui.list);
  await ui.row(1).waitFor();
  await keys(['Control'], async () => {
    await expectBadge(ui.dialog, 'filePicker.confirm', /Ctrl.*Enter/i);
    await expectQuiet(form, 'a hint leaked into the covered registration form');
    await expectQuiet(page, 'a global hint leaked behind the nested picker', 'newTask');
  });
  await ui.cancel.click();
  await ui.dialog.waitFor({ state: 'hidden' });
  await focused(reopen);
  await button(form, 'Cancel').click();
  await form.waitFor({ state: 'hidden' });
  await focused(ui.add);
  await keys(['Control'], () => expectBadge(page, 'newTask', /Ctrl.*N/i));

  const search = page.getByRole('textbox', { name: /^Search by command, shortcut/i });
  const settings = button(page, 'Keybindings');
  const edit = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  const binding = page.locator('[data-keymap-command="filePicker.back"] button[data-keymap-binding]').first();
  const settingsWrite = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings'
    && response.request().method() === 'PATCH' && response.ok());
  const enterSettings = async () => {
    await page.keyboard.press('Control+,');
    await settings.click();
    await search.fill(backId);
  };
  await enterSettings();
  await binding.click();
  await button(edit, 'First stroke').click();
  await edit.locator('[data-shortcut-capture=active]').waitFor();
  await page.keyboard.press('Control+F9');
  const [rebind] = await Promise.all([settingsWrite(), edit.getByRole('button', { name: /^(OK|Keep both)$/ }).click()]);
  const { settings: persisted } = await rebind.json();
  assert(persisted.keymap.user.some(patch => patch.op === 'bind' && patch.binding.commandId === backId && /^(?:Mod|Ctrl)\+F9$/i.test(patch.binding.combo)));

  const reload = async (locale, persistLocale = false) => {
    if (persistLocale) {
      const response = await page.request.patch(url + '/api/settings', { data: { locale } });
      assert(response.ok(), await response.text());
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await button(page, labels[locale].attach).waitFor();
  };
  await reload('zh-CN', true);
  ui = await open('zh-CN');
  await goChild(ui);
  await narrow(ui, 'Control', remappedPattern, ['Control', 'F9']);
  assert.doesNotMatch((await ui.back.getAttribute('data-tooltip-content')) ?? '', /Alt|Left/);
  await keys(['Alt', 'Shift'], () => expectQuiet(ui.dialog, 'old Back chord still displayed after rebind', backId));
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await nextPaint();
  assert.equal(await ui.address.inputValue(), visits[1].dir);
  await page.keyboard.press('Control+F9');
  await ui.row(0).waitFor();
  assert.equal(await ui.address.inputValue(), visits[0].dir);
  await ui.cancel.click();

  await reload('en-US', true);
  await enterSettings();
  await binding.click({ button: 'right' });
  const [unbind] = await Promise.all([settingsWrite(), page.getByRole('menuitem', { name: 'Unbind', exact: true }).click()]);
  const { settings: removed } = await unbind.json();
  assert(removed.keymap.user.some(patch => patch.op === 'disable' && patch.id === backId));
  await reload('en-US');
  ui = await open();
  await goChild(ui);
  assert(!(await ui.back.isDisabled()), 'removing a shortcut disabled the pointer action');
  assert.equal(await ui.back.getAttribute('data-tooltip-content'), 'Back');
  assert(!(await ui.back.getAttribute('aria-keyshortcuts')), 'unbound Back still advertises an accessible key');
  await keys(['Control'], () => expectQuiet(ui.dialog, 'unbound Back was still rendered', backId));
  const beforeUnbound = browse().length;
  await page.keyboard.press('Control+F9');
  await nextPaint();
  assert.equal(browse().length, beforeUnbound);
  assert.equal(await ui.address.inputValue(), visits[1].dir);
  await ui.back.click();
  await ui.row(0).waitFor();
  await ui.cancel.click();
  await ui.dialog.waitFor({ state: 'hidden' });

  // The bootstrapped local worktree project needs no new project or OS dialog.
  const { projects } = await (await page.request.get(url + '/api/projects')).json();
  assert.equal(projects.length, 1);
  const projectMenu = page.getByRole('dialog', { name: 'Select project', exact: true });
  await button(page, 'Select project').click();
  await projectMenu.getByRole('option').filter({ has: page.getByText(projects[0].name, { exact: true }) }).click();
  const draft = page.getByPlaceholder(/Describe your goal/);
  await draft.fill('Keep this picker QA draft ');
  await draft.press('End');
  await draft.press('@');
  const browseTrigger = button(page, 'Browse project files…');
  assert.equal(await browseTrigger.getAttribute('aria-keyshortcuts'), 'Control+Enter Meta+Enter');
  assert.match((await browseTrigger.getAttribute('data-tooltip-content')) ?? '', /Browse project files.*Ctrl.*Enter/i);
  await page.getByPlaceholder('Search repository files…', { exact: true }).press('Control+Enter');
  const filePicker = page.getByRole('dialog', { name: 'Select file', exact: true });
  const fileList = filePicker.getByRole('listbox', { name: 'Folders and files', exact: true });
  const fileConfirm = button(filePicker, 'Select file');
  const packageFile = fileList.getByRole('option', { name: 'package.json', exact: true });
  await filePicker.waitFor();
  await neutral(filePicker, fileList);
  await packageFile.waitFor();
  await keys(['Control'], async () => {
    await expectBadge(button(filePicker, 'Cancel'), 'filePicker.cancel', /Ctrl.*F9/i);
    assert(await fileConfirm.isDisabled());
    await expectQuiet(filePicker, 'unselected file advertised Confirm', 'filePicker.confirm');
  });
  await packageFile.click();
  await keys(['Control'], () => expectBadge(filePicker, 'filePicker.confirm', /Ctrl.*Enter/i));
  await page.keyboard.press('Control+Enter');
  await filePicker.waitFor({ state: 'hidden' });
  await button(page, 'package.json').waitFor();
  assert.equal(await draft.inputValue(), 'Keep this picker QA draft ');
  assert(requests.some(r => r.route === '/api/workspace/picker' && r.body.action === 'select'
    && r.body.mode === 'file' && r.body.projectId === projects[0].id));

  // The headless runner cannot approve the operating-system folder grant. Give
  // only that boundary a genuine Chromium OPFS handle; the directory iterator,
  // keyboard, File object and attachment still come from the production code.
  const byteName = 'granted-picker-qa.txt';
  await page.evaluate(async name => {
    const dir = await navigator.storage.getDirectory();
    const file = await dir.getFileHandle(name, { create: true });
    const writer = await file.createWritable();
    await writer.write('Local synthetic fixture bytes');
    await writer.close();
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker');
    window.__restorePickerGrantForTest = () => {
      if (originalDescriptor) Object.defineProperty(window, 'showDirectoryPicker', originalDescriptor);
      else delete window.showDirectoryPicker;
      delete window.__restorePickerGrantForTest;
    };
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => dir });
  }, byteName);
  try {
    const hostPickerTraffic = requests.filter(r => r.route === '/api/workspace/picker' || r.route === '/api/workspace/native-picker').length;
    await button(page, 'Add items').click();
    await page.getByText('Add file', { exact: true }).click();
    await button(page.getByRole('dialog', { name: 'Select file', exact: true }), 'Choose a folder to browse').click();
    const granted = page.getByRole('dialog', { name: 'Select files', exact: true });
    const grantedList = granted.getByRole('listbox', { name: 'Folders and files', exact: true });
    await granted.waitFor();
    await neutral(granted, grantedList);
    await grantedList.getByRole('option', { name: byteName, exact: true }).click();
    await keys(['Control'], () => expectBadge(granted, 'filePicker.confirm', /Ctrl.*Enter/i));
    await page.keyboard.press('Control+Enter');
    await granted.waitFor({ state: 'hidden' });
    await button(page, byteName).waitFor();
    assert.equal(requests.filter(r => r.route === '/api/workspace/picker' || r.route === '/api/workspace/native-picker').length,
      hostPickerTraffic, 'a browser-granted file escaped to a host picker');
    assert.equal(await draft.inputValue(), 'Keep this picker QA draft ');
  } finally {
    await page.evaluate(() => window.__restorePickerGrantForTest?.());
  }
  console.log('Picker affordances: neutral opening/reselection, no pane ring, localized Go hover/click/Enter, held Back, editable/IME/modal safety, keymap persistence, 392px en/zh, real @ project-file and browser-granted bytes (OPFS grant substitute)');
}
