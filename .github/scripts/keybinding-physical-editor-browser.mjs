import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

/** Record and apply real Chromium key events to the actual Settings/workbench UI. */
export async function exercisePhysicalEditorKeyboard(browser, { url }, { locale = 'en-US', part = 'all' } = {}) {
  const zh = locale === 'zh-CN', l = (en, cn) => zh ? cn : en;
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  let current = AppSettingsSchema.parse({ locale, keybindings: {}, keymap: { version: 1, user: [], profiles: [], workspaces: [], macros: [] },
    appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const errors = [], writes = [], unexpected = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', socket => socket.onMessage(() => {}));
  await page.route('**/api/**', route => {
    const req = route.request(), pathname = new URL(req.url()).pathname;
    if (pathname === '/api/settings') {
      if (req.method() === 'GET') return route.fulfill({ json: { settings: current } });
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        assert(body.keymap);
        writes.push(body);
        current = { ...current, ...body };
        return route.fulfill({ json: { settings: current } });
      }
    }
    if (req.method() !== 'GET') {
      unexpected.push([req.method(), pathname]);
      return route.fulfill({ status: 409, json: { error: 'Only intercepted preferences are permitted' } });
    }
    return route.fulfill({ json: pathname === '/api/projects' ? { projects: [] }
      : pathname === '/api/tasks' ? { tasks: [] }
      : pathname === '/api/providers' ? { providers: [] }
      : pathname === '/api/providers/presets' ? { presets: [] } : {} });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
    window.__physicalEditorKeys = [];
    for (const type of ['keydown', 'keyup']) window.addEventListener(type, event => {
      if (['ControlRight','ControlLeft','KeyK','KeyA','ShiftLeft','Period','Comma'].includes(event.code)) {
        window.__physicalEditorKeys.push({ code: event.code, key: event.key, trusted: event.isTrusted });
      }
    }, true);
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const settings = page.getByRole('dialog', { name: l('Settings','设置'), exact: true });
    const collapse = button(page, l('Collapse sidebar','收起侧边栏'));
    const expand = button(page, l('Expand sidebar','展开侧边栏'));
    const editor = page.getByRole('dialog', { name: l('Keyboard Shortcut','键盘快捷键'), exact: true });
    const input = page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
    async function chord(keys) {
      for (const key of keys) await page.keyboard.down(key);
      for (const key of [...keys].reverse()) await page.keyboard.up(key);
      await paint(page);
    }
    async function record(keys, expected, { physical = false, typing = true } = {}) {
      if (await expand.isVisible()) await expand.click();
      await button(page, l('Settings','设置')).click();
      await button(settings, l('Keybindings','快捷键')).click();
      await settings.getByRole('textbox', { name: zh ? /^按命令、快捷键/ : /^Search by command, shortcut/ }).fill('toggleSidebar');
      await settings.locator('[data-keymap-binding="toggleSidebar"]').click();
      await button(editor, l('Advanced','高级')).click();
      const physicalBox = editor.getByRole('checkbox', { name: l('Physical key codes','物理键位'), exact: true });
      const typingBox = editor.getByRole('checkbox', { name: l('Allow while typing','编辑文本时允许'), exact: true });
      await physicalBox.setChecked(physical);
      await typingBox.setChecked(typing);
      const first = button(editor, l('First stroke','第一次按下'));
      await first.click();
      assert.equal(await first.getAttribute('data-shortcut-capture'), 'active');
      await chord(keys);
      assert.equal(await editor.getByRole('textbox', { name: l('Shortcut expression','快捷键表达式'), exact: true }).inputValue(), expected);
      await button(editor, l('OK','确定')).click();
      await editor.waitFor({ state: 'hidden' });
      const latest = writes.at(-1).keymap.user.find(patch => patch.binding?.id === 'toggleSidebar').binding;
      assert.equal(latest.combo, expected);
      assert.equal(latest.allowWhileTyping, typing);
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      await collapse.waitFor();
    }
    async function ordinary(keys, expected, shouldToggle = false, selection) {
      if (await expand.isVisible()) await expand.click();
      await input.fill('a');
      await input.focus();
      await input.evaluate(node => node.setSelectionRange(1,1));
      await chord(keys);
      if (shouldToggle) await expand.waitFor({ timeout: 1500 });
      else assert(await collapse.isVisible(), 'ordinary text editing replaced by sidebar action');
      assert.equal(await input.inputValue(), expected);
      await focused(page, input);
      if (selection) assert.deepEqual(await input.evaluate(node => [node.selectionStart,node.selectionEnd]), selection);
    }
    if (part !== 'symbols') {
      await record(['ControlRight','k'], 'Code:ControlRight+Code:KeyK', { physical:true });
      await collapse.focus();
      await chord(['ControlLeft','k']);
      assert(await collapse.isVisible(), 'left Ctrl substituted for recorded right Ctrl');
      await chord(['ControlRight','k']);
      await expand.waitFor({ timeout: 1500 });
      await expand.click();
      await ordinary(['ControlLeft','k'], 'a');
      await ordinary(['ControlRight','k'], 'a', true);
      if (part === 'all') {
        await record(['ControlRight','k'], 'Code:ControlRight+Code:KeyK', { physical:true, typing:false });
        await ordinary(['ControlRight','k'], 'a');
        await record(['ControlRight','a'], 'Code:ControlRight+Code:KeyA', { physical:true });
        await ordinary(['ControlRight','a'], 'a', false, [0,1]);
        await record(['ControlLeft','k'], 'Mod+K');
        await ordinary(['ControlRight','k'], 'a', true);
      }
    }
    if (part !== 'physical') {
      await record(['ShiftLeft','Period'], 'Shift+GreaterThan');
      await collapse.focus();
      await chord(['ShiftLeft','Period']);
      await expand.waitFor({ timeout:1500 });
      await ordinary(['ShiftLeft','Comma'], 'a<');
      await ordinary(['ShiftLeft','Period'], 'a>');
    }
    const observed = await page.evaluate(() => window.__physicalEditorKeys);
    assert(observed.length > 0 && observed.every(event => event.trusted));
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    assert.equal(writes.length, part === 'all' ? 5 : 1);
    console.log('Physical shortcut input', locale, part, 'passed: recording, native editor focus/text, side-specific dispatch');
  } finally { await page.close(); }
}
