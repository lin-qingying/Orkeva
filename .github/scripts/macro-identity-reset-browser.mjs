import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const name = 'QA same-name macro';
const macros = Array.from({ length: 18 }, (_, i) => ({
  id: 'qa.same.' + String(i + 1).padStart(2, '0') +
    (i === 17 ? '.' + 'long-stable-segment-'.repeat(4) + 'tail18' : ''), name,
  steps: [{ id: 'toggleSidebar', args: { marker: 'fixture-' + (i + 1) } }],
}));
const last = macros.at(-1), first = macros[0];
const keymap = { version: 1, macros, profiles: [], workspaces: [], user: [
  { op: 'bind', binding: { id: 'macro-key.' + first.id, scope: 'global', commandId: 'shortcut.runMacro', combo: 'F6', args: { id: first.id } } },
  { op: 'bind', binding: { id: 'macro-key.' + last.id, scope: 'global', commandId: 'shortcut.runMacro', combo: 'F7', args: { id: last.id } } },
  { op: 'bind', binding: { id: 'toggleSidebar', scope: 'global', commandId: 'toggleSidebar', combo: 'F8' } },
] };
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });

/** Actual production settings and Search Everywhere. All settings data belong
 * to the isolated synthetic server and no macro result is ever activated. */
export async function exerciseMacroIdentityAndReset(browser, { url }, locale = 'en-US', scenario = 'settings') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, {
    locale, viewport: zh ? { width: 392, height: 735 } : { width: 1280, height: 820 }, hasTouch: zh,
  });
  const path = '/api/settings';
  const { settings: original } = await (await page.request.get(url + path)).json();
  const patches = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const seed = await page.request.patch(url + path, { data: { locale, keymap, keybindings: {}, keybindingTapIntervalMs: 1200,
      appearance: { startupBehavior: 'new_task' }, canvas: { executionMode: 'plan_first' } } });
    assert(seed.ok(), await seed.text());
    const seeded = (await seed.json()).settings;
    assert.deepEqual(seeded.keymap.macros, macros, 'same names must remain legal');
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() === 'GET') return route.continue();
      patches.push({ method: request.method(), pathname });
      if (scenario === 'reset' && request.method() === 'POST' && pathname === '/api/settings/reset') return route.continue();
      return route.fulfill({ status: 409, json: { error: 'Unexpected macro QA write blocked; no commands run' } });
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const identityText = id => (zh ? '标识：' : 'ID: ') + id;
    const verifyPaintedText = async (scope, text) => {
      const target = scope.getByText(text, { exact: true });
      await target.waitFor();
      await target.scrollIntoViewIfNeeded();
      const cropped = await target.evaluate(element => {
        const bounds = { left: 0, right: innerWidth, top: 0, bottom: innerHeight };
        for (let owner = element.parentElement; owner && owner !== document.body; owner = owner.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(owner), r = owner.getBoundingClientRect();
          if (/^(auto|scroll|hidden|clip)$/.test(overflowX)) {
            bounds.left = Math.max(bounds.left, r.left); bounds.right = Math.min(bounds.right, r.right);
          }
          if (/^(auto|scroll|hidden|clip)$/.test(overflowY)) {
            bounds.top = Math.max(bounds.top, r.top); bounds.bottom = Math.min(bounds.bottom, r.bottom);
          }
        }
        const range = document.createRange(); range.selectNodeContents(element);
        return [...range.getClientRects()].some(r => r.left < bounds.left - 1 || r.right > bounds.right + 1 ||
          r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1);
      });
      assert.equal(cropped, false, 'macro identity text was clipped: ' + text);
    };
    const verifyPaintedIdentity = (scope, id) => verifyPaintedText(scope, identityText(id));
    if (scenario === 'search' || scenario === 'search-id') {
      const searchName = zh ? '随处搜索' : 'Search Everywhere';
      await btn(page, searchName).click();
      const palette = page.getByRole('dialog', { name: searchName, exact: true });
      const search = palette.getByRole('combobox');
      // Verify the macro catalog has actually arrived before an exact-ID
      // negative result can count as a regression.
      await search.fill(name);
      const options = palette.getByRole('option').filter({ hasText: name });
      await options.first().waitFor();
      if (scenario === 'search') {
        const labels = await options.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')));
        assert(labels.length > 1, 'macro name search did not offer alternatives');
        assert.equal(new Set(labels).size, labels.length, 'same-name macro search options share their accessible name');
        assert(labels.some(label => label.includes(first.id)), 'stable macro ID missing in result name');
        const firstText = await options.first().innerText();
        assert(firstText.includes(first.id), 'stable macro ID missing visibly');
      }
      // Filtering by an ID must find a record beyond the original 16-item cap.
      await search.fill(last.id);
      const empty = palette.getByText(zh ? '无匹配项' : 'No results found', { exact: true });
      const exact = palette.locator('[role="option"][aria-label*="' + last.id + '"]');
      await exact.or(empty).first().waitFor();
      assert.equal(await options.count(), 1, 'exact stable ID beyond first sixteen search results was not found');
      const label = await options.first().getAttribute('aria-label');
      assert(label.includes(last.id) && label.includes(name), label);
      assert((await options.first().innerText()).includes(last.id));
      await verifyPaintedIdentity(options.first(), last.id);
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'hidden' });
    } else {
      const settingsName = zh ? '设置' : 'Settings';
      await btn(page, settingsName).click();
      const dlg = page.getByRole('dialog', { name: settingsName, exact: true });
      if (scenario === 'reset') {
        await btn(dlg, zh ? '存储空间' : 'Storage').click();
        const reset = zh ? '重置应用偏好' : 'Reset preferences';
        await btn(dlg, zh ? '恢复默认偏好' : reset).click();
        const confirmation = page.getByRole('dialog', { name: reset, exact: true });
        const receipt = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings/reset' && r.request().method() === 'POST');
        void receipt.catch(() => {});
        await btn(confirmation, zh ? '恢复默认' : 'Reset').click();
        const result = await receipt;
        assert(result.ok(), await result.text());
        const after = (await result.json()).settings;
        assert.deepEqual({ macroCount: after.keymap.macros?.length ?? 0, tapInterval: after.keybindingTapIntervalMs },
          { macroCount: macros.length, tapInterval: 400 }, 'reset must retain macros and restore tap interval');
        assert.deepEqual(after.keymap.macros, macros, 'reset deleted durable macro definitions');
        assert.deepEqual(after.keymap.user, []);
        assert.equal(after.canvas.executionMode, seeded.canvas.executionMode);
        assert.deepEqual((await (await page.request.get(url + path)).json()).settings.keymap.macros, macros);
        assert.deepEqual(patches, [{ method: 'POST', pathname: '/api/settings/reset' }]);
      } else {
        await btn(dlg, zh ? '快捷键' : 'Keybindings').click();
        if (scenario === 'panel') {
          await btn(dlg, zh ? '更多快捷键操作' : 'More shortcut actions').click();
          const macroLabel = zh ? '命令宏' : 'Command macros';
          await page.getByRole('menuitem', { name: macroLabel, exact: true }).click();
          const panel = page.getByRole('dialog', { name: macroLabel, exact: true });
          const selector = panel.getByRole('combobox', { name: macroLabel, exact: true });
          await selector.waitFor();
          const options = selector.locator('option[value^="qa.same."]');
          assert.equal(await options.count(), macros.length);
          const labels = await options.allTextContents();
          assert.equal(new Set(labels).size, macros.length, 'macro selector options cannot be distinguished');
          assert(labels.every((label, i) => label.includes(macros[i].id)), 'selector omitted stable identity');
          await selector.selectOption(last.id);
          await verifyPaintedIdentity(panel, last.id);
          assert.equal(await panel.getByLabel(zh ? '宏名称' : 'Macro name', { exact: true }).inputValue(), name);
          const stepName = zh ? '有序命令步骤（JSON）' : 'Ordered command steps (JSON)';
          const stepField = panel.getByRole('textbox', { name: stepName, exact: true });
          assert.deepEqual(JSON.parse(await stepField.inputValue()), last.steps);
          // No clicking Run or recording. Verify only exact metadata/selection.
        } else {
          const search = dlg.getByRole('textbox', { name: zh ? /^按命令、快捷键/ : /^Search by command, shortcut/ });
          await search.fill(name);
          const rows = dlg.locator('[data-keymap-command^="shortcut.runMacro:qa.same."]');
          await rows.first().waitFor();
          assert.equal(await rows.count(), macros.length);
          const labels = await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
          assert.equal(new Set(labels).size, macros.length, 'same-name keybinding tree rows share one accessible name');
          const lastRow = dlg.locator('[data-keymap-command="shortcut.runMacro:' + last.id + '"]');
          assert((await lastRow.innerText()).includes(last.id), 'stable ID absent from visible Settings row');
          await verifyPaintedIdentity(lastRow, last.id);
          await search.fill(last.id);
          await lastRow.waitFor();
          assert.equal(await rows.count(), 1);
          const binding = lastRow.locator('[data-keymap-binding="macro-key.' + last.id + '"]');
          await binding.click();
          const editor = page.getByRole('dialog', { name: zh ? '键盘快捷键' : 'Keyboard Shortcut', exact: true });
          await editor.waitFor();
          assert((await editor.innerText()).includes(last.id), 'editor command identity lost');
          await verifyPaintedText(editor, name + ' · ' + identityText(last.id));
          await page.keyboard.press('Escape');
          await editor.waitFor({ state: 'hidden' });
          await search.fill('toggleSidebar');
          const ordinary = dlg.locator('[data-keymap-command="toggleSidebar"]');
          await ordinary.waitFor();
          assert.doesNotMatch(await ordinary.getAttribute('aria-label'), /qa\.same\.|Macro ID|宏 ID/);
        }
      }
    }
    if (scenario !== 'reset') assert.deepEqual(patches, [], 'inspection unexpectedly wrote settings or ran a command');
    assert.deepEqual(errors, []);
    console.log('Macro identity/reset ' + locale + ' ' + scenario + ': exact identity, no macro execution');
  } finally {
    try {
      const response = await page.request.patch(url + path, { data: { locale: original.locale, keymap: original.keymap,
        keybindings: original.keybindings, keybindingTapIntervalMs: original.keybindingTapIntervalMs,
        appearance: original.appearance, canvas: original.canvas, filePickerProvider: original.filePickerProvider, network: original.network } });
      assert(response.ok(), await response.text());
    } finally { await page.close(); }
  }
}
