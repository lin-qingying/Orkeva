import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Hold/reject only mocked settings writes. The saved macro only toggles the local sidebar twice; no tools are run. */
export async function exerciseMacroDraftSaveOwnership(browser, { url }, locale) {
  const zh = locale === 'zh-CN', page = await makeIsolatedPage(browser, url, {
    locale, viewport: zh ? { width: 392, height: 735 } : { width: 1280, height: 820 }, hasTouch: zh,
  });
  const path = '/api/settings', errors = [], forbidden = [], patches = [];
  const pathname = address => new URL(address).pathname;
  const original = (await (await page.request.get(url + path)).json()).settings;
  const existing = ['qa.same.a', 'qa.same.b'].map(id => ({ id, name: 'Same', steps: [{ id: 'toggleSidebar' }, { id: 'toggleSidebar' }] }));
  let settings = { ...original, locale, appearance: { ...original.appearance, startupBehavior: 'new_task' },
    keymap: { version: 1, user: [], profiles: [], workspaces: [], macros: existing } };
  const commands1 = '[{"id":"toggleSidebar"}]', commands2 = '[{"id":"toggleAssistant"}]';
  let held;
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.route(candidate => candidate.origin === url && candidate.pathname.startsWith('/api/'), async route => {
      const req = route.request(), address = pathname(req.url());
      if (address === path && req.method() === 'GET') return route.fulfill({ json: { settings } });
      if (req.method() === 'GET') return route.continue();
      if (address === '/api/workspace/native-picker' && req.method() === 'POST' && req.postDataJSON()?.action === 'capability')
        return route.fulfill({ json: { available: false } });
      if (address !== path || req.method() !== 'PATCH' || !held) {
        forbidden.push([req.method(), address]);
        return route.fulfill({ status: 409, json: { error: 'Unreserved fixture write blocked' } });
      }
      const current = held; held = null;
      const patch = req.postDataJSON(); patches.push(patch); current.seen.resolve(patch);
      const status = await current.reply.promise;
      if (status === 200) settings = { ...settings, ...patch };
      return route.fulfill({ status, json: status === 200 ? { settings } : { error: 'synthetic rejected save' } });
    });
    const settingsTitle = zh ? '设置' : 'Settings', panelTitle = zh ? '命令宏' : 'Command macros';
    await page.goto(url, { waitUntil: 'domcontentloaded' }); await button(page, settingsTitle).click();
    const dlg = page.getByRole('dialog', { name: settingsTitle, exact: true });
    await button(dlg, zh ? '快捷键' : 'Keybindings').click();
    await button(dlg, zh ? '更多快捷键操作' : 'More shortcut actions').click();
    await page.getByRole('menuitem', { name: panelTitle, exact: true }).click();
    const panel = page.getByRole('dialog', { name: panelTitle, exact: true });
    const select = panel.getByRole('combobox', { name: panelTitle, exact: true });
    const name = panel.getByLabel(zh ? '宏名称' : 'Macro name', { exact: true });
    const steps = panel.getByRole('textbox', { name: zh ? '有序命令步骤（JSON）' : 'Ordered command steps (JSON)', exact: true });
    const save = button(panel, zh ? '保存' : 'Save');
    const begin = async () => {
      const ticket = held = { seen: deferred(), reply: deferred() };
      const seen = page.waitForRequest(r => pathname(r.url()) === path && r.method() === 'PATCH');
      await save.click(); await seen; const patch = await ticket.seen.promise;
      return { patch, release: async status => {
        const receipt = page.waitForResponse(r => pathname(r.url()) === path && r.request().method() === 'PATCH');
        ticket.reply.resolve(status); await receipt; await painted(page);
      } };
    };
    const fresh = patch => patch.keymap.macros.filter(m => !existing.some(other => other.id === m.id));
    const selection = () => steps.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]);
    await name.fill('First version'); await steps.fill(commands1);
    const first = await begin();
    const busy = [await save.getAttribute('aria-busy'), await save.getAttribute('aria-disabled')];
    const [one] = fresh(first.patch); assert(one && fresh(first.patch).length === 1);
    assert.deepEqual(one.steps, JSON.parse(commands1)); assert.equal(one.name, 'First version');
    // A native keyboard activation while busy is also ignored; actual count is checked below.
    await save.focus(); await page.keyboard.press('Enter');
    await name.fill('My newer draft'); await steps.fill(commands2);
    await steps.press('Home'); await steps.press('Shift+ArrowRight');
    assert.deepEqual(await selection(), [true, 0, 1]);
    await first.release(200);
    assert.deepEqual([await name.inputValue(), await steps.inputValue(), await selection()],
      ['My newer draft', commands2, [true, 0, 1]], 'earlier acknowledgement overwrote later edits/selection');
    assert.deepEqual(busy, ['true', 'true'], 'the pending save is not exposed to assistive technology');
    assert.equal(await select.inputValue(), one.id);
    assert.match(await panel.getByRole('status').innerText(), zh ? /尚未保存/ : /current edits are not saved/i);
    assert.equal(patches.length, 1);
    const retry = await begin(); assert.deepEqual(fresh(retry.patch), [{ id: one.id, name: 'My newer draft', steps: JSON.parse(commands2) }]);
    await retry.release(503); await panel.getByRole('alert').waitFor();
    assert.equal(await steps.inputValue(), commands2); assert.equal(await name.inputValue(), 'My newer draft');
    const accepted = await begin(); assert.deepEqual(fresh(accepted.patch), fresh(retry.patch)); await accepted.release(200);
    assert.match(await panel.getByRole('status').innerText(), zh ? /已保存命令宏/ : /Macro saved/);
    assert.equal(fresh(settings).length, 1);
    // A→B→A is a different editor visit even though its ID is again identical.
    await select.selectOption(existing[0].id); await name.fill('Earlier A'); const a = await begin();
    await select.selectOption(existing[1].id); await select.selectOption(existing[0].id);
    await name.fill('Independent A visit draft'); await name.press('Home'); await name.press('Shift+ArrowRight');
    await a.release(200); assert.equal(await name.inputValue(), 'Independent A visit draft');
    assert.deepEqual(await name.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]), [true, 0, 1]);
    assert.equal(await panel.getByRole('status').count(), 0); assert.equal(await panel.getByRole('alert').count(), 0);
    const stale = await begin(); await select.selectOption(existing[1].id); await name.fill('Independent B draft');
    await stale.release(503); assert.equal(await select.inputValue(), existing[1].id);
    assert.equal(await name.inputValue(), 'Independent B draft'); assert.equal(await panel.getByRole('alert').count(), 0);
    assert.equal(await panel.getByRole('status').count(), 0);
    // Running the selected *saved* macro leaves its unsaved editor draft alone.
    // Its only two steps are local, reversible sidebar toggles. Require the live
    // region's entire localized result, including the identity of the command.
    await button(panel, zh ? '运行已保存的宏' : 'Run saved macro').click();
    const expectedStatus = 'Same · ' + (zh ? '标识：qa.same.b · 已完成' : 'ID: qa.same.b · Completed');
    assert.equal(await panel.getByRole('status').innerText(), expectedStatus);
    assert.equal(await name.inputValue(), 'Independent B draft');
    assert.equal(patches.length, 5); assert.deepEqual(forbidden, []); assert.deepEqual(errors, []);
    console.log('Macro draft save ' + locale + ': newest input/caret, ABA and rejected obsolete saves isolated, stable ID on retry; five explicit mocked saves');
  } finally { await page.close(); }
}
