import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const labels = {
  'en-US': { settings: 'Settings', bindings: 'Keybindings', search: /^Search by command, shortcut/, editor: 'Keyboard Shortcut',
    first: 'First stroke', advanced: 'Advanced', expression: 'Shortcut expression', close: 'Close', saving: /^Saving/ },
  'zh-CN': { settings: '设置', bindings: '快捷键', search: /^按命令、快捷键/, editor: '键盘快捷键',
    first: '第一次按下', advanced: '高级', expression: '快捷键表达式', close: '关闭', saving: /^保存中/ },
};
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseKeybindingCaptureSave(browser, { url }, { locale = 'en-US' } = {}) {
  const zh = locale === 'zh-CN', text = labels[locale];
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 800 }, hasTouch: zh });
  const errors = [], writes = [];
  const firstStarted = Promise.withResolvers(), rejectFirst = Promise.withResolvers();
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.request.get(url + '/api/settings');
    const { settings } = await response.json();
    let current = { ...settings, locale, keybindings: {}, keymap: { version: 1, user: [], profiles: [], workspaces: [], macros: [] },
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } };
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (pathname === '/api/settings') {
        if (request.method() === 'GET') return route.fulfill({ json: { settings: current } });
        if (request.method() === 'PATCH') {
          const body = request.postDataJSON();
          writes.push(body);
          if (writes.length === 1) {
            firstStarted.resolve();
            await rejectFirst.promise;
            return route.fulfill({ status: 503, json: { error: 'Synthetic save failure' } });
          }
          current = { ...current, ...body };
          return route.fulfill({ json: { settings: current } });
        }
      }
      if (request.method() !== 'GET') {
        writes.push({ unexpected: pathname });
        return route.fulfill({ status: 409, json: { error: 'Synthetic test rejects unrelated writes' } });
      }
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      return route.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, text.settings).click();
    const settingsDialog = page.getByRole('dialog', { name: text.settings, exact: true });
    await button(settingsDialog, text.bindings).click();
    await settingsDialog.getByRole('textbox', { name: text.search }).fill('filePicker.focusLocation');
    await settingsDialog.locator('[data-keymap-command="filePicker.focusLocation"] button[data-keymap-binding]').first().click();
    const editor = page.getByRole('dialog', { name: text.editor, exact: true });
    const first = button(editor, text.first);
    const close = button(editor, text.close);
    await button(editor, text.advanced).click();
    const expression = editor.getByRole('textbox', { name: text.expression, exact: true });
    await first.click();
    await page.keyboard.press('F6');
    await page.keyboard.press('Enter');
    await firstStarted.promise;
    await button(editor, text.saving).waitFor();
    const box = await first.boundingBox();
    assert(box);
    // Use a real pointer/touch hit, without Playwright bypassing disabled controls.
    if (zh) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('F7');
    await paint(page);
    assert(await first.isDisabled(), 'pending save still allows recording: state=' + await first.getAttribute('data-shortcut-capture')
      + ' expression=' + await expression.inputValue());
    assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle');
    assert.equal(await first.getAttribute('aria-keyshortcuts'), null, 'disabled recorder still advertises activation');
    assert(await button(editor, text.advanced).isDisabled());
    assert(await expression.isDisabled(), 'pending save still accepts an unsaved raw expression');
    assert(await close.isDisabled(), 'pending save advertises a close action that is not allowed');
    assert.equal(await expression.inputValue(), 'F6');
    assert.equal(writes.length, 1);
    await page.keyboard.press('Tab');
    assert(await editor.evaluate(node => node.contains(document.activeElement)), 'Tab escaped the pending modal');
    await page.keyboard.press('Escape');
    assert(await editor.isVisible(), 'Escape closed the pending save');
    rejectFirst.resolve();
    await editor.getByRole('alert').waitFor();
    assert.equal(await settingsDialog.locator('[role=status]').filter({
      hasText: zh ? '保存未成功。请检查连接后重试。' : 'Settings could not be saved. Check the connection and retry.',
    }).count(), 0, 'still-owned modal error must not duplicate an independent retry');
    await page.waitForFunction(node => !node.disabled, await first.elementHandle());
    assert.equal(await first.getAttribute('data-shortcut-capture'), 'idle', 'rejected save reactivated capture without a gesture');
    assert.equal(await expression.inputValue(), 'F6', 'rejected save lost the captured draft');
    assert(!(await expression.isDisabled()));
    assert(!(await close.isDisabled()));
    await first.click();
    await page.keyboard.press('F7');
    await page.keyboard.press('Enter');
    await editor.waitFor({ state: 'hidden' });
    assert(await settingsDialog.isVisible());
    assert.equal(writes.length, 2);
    for (const [i, combo] of ['F6', 'F7'].entries()) {
      assert(writes[i].keymap.user.some(p => p.op === 'bind' && p.binding.commandId === 'filePicker.focusLocation'
        && p.binding.combo === combo), 'wrong submitted draft, expected ' + combo);
    }
    assert.deepEqual(errors, []);
    console.log('Binding capture save', locale, 'passed');
  } finally { rejectFirst.resolve(); await page.close(); }
}
