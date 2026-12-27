import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseMcpRemovalTargets(browser, { url }, { legacy = false } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1050, height: 700 } });
  const errors = [], writes = [], unexpected = [];
  const holds = new Set();
  page.on('pageerror', error => errors.push(error.message));
  try {
    const endpoint = url + '/api/settings';
    const initial = await page.request.get(endpoint);
    assert(initial.ok(), await initial.text());
    const { settings } = await initial.json();
    assert.deepEqual(settings.mcpServers, [], 'The test never opens actual MCP configuration');
    const fixtures = ['Alpine', 'Beach', 'Creek'].map((name, index) => ({
      id: 'qa-mcp-target-' + index, name, command: 'synthetic-unused-mcp-command-' + index,
      args: [], env: {}, enabled: false,
    }));
    let servers = [...fixtures];
    let next;
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
      const req = route.request(), pathname = new URL(req.url()).pathname;
      if (req.method() === 'GET') {
        if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
          appearance: { ...settings.appearance, reduceMotion: true }, mcpServers: servers } } });
        if (pathname === '/api/tools') return route.fulfill({ json: { tools: [], mcpServers: [] } });
        return route.continue();
      }
      if (req.method() !== 'PATCH' || pathname !== '/api/settings' || !next) {
        unexpected.push([req.method(), pathname]);
        return route.fulfill({ status: 409, json: { error: 'Never start any MCP service or change real settings' } });
      }
      const phase = next;
      next = undefined;
      const body = req.postDataJSON();
      writes.push(body);
      phase.arrived.resolve(body);
      const status = await phase.release.promise;
      holds.delete(phase);
      if (status !== 200) return route.fulfill({ status, json: { error: 'Synthetic MCP removal was rejected' } });
      servers = body.mcpServers;
      return route.fulfill({ status, json: { settings: { ...settings, mcpServers: servers } } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const settingsDialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settingsDialog, 'Tools & MCP').click();
    const oldName = 'Remove this MCP server';
    const remove = name => button(settingsDialog, 'Remove MCP server: ' + name);
    const reject = settingsDialog.getByRole('alert').filter({ hasText: /^Could not remove the MCP server\. Try again\.$/ });
    const start = async (trigger, expected, key = 'Enter') => {
      assert(!next);
      const held = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      next = held;
      holds.add(held);
      const response = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'PATCH');
      if (key === null) await trigger.click();
      else {
        await trigger.focus();
        if (key === 'held-enter') await page.keyboard.down('Enter');
        else await page.keyboard.press(key);
      }
      assert.deepEqual(await held.arrived.promise, { mcpServers: expected });
      return async status => {
        held.release.resolve(status);
        assert.equal((await response).status(), status);
        await paint(page);
      };
    };
    const [a, b, c] = fixtures;
    if (legacy) {
      const same = button(settingsDialog, oldName);
      assert.equal(await same.count(), 3);
      for (const old of await same.all()) assert((await old.ariaSnapshot()).includes('button "' + oldName + '"'));
      const pending = await start(same.nth(1), [a, c], 'Space');
      await pending(200);
      await settingsDialog.getByText(b.name, { exact: true }).waitFor({ state: 'hidden' });
      const initialFocus = await page.evaluate(() => ({
        inMcpControl: Boolean(document.activeElement?.closest('[role=dialog]') && document.activeElement?.tagName === 'BUTTON'),
        name: document.activeElement?.getAttribute('aria-label'), role: document.activeElement?.getAttribute('role'),
        text: document.activeElement?.textContent?.trim().slice(0, 40),
      }));
      assert(!initialFocus.inMcpControl, JSON.stringify(initialFocus));
      await page.keyboard.press('Tab');
      await focused(page, button(settingsDialog, 'General & Appearance'));
      assert.deepEqual(unexpected, []);
      console.log('Old exact Chromium: three MCP trash icons share one AX label; real Space on middle row works (mock) but focus resets outside matching controls and Tab restarts Settings navigation.');
      return;
    }

    for (const server of fixtures) {
      const trigger = remove(server.name);
      assert.equal(await trigger.count(), 1);
      assert((await trigger.ariaSnapshot()).includes('button "Remove MCP server: ' + server.name + '"'));
      assert.equal(await trigger.getAttribute('data-tooltip-content'), oldName);
    }
    const shortTooltip = page.locator('[role=tooltip]').filter({ hasText: /^Remove this MCP server$/ });
    await remove(fixtures[0].name).hover();
    await shortTooltip.waitFor();
    await page.mouse.move(4, 4);
    await shortTooltip.waitFor({ state: 'hidden' });
    const middle = remove(b.name);
    const original = await middle.elementHandle();
    const pending = await start(middle, [a, c], 'held-enter');
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, original));
    assert.equal(await middle.getAttribute('aria-disabled'), 'true');
    await page.keyboard.down('Enter');
    await paint(page);
    assert.equal(writes.length, 1, 'pending action was submitted again');
    await pending(200);
    await middle.waitFor({ state: 'hidden' });
    const nextRow = remove(c.name);
    const survivor = settingsDialog.getByRole('group', { name: c.name, exact: true });
    await focused(page, survivor);
    assert((await hitSamples(survivor)).center, 'success transferred focus to a clipped row');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await paint(page);
    assert.equal(writes.length, 1, 'a held Enter removed the next row');
    await original.dispose();

    for (const status of [422, 503]) {
      const current = await nextRow.elementHandle();
      const rejection = await start(nextRow, [a], 'Enter');
      await rejection(status);
      await reject.waitFor();
      assert(await page.evaluate(node => node.isConnected && document.activeElement === node, current));
      assert((await hitSamples(nextRow)).center);
      await current.dispose();
    }
    const newerField = settingsDialog.getByRole('textbox', { name: 'Server name', exact: true });
    const active = await newerField.elementHandle();
    const fromLast = await start(nextRow, [a], null);
    await newerField.click(); // Other destructive actions are disabled while the first removal is pending.
    await focused(page, newerField);
    await fromLast(200);
    await nextRow.waitFor({ state: 'hidden' });
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, active),
      'a successful late removal stole deliberate newer in-section focus');
    await active.dispose();

    const leaveFocus = remove(a.name);
    const onlyRow = await start(leaveFocus, [], 'Enter');
    await onlyRow(200);
    await leaveFocus.waitFor({ state: 'hidden' });
    const fallback = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      const accessibleName = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
        .map(id => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '').join(' ')
        || el.getAttribute('aria-label') || el.closest('form')?.getAttribute('aria-label');
      const box = el.getBoundingClientRect();
      return { label: accessibleName, visible: box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0 };
    });
    assert(fallback?.visible && /Configured MCP Servers|Add External MCP Server/.test(fallback.label ?? ''),
      'last removal did not move focus to a visible named MCP list/form: ' + JSON.stringify(fallback));
    assert.deepEqual(writes.map(body => body.mcpServers.map(server => server.id)), [[a.id, c.id], [a.id], [a.id], [a.id], []]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    const real = await page.request.get(endpoint);
    assert.deepEqual((await real.json()).settings.mcpServers, []);
    console.log('MCP removal: distinct AX names and short hover, exact deferred success/failure targets and focus, last-row named fallback and no service execution or real settings writes.');
  } finally {
    for (const hold of holds) hold.release.resolve(422);
    await page.close();
  }
}
