import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const labels = {
  'en-US': { settings: 'Settings', bindings: 'Keybindings', search: /^Search by command, shortcut/, reverse: 'Search by pressing keys',
    editor: 'Keyboard Shortcut', first: 'First stroke', special: 'Special keys for first stroke', add: 'Add local project',
    folder: 'Select folder', location: 'Location', filter: 'Filter by name', refresh: 'Refresh location', cancel: 'Cancel' },
  'zh-CN': { settings: '设置', bindings: '快捷键', search: /^按命令、快捷键/, reverse: '按键反查',
    editor: '键盘快捷键', first: '第一次按下', special: '第一次按下的特殊键', add: '添加本地项目',
    folder: '选择文件夹', location: '位置', filter: '按名称筛选', refresh: '刷新位置', cancel: '取消' },
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const binding = (id, commandId, combo, scope) => ({ op: 'bind', binding: {
  id, commandId, combo, scope, allowWhileTyping: true, allowWithModal: true, priority: 500,
}});
const projectRoot = '/synthetic-edit-root';

async function setSelection(locator, begin, end = begin) {
  await locator.evaluate((node, { begin, end }) => node.setSelectionRange(begin, end), { begin, end });
}
async function selection(locator) {
  return locator.evaluate(node => [node.selectionStart, node.selectionEnd]);
}

export async function exerciseEditorNativeKeys(browser, { url }, { locale = 'en-US', scenario = 'plain' } = {}) {
  const zh = locale === 'zh-CN', text = labels[locale];
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 800 }, hasTouch: zh });
  const errors = [], writes = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.request.get(url + '/api/settings');
    const { settings } = await response.json();
    let user = [];
    if (scenario === 'custom-left') user = [binding('qa.left', 'openSettings', 'Shift+ArrowLeft', 'settings')];
    if (scenario === 'custom-ctrl') user = [binding('qa.a', 'openSettings', 'Mod+A', 'settings')];
    if (scenario === 'picker') user = [
      binding('filePicker.refresh', 'filePicker.refresh', 'Code:Backspace', 'file-picker'),
      binding('qa.delete', 'filePicker.refresh', 'Code:Delete', 'file-picker'),
      binding('qa.left', 'filePicker.refresh', 'Shift+ArrowLeft', 'file-picker'),
      binding('qa.valid', 'filePicker.refresh', 'Ctrl+F7', 'file-picker'),
    ];
    let current = { ...settings, locale, filePickerProvider: 'orkeva', keybindings: {},
      keymap: { version: 1, user, profiles: [], workspaces: [], macros: [] },
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } };
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (pathname === '/api/settings') {
        if (request.method() === 'GET') return route.fulfill({ json: { settings: current } });
        if (request.method() === 'PATCH' && scenario === 'capture') {
          const body = request.postDataJSON();
          writes.push(body);
          current = { ...current, ...body };
          return route.fulfill({ json: { settings: current } });
        }
      }
      if (pathname === '/api/workspace/picker' && request.method() === 'POST') {
        const body = request.postDataJSON();
        requests.push(body);
        assert.equal(body.action, 'browse', 'test does not allow selecting actual filesystem items');
        return route.fulfill({ json: { status: 'listing', path: projectRoot, parentPath: '/', breadcrumbs: [], locations: [],
          entries: [{ path: projectRoot + '/sub', name: 'sub', kind: 'directory', hidden: false }], nextOffset: null, truncated: false } });
      }
      if (request.method() !== 'GET') {
        writes.push({ unexpected: pathname });
        return route.fulfill({ status: 409, json: { error: 'synthetic fixture blocks all non-settings writes' } });
      }
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      return route.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (scenario === 'picker') {
      await button(page, text.add).click();
      const dialog = page.getByRole('dialog', { name: text.folder, exact: true });
      const list = dialog.getByRole('listbox');
      const location = dialog.getByRole('textbox', { name: text.location, exact: true });
      const filter = dialog.getByRole('textbox', { name: text.filter, exact: true });
      await list.getByRole('option').first().waitFor();
      const refreshCount = () => requests.filter(body => body.refresh === true).length;
      const edit = async (input, initial, cursor, key, expected, expectedSelection) => {
        await input.fill(initial);
        await page.waitForFunction(node => node.getAttribute('aria-busy') === 'false', await list.elementHandle());
        await input.focus();
        await setSelection(input, cursor);
        const before = refreshCount();
        await page.keyboard.press(key);
        await paint(page);
        assert.equal(await input.inputValue(), expected, 'editing ' + key + ' was stolen by the picker');
        assert.deepEqual(await selection(input), expectedSelection);
        assert.equal(refreshCount(), before, 'editing triggered a refresh');
        await focused(page, input);
      };
      await edit(location, projectRoot, projectRoot.length, 'Backspace', projectRoot.slice(0, -1), [projectRoot.length - 1, projectRoot.length - 1]);
      await edit(location, projectRoot, 0, 'Delete', projectRoot.slice(1), [0, 0]);
      await edit(location, projectRoot, projectRoot.length, 'Shift+ArrowLeft', projectRoot, [projectRoot.length - 1, projectRoot.length]);
      await edit(filter, 'abcd', 2, 'Backspace', 'acd', [1, 1]);
      await edit(filter, 'abcd', 1, 'Delete', 'acd', [1, 1]);
      await edit(filter, 'abcd', 3, 'Shift+ArrowLeft', 'abcd', [2, 3]);
      await filter.fill('');
      await page.waitForFunction(node => node.getAttribute('aria-busy') === 'false', await list.elementHandle());
      await location.fill(projectRoot);
      await location.focus();
      await page.waitForFunction(node => node.getAttribute('aria-keyshortcuts') === 'Control+F7',
        await button(dialog, text.refresh).elementHandle());
      // Explicit non-editing commands must remain usable even while typing.
      const refresh = page.waitForResponse(r => new URL(r.url()).pathname === '/api/workspace/picker'
        && r.request().postDataJSON()?.refresh === true);
      await page.keyboard.press('Control+F7');
      await refresh;
      await page.waitForFunction(node => node.getAttribute('aria-busy') === 'false', await list.elementHandle());
      await list.focus();
      // Same physical editing key is a usable custom shortcut outside a text field.
      const listRefresh = page.waitForResponse(r => new URL(r.url()).pathname === '/api/workspace/picker'
        && r.request().postDataJSON()?.refresh === true);
      await page.keyboard.press('Backspace');
      await listRefresh;
      await button(dialog, text.cancel).click();
    } else {
      await button(page, text.settings).click();
      const settings = page.getByRole('dialog', { name: text.settings, exact: true });
      await button(settings, text.bindings).click();
      const input = settings.getByRole('textbox', { name: text.search });
      await input.fill('filePicker');
      await input.focus();
      if (scenario === 'custom-left' || scenario === 'custom-ctrl') {
        await setSelection(input, 'filePicker'.length);
        await page.keyboard.press(scenario === 'custom-left' ? 'Shift+ArrowLeft' : 'Control+a');
        assert(await settings.isVisible(), 'a custom command stole native search editing and closed Settings');
        assert.deepEqual(await selection(input), scenario === 'custom-left' ? [9, 10] : [0, 10]);
        await focused(page, input);
      } else if (scenario === 'plain') {
        await setSelection(input, 5);
        await page.keyboard.press('Shift+ArrowLeft');
        assert.deepEqual(await selection(input), [4, 5]);
        await page.keyboard.press('Shift+ArrowRight');
        assert.deepEqual(await selection(input), [5, 5]);
        await page.keyboard.press('Home');
        assert.deepEqual(await selection(input), [0, 0]);
        await page.keyboard.press('End');
        assert.deepEqual(await selection(input), [10, 10]);
        await page.keyboard.press('Control+a');
        assert.deepEqual(await selection(input), [0, 10]);
        await page.keyboard.press('ArrowRight');
        assert.deepEqual(await selection(input), [10, 10]);
        await page.keyboard.press('Shift+ArrowDown');
        // Modified ArrowDown belongs to the text field, not the result tree.
        assert(await input.evaluate(node => document.activeElement === node), 'Shift+ArrowDown moved focus out of search');
        // Unmodified ArrowDown is deliberately a results-navigation shortcut.
        await page.keyboard.press('ArrowDown');
        assert(!(await input.evaluate(node => document.activeElement === node)));
      } else if (scenario === 'ime') {
        const prevented = await input.evaluate(node => {
          node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '中' }));
          const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown', code: 'ArrowDown', isComposing: false });
          Object.defineProperty(key, 'keyCode', { value: 229 });
          node.dispatchEvent(key);
          const ownerOnly = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown', code: 'ArrowDown', isComposing: false });
          node.dispatchEvent(ownerOnly);
          node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }));
          return [key.defaultPrevented, ownerOnly.defaultPrevented];
        });
        assert.deepEqual(prevented, [false, false], 'IME navigation was consumed');
        await focused(page, input);
        await page.keyboard.press('ArrowDown');
        assert(!(await input.evaluate(node => document.activeElement === node)), 'completed composition still blocked normal tree navigation');
      } else if (scenario === 'reverse') {
        await button(settings, text.reverse).click();
        const field = settings.locator('[data-shortcut-capture="active"]');
        await field.waitFor();
        await page.keyboard.press('Enter');
        await field.waitFor({ state: 'hidden' });
        assert.match(await input.inputValue(), /Enter/i);
        await settings.locator('[data-keymap-command="filePicker.activate"]').waitFor();
      } else if (scenario === 'capture') {
        await input.fill('filePicker.focusLocation');
        const row = settings.locator('[data-keymap-command="filePicker.focusLocation"]');
        await row.locator('button[data-keymap-binding]').first().click();
        const editor = page.getByRole('dialog', { name: text.editor, exact: true });
        const first = button(editor, text.first), special = button(editor, text.special);
        assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
        for (let i = 0; i < 4 && !await first.evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab');
        await focused(page, first);
        assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
        await first.click();
        await page.keyboard.press('Tab');
        await focused(page, special);
        assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
        await first.click();
        await page.keyboard.press('Escape');
        await editor.waitFor({ state: 'hidden' });
        assert(await settings.isVisible(), 'capture Escape closed outer settings');
        assert.equal(writes.length, 0);
        await row.locator('button[data-keymap-binding]').first().click();
        await first.click();
        await page.keyboard.press('F6');
        await page.keyboard.press('Enter'); // a recorder with onAccept commits rather than records this Enter
        await editor.waitFor({ state: 'hidden' });
        assert.equal(writes.length, 1);
        const saved = current.keymap.user.find(p => p.op === 'bind' && p.binding.commandId === 'filePicker.focusLocation');
        assert(saved);
        assert.equal(saved.binding.combo, 'F6');
      }
    }
    if (scenario !== 'capture') assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Editor native input', locale, scenario, 'passed');
  } finally { await page.close(); }
}
