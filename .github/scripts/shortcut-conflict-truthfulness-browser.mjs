import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const rule = (id, combo, priority = 0) => ({ op: 'bind', binding: { id, commandId: id, scope: 'global', combo, priority } });
const shown = (scope, commandId) => scope.locator('[data-shortcut-command="' + commandId + '"][data-shortcut-visible="true"]');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const labels = {
  'en-US': { collapse:'Collapse sidebar', expand:'Expand sidebar', settings:'Settings', keys:'Keybindings', close:'Close', more:/Search by command, shortcut/, editor:'Keyboard Shortcut', order:/press order/i, release:/sequence.*wait|wait.*sequence/i, modifier:/modifier last/i },
  'zh-CN': { collapse:'收起侧边栏', expand:'展开侧边栏', settings:'设置', keys:'快捷键', close:'关闭', more:/按命令|搜索命令|搜索快捷键/, editor:'键盘快捷键', order:/按键顺序/, release:/序列.*等待|等待.*序列/, modifier:/最后按修饰键/ },
};
async function run(browser, url, locale, user, body) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale, reducedMotion: 'reduce' });
  const errors = [], writes = [];
  try {
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' }));
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:') ? socket.connectToServer() : socket.close());
    const endpoint = url + '/api/settings';
    const initial = await page.request.get(endpoint);
    assert(initial.ok(), await initial.text());
    const { settings } = await initial.json();
    await page.route(endpoint, route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { settings: {
        ...settings, locale, keybindings: {}, keymap: { version: 1, user, profiles: [], workspaces: [] },
      } } });
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: 'This conflict QA never mutates preferences' } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const l = labels[locale];
    const collapse = button(page, l.collapse), expand = button(page, l.expand);
    const settingsButton = button(page, l.settings);
    const dialog = page.getByRole('dialog', { name: l.settings, exact: true });
    await collapse.waitFor();
    await collapse.focus();
    await body({ page, l, collapse, expand, settingsButton, dialog });
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}
async function checkEditor({ page, l, collapse, settingsButton, dialog }, pattern) {
  await settingsButton.click();
  await button(dialog, l.keys).click();
  await dialog.getByRole('textbox', { name: l.more }).fill('toggleSidebar');
  await dialog.locator('[data-keymap-binding="toggleSidebar"]').click();
  const editor = page.getByRole('dialog', { name: l.editor, exact: true });
  await editor.waitFor();
  const content = await editor.innerText();
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await collapse.focus();
  return { content, matches: pattern.test(content) };
}
async function hoverTooltip(page, target) {
  await paint(page);
  await target.hover();
  const content = await target.getAttribute('data-tooltip-content');
  assert(content);
  // The visual tooltip is decorative (aria-hidden); inspect its actual DOM.
  const popup = page.locator('[role=tooltip]').filter({ hasText: content });
  await popup.waitFor();
  assert.equal(await popup.innerText(), content);
  await page.mouse.move(1050, 290);
  return content;
}
export async function exerciseShortcutConflictTruthfulness(browser, { url }) {
  for (const locale of ['en-US', 'zh-CN']) {
    await run(browser, url, locale, [
      rule('toggleSidebar', 'Alt+J', 500), rule('openSettings', 'Hold:500:Alt+J', 1),
    ], async ({ page, collapse, expand, settingsButton, dialog }) => {
      const label = await hoverTooltip(page, settingsButton);
      const description = (await settingsButton.getAttribute('aria-description')) ?? '';
      await collapse.focus();
      await page.keyboard.down('Alt');
      await paint(page);
      const held = await shown(settingsButton, 'openSettings').count();
      await page.keyboard.down('j');
      await expand.waitFor();
      await pause(600);
      assert.equal(await dialog.count(), 0);
      await page.keyboard.up('j');
      await page.keyboard.up('Alt');
      console.log(locale, 'lower hold actual unreachable, observed presentation', { label, description, held });
      assert.equal(label, labels[locale].settings, 'a totally shadowed Hold binding is advertised');
      assert.doesNotMatch(description, /Alt\+J|Hold|长按/);
      assert.equal(held, 0);
    });

    await run(browser, url, locale, [
      rule('toggleSidebar', 'Alt+J', 1), rule('openSettings', 'Hold:500:Alt+J', 500),
    ], async ({ page, l, collapse, expand, dialog }) => {
      const label = await hoverTooltip(page, collapse);
      const description = (await collapse.getAttribute('aria-description')) ?? '';
      // The prior modifier-last fix makes ordinary dispatch genuinely viable
      // on this mixed chord: preserve rather than globally hide it.
      await collapse.focus();
      await page.keyboard.down('j');
      await page.keyboard.down('Alt');
      await expand.waitFor();
      await page.keyboard.up('Alt');
      await page.keyboard.up('j');
      await expand.click();
      await collapse.focus();
      await page.keyboard.down('Alt');
      await page.keyboard.down('j');
      await dialog.waitFor();
      await page.keyboard.up('j');
      await page.keyboard.up('Alt');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state:'hidden' });
      console.log(locale, 'hold and press-order fallback both reachable', { label, description });
      assert.match(label, l.modifier);
      assert.match(description, l.modifier);
    });

    await run(browser, url, locale, [
      rule('toggleSidebar', 'J+K'), rule('openSettings', 'J'),
    ], async (env) => {
      const { page, l, collapse, expand, dialog } = env;
      const editor = await checkEditor(env, l.order);
      const label = await hoverTooltip(page, collapse);
      const description = (await collapse.getAttribute('aria-description')) ?? '';
      await collapse.focus();
      await page.keyboard.down('j');
      await dialog.waitFor();
      await page.keyboard.down('k');
      await page.keyboard.up('k');
      await page.keyboard.up('j');
      assert(await collapse.isVisible());
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state:'hidden' });
      await collapse.focus();
      await page.keyboard.down('k');
      await page.keyboard.down('j');
      await expand.waitFor();
      await page.keyboard.up('j');
      await page.keyboard.up('k');
      console.log(locale, 'order-specific chord', { label, description, editorWarning:editor.matches });
      assert(editor.matches, 'settings missed simultaneous chord conflict');
      assert.match(label, l.order);
      assert.match(description, l.order);
    });

    await run(browser, url, locale, [
      rule('toggleSidebar', 'Up:F8'), rule('openSettings', 'Seq:F8>>F9'),
    ], async (env) => {
      const { page, l, collapse, expand, dialog } = env;
      const editor = await checkEditor(env, l.release);
      const label = await hoverTooltip(page, collapse);
      const description = (await collapse.getAttribute('aria-description')) ?? '';
      await collapse.focus();
      await page.keyboard.press('F8');
      await pause(1100);
      assert(await collapse.isVisible(), 'short release must not dispatch while sequence pending');
      await page.keyboard.down('F8');
      await shown(collapse, 'toggleSidebar').waitFor();
      const held = await shown(collapse, 'toggleSidebar').innerText();
      await pause(1100);
      await page.keyboard.up('F8');
      await expand.waitFor();
      assert.equal(await dialog.count(), 0);
      console.log(locale, 'release after pending sequence wait', { label, description, held, editorWarning:editor.matches });
      assert(editor.matches, 'settings missed release/sequence timing conflict');
      assert.match(label, l.release);
      assert.match(description, l.release);
      assert.match(held, l.release);
    });
  }
}
