import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const wait = async (predicate, description) => {
  const deadline = Date.now() + 10000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert(predicate(), description);
};
const input = {
  'en-US': { settings: 'Settings', shortcuts: 'Keybindings', search: /^Search by command, shortcut/,
    unbind: 'Unbind', retry: /^Retry save:/, failed: 'Settings could not be saved. Check the connection and retry.',
    a: 'Open settings', b: 'Toggle sidebar' },
  'zh-CN': { settings: '设置', shortcuts: '快捷键', search: /^按命令、快捷键/,
    unbind: '解绑', retry: /^重试保存：/, failed: '保存未成功。请检查连接后重试。',
    a: '打开设置', b: '切换侧边栏' },
};
export async function exerciseKeymapSettingsIntent(browser, { url }, { legacy = false, retiredEditorLegacy = false } = {}) {
  for (const locale of Object.keys(input)) {
    const zh = locale === 'zh-CN', labels = input[locale];
    const page = await browser.newPage({ viewport: { width: zh ? 392 : 1280, height: 820 }, locale, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    let release;
    let firstReceipt = new Promise(resolve => { release = resolve; });
    try {
      page.on('pageerror', error => errors.push(error.message));
      const address = url + '/api/settings';
      const initial = await page.request.get(address);
      assert(initial.ok(), await initial.text());
      let { settings: current } = await initial.json();
      current = { ...current, locale, keybindings: {}, keymap: { version: 1, user: [], profiles: [], workspaces: [] } };
      const writes = [];
      await page.context().route('**/*', route => {
        const target = new URL(route.request().url());
        if (target.origin !== url) return route.abort('blockedbyclient');
        if (target.pathname.startsWith('/api/') && route.request().method() !== 'GET') return route.abort('blockedbyclient');
        return route.continue();
      });
      await page.context().routeWebSocket('**/*', socket => socket.close());
      await page.route(address, async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { settings: current } });
        assert.equal(route.request().method(), 'PATCH');
        const body = route.request().postDataJSON();
        writes.push(body);
        if (writes.length === 1) {
          await firstReceipt;
          return route.fulfill({ status: 503, json: { error: 'synthetic write rejected' } });
        }
        current = { ...current, ...body };
        return route.fulfill({ json: { settings: current } });
      });
      const settings = page.getByRole('dialog', { name: labels.settings, exact: true });
      const search = settings.getByRole('textbox', { name: labels.search });
      const open = async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await button(page, labels.settings).click();
        await button(settings, labels.shortcuts).click();
      };
      const row = id => settings.locator('[data-keymap-command="' + id + '"]');
      const find = async id => { await search.fill(id); await row(id).waitFor(); };
      const unbind = async id => {
        await find(id);
        // Real pointer right-click on the visible command row follows the
        // same shared menu as the overflow icon (including touch-width UI).
        await row(id).click({ button: 'right' });
        await page.getByRole('menuitem', { name: labels.unbind, exact: true }).click();
      };
      await open();
      await unbind('openSettings');
      await wait(() => writes.length === 1, 'first PATCH is actually in flight');
      await unbind('toggleSidebar');
      await frame(page);
      assert.equal(writes.length, 1, 'second action must join the shared transport queue');
      release();
      await wait(() => writes.length === 2, 'second distinct request did not dispatch');
      const ids = patch => patch.keymap.user.filter(p => p.op === 'disable').map(p => p.id).sort();
      assert.deepEqual(ids(writes[0]), ['openSettings']);
      if (legacy) {
        assert.deepEqual(ids(writes[1]), ['openSettings', 'toggleSidebar']);
        await open();
        await find('openSettings');
        assert.equal(await row('openSettings').locator('kbd').count(), 0);
        await find('toggleSidebar');
        assert.equal(await row('toggleSidebar').locator('kbd').count(), 0);
        console.log(locale + ' R56 RED: rejected A returned inside accepted B; reload unbound both');
        continue;
      }
      assert.deepEqual(ids(writes[1]), ['toggleSidebar'], 'rejected A resurrected in the unrelated B write');
      await settings.getByRole('status').filter({ hasText: labels.failed }).waitFor();
      await find('openSettings');
      assert(await row('openSettings').locator('kbd').count() > 0, 'rejected A did not restore its previous binding');
      await find('toggleSidebar');
      assert.equal(await row('toggleSidebar').locator('kbd').count(), 0);
      await settings.getByRole('button', { name: labels.retry }).click();
      await wait(() => writes.length === 3, 'explicit retry did not dispatch the original operation');
      assert.deepEqual(ids(writes[2]), ['openSettings', 'toggleSidebar']);
      await settings.getByRole('button', { name: labels.retry }).waitFor({ state: 'hidden' });
      await open();
      await find('openSettings');
      assert.equal(await row('openSettings').locator('kbd').count(), 0);
      await find('toggleSidebar');
      assert.equal(await row('toggleSidebar').locator('kbd').count(), 0);
      assert.equal(writes.length, 3);
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: rejected A restored, B writes only B; explicit retry writes A+B, reload confirmed');

      // The same queue must not silently retarget edits made on a provisional
      // active profile to whichever profile remains after a rejected selection.
      current = { ...current, keymap: { version: 1, user: [], workspaces: [], activeProfileId: 'p1',
        profiles: [{ id: 'p1', name: 'Fixture One', patches: [] }, { id: 'p2', name: 'Fixture Two', patches: [] }] } };
      writes.length = 0;
      firstReceipt = new Promise(resolve => { release = resolve; });
      await open();
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture One/ }).click();
      await page.getByRole('menuitemradio', { name: 'Fixture Two', exact: true }).click();
      await wait(() => writes.length === 1, 'profile selection is actually in flight');
      assert.equal(writes[0].keymap.activeProfileId, 'p2');
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture Two/ }).waitFor();
      await unbind('toggleSidebar');
      release();
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture One/ }).waitFor();
      const failures = settings.getByRole('status').filter({ hasText: labels.failed });
      await failures.nth(1).waitFor();
      assert.equal(await failures.count(), 2, 'both rejected intentions must have independent feedback');
      assert.equal(writes.length, 1, 'a B-profile edit escaped to the old A profile');
      assert.deepEqual(current.keymap.profiles.map(p => p.patches), [[], []]);
      await settings.getByRole('button', { name: labels.retry }).first().click();
      await wait(() => writes.length === 2, 'explicit profile retry did not dispatch');
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture Two/ }).waitFor();
      await failures.nth(1).waitFor({ state: 'hidden' });
      await settings.getByRole('button', { name: labels.retry }).click();
      await wait(() => writes.length === 3, 'explicit B profile edit retry did not dispatch');
      assert.deepEqual(writes[2].keymap.profiles[0].patches, []);
      assert.deepEqual(writes[2].keymap.profiles[1].patches, [{ op: 'disable', id: 'toggleSidebar' }]);
      await settings.getByRole('button', { name: labels.retry }).waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: rejected profile switch never redirects queued edit, independent retries save exact target');

      // The dialog owns a distinct submitted draft. If its provisional scope
      // disappears while queued, the dialog necessarily retires; its exact
      // draft must remain independently retryable instead of disappearing.
      current = { ...current, keymap: { version: 1, user: [], workspaces: [], activeProfileId: 'p1',
        profiles: [{ id: 'p1', name: 'Fixture One', patches: [] }, { id: 'p2', name: 'Fixture Two', patches: [] }] } };
      writes.length = 0;
      firstReceipt = new Promise(resolve => { release = resolve; });
      await open();
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture One/ }).click();
      await page.getByRole('menuitemradio', { name: 'Fixture Two', exact: true }).click();
      await wait(() => writes.length === 1, 'second profile selection is actually in flight');
      await find('toggleSidebar');
      await row('toggleSidebar').locator('[data-keymap-binding="toggleSidebar"]').click();
      const editor = page.getByRole('dialog', { name: zh ? '键盘快捷键' : 'Keyboard Shortcut', exact: true });
      await button(editor, zh ? '高级' : 'Advanced').click();
      await editor.getByRole('textbox', { name: zh ? '快捷键表达式' : 'Shortcut expression', exact: true }).fill('F17');
      await button(editor, zh ? '确定' : 'OK').click();
      await button(editor, zh ? '保存中' : 'Saving…').waitFor();
      release();
      await editor.waitFor({ state: 'hidden' });
      await settings.getByRole('button', { name: /^(?:Active shortcut scheme: |当前快捷键方案：)Fixture One/ }).waitFor();
      if (retiredEditorLegacy) {
        await failures.first().waitFor();
        await frame(page);
        assert.equal(writes.length, 1);
        assert.equal(await failures.count(), 1, 'legacy retired editor no longer reproduces lost submitted draft');
        console.log(locale + ' R61 RED: retired F17 editor disappears; only profile selection has independent retry, no wrong-profile PATCH');
        continue;
      }
      await failures.nth(1).waitFor();
      assert.equal(writes.length, 1, 'submitted editor intent was misrouted to old profile');
      const retries = settings.getByRole('button', { name: labels.retry });
      assert.equal(await retries.count(), 2, 'retired editor lost its independently retryable submitted draft');
      await retries.first().click();
      await wait(() => writes.length === 2, 'profile retry did not dispatch');
      await failures.nth(1).waitFor({ state: 'hidden' });
      await retries.click();
      await wait(() => writes.length === 3, 'retired editor draft retry did not dispatch');
      assert.deepEqual(writes[2].keymap.profiles[0].patches, []);
      assert.equal(writes[2].keymap.profiles[1].patches[0]?.binding?.combo, 'F17');
      await retries.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      console.log(locale + ' GREEN: retired provisional-profile editor preserves exact F17 submitted draft and scope-specific retry');
    } finally { release(); await page.close(); }
  }
}
