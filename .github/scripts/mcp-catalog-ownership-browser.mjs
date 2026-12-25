import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const meter = { id: 'qa-meter', name: 'Meter', command: 'synthetic-never-start-meter', args: [], env: {}, enabled: true };
const snapshot = (status, name) => ({
  tools: name ? [{ name, category: 'mcp', permission: 'execute', description: 'Synthetic fixture', descriptionZh: '合成夹具', source: 'mcp', serverName: 'Meter' }] : [],
  mcpServers: [{ id: meter.id, name: meter.name, enabled: true, status, toolCount: name ? 1 : 0, tools: name ? [name] : [] }],
});
const empty = { tools: [], mcpServers: [] };

function requests() {
  const items = [], awaiting = new Map();
  return {
    items,
    async capture(route) {
      const request = { request: route.request(), release: Promise.withResolvers(), settled: Promise.withResolvers() };
      items.push(request); awaiting.get(items.length - 1)?.resolve(request);
      try {
        const receipt = await request.release.promise;
        await route.fulfill(receipt);
        request.settled.resolve();
      } catch (error) { request.settled.resolve(); throw error; }
    },
    async at(index) {
      if (items[index]) return items[index];
      const waiting = awaiting.get(index) ?? Promise.withResolvers();
      awaiting.set(index, waiting);
      let deadline;
      try {
        return await Promise.race([waiting.promise, new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Expected synthetic request did not arrive: ' + index)), 10000);
        })]);
      } finally { clearTimeout(deadline); }
    },
    releaseAll() {
      for (const item of items) item.release.resolve({ status: 409, json: { error: 'Fixture cleanup' } });
    },
  };
}

export async function exerciseMcpCatalogOwnership(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  for (const configured of [false, true]) {
    const page = await makeIsolatedPage(browser, url, { locale, viewport: zh ? { width: 392, height: 760 } : { width: 1280, height: 820 }, hasTouch: zh });
    const { settings } = await (await page.request.get(url + '/api/settings')).json();
    assert.deepEqual(settings.mcpServers, [], 'Never use actual external MCP configuration');
    let servers = configured ? [meter] : [];
    const reads = requests(), reconnects = requests(), patches = requests(), denied = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/ws', () => {});
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'GET') {
        if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, mcpServers: servers,
          appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } } });
        if (path === '/api/tools') return reads.capture(route);
        return route.continue();
      }
      if (configured && req.method() === 'POST' && path === '/api/tools/mcp/reload') return reconnects.capture(route);
      if (configured && req.method() === 'PATCH' && path === '/api/settings') return patches.capture(route);
      denied.push([req.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'Synthetic fixture forbids all real mutations, MCP and tool operations' } });
    });
    const activate = control => zh ? control.tap() : control.click();
    const dialog = page.getByRole('dialog', { name: zh ? '设置' : 'Settings', exact: true });
    const mcp = button(dialog, zh ? '工具与 MCP' : 'Tools & MCP');
    const general = button(dialog, zh ? '通用与外观' : 'General & Appearance');
    const catalog = dialog.getByRole('region', { name: zh ? '工程工具列表' : 'Engineering tool catalog', exact: true });
    const retry = button(catalog, zh ? '重试工具列表' : 'Retry tool catalog');
    const reconnect = button(dialog, zh ? '重新连接' : 'Reconnect');
    const row = dialog.getByRole('group', { name: 'Meter', exact: true });
    const title = n => dialog.getByText(zh ? `可用工程工具集（${n} 个已就绪）` : `Available Engineering Tools (${n} ready)`, { exact: true });
    const unknownTitle = dialog.getByText(zh ? '可用工程工具集' : 'Available Engineering Tools', { exact: true });
    const loading = catalog.getByRole('status').filter({ hasText: zh ? '正在加载工具列表' : 'Loading tool catalog' });
    const refreshing = catalog.getByRole('status').filter({ hasText: zh ? '正在刷新工具列表' : 'Refreshing tool catalog' });
    const alert = catalog.getByRole('alert');
    const tool = name => catalog.getByText(name, { exact: true });
    const badge = (what) => row.getByText(what === 'connected'
      ? (zh ? '已连接 · 1 工具' : 'Connected · 1 tools')
      : what === 'unknown' ? (zh ? '状态未确认' : 'Status unknown')
      : what === 'disabled' ? (zh ? '已停用' : 'Disabled')
      : (zh ? '未连接' : 'Disconnected'), { exact: true });
    const successNotice = page.getByText(zh ? 'MCP 服务已同步（0 个在线）' : 'MCP synced (0 connected)', { exact: true });
    const readErrorText = zh ? '无法加载工具列表。' : 'Could not load the tool catalog.';
    const reconnectErrorText = zh ? '无法确认 MCP 重新连接结果。' : 'Could not confirm the MCP reconnect.';
    const keptText = zh ? '已保留上次确认的工具和状态。' : 'Showing the last confirmed tools and status.';
    const heldError = { status: 503, json: { error: 'Synthetic failure, not public feedback' } };
    async function resolve(item, receipt) {
      const received = page.waitForResponse(response => response.request() === item.request);
      item.release.resolve(receipt);
      const response = await received;
      assert.equal(response.status(), receipt.status ?? 200);
      await response.finished();
      await item.settled.promise;
      await paint(page);
    }
    async function leaveAndOpen() { await activate(general); await catalog.waitFor({ state: 'hidden' }); await activate(mcp); await catalog.waitFor(); }
    async function expectConnected(name) {
      await badge('connected').waitFor();
      await title(1).waitFor();
      await tool(name).waitFor();
    }
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await activate(button(page, zh ? '设置' : 'Settings'));
      await activate(mcp);
      const initial = await reads.at(0);
      await loading.waitFor();
      await unknownTitle.waitFor();
      assert.equal(await title(0).count(), 0, 'unknown catalog presented as confirmed empty');
      if (!configured) {
        assert.equal(await reconnect.count(), 0, 'no MCP service to reconnect');
        await resolve(initial, heldError);
        await alert.filter({ hasText: readErrorText }).waitFor();
        assert.equal(await title(0).count(), 0, 'failed initial GET presented as empty');
        await activate(retry);
        const retried = await reads.at(1);
        await loading.waitFor();
        assert.equal(await retry.count(), 0);
        await resolve(retried, { json: empty });
        await title(0).waitFor(); assert.equal(await alert.count(), 0);
        await leaveAndOpen();
        const refreshingRead = await reads.at(2);
        await refreshing.waitFor(); await title(0).waitFor();
        await resolve(refreshingRead, heldError);
        await alert.filter({ hasText: keptText }).waitFor();
        await title(0).waitFor();
        await activate(retry);
        const recovered = await reads.at(3);
        await resolve(recovered, { json: empty });
        await title(0).waitFor(); assert.equal(await alert.count(), 0);
        assert.equal(reconnects.items.length, 0, 'Retry is GET only, never a real reconnect');
        assert.equal(reads.items.length, 4);
      } else {
        await badge('unknown').waitFor();
        await activate(reconnect);
        const firstReconnect = await reconnects.at(0);
        assert(await reconnect.isDisabled(), 'reconnect is single-flight');
        await resolve(firstReconnect, { json: snapshot('connected', 'fresh-meter') });
        await expectConnected('fresh-meter');
        await resolve(initial, { json: snapshot('disconnected') });
        await expectConnected('fresh-meter');
        assert.equal(await alert.count(), 0, 'late initial GET overwrote reconnect');
        assert.equal(await badge('disconnected').count(), 0);

        await activate(reconnect);
        const failingReconnect = await reconnects.at(1);
        await resolve(failingReconnect, heldError);
        await alert.filter({ hasText: reconnectErrorText }).waitFor();
        await alert.filter({ hasText: keptText }).waitFor();
        await expectConnected('fresh-meter');
        await activate(retry);
        const authoritative = await reads.at(1);
        await refreshing.waitFor(); await expectConnected('fresh-meter');
        await resolve(authoritative, { json: snapshot('disconnected') });
        await title(0).waitFor(); await badge('disconnected').waitFor();
        assert.equal(await tool('fresh-meter').count(), 0);
        assert.equal(reconnects.items.length, 2, 'GET retry has no reconnect side effect');

        await leaveAndOpen();
        const obsoleteRead = await reads.at(2);
        await activate(reconnect);
        const newerReconnect = await reconnects.at(2);
        await resolve(newerReconnect, { json: snapshot('connected', 'newer-meter') });
        await expectConnected('newer-meter');
        await resolve(obsoleteRead, heldError);
        await expectConnected('newer-meter');
        assert.equal(await alert.count(), 0, 'late failing read overwrote a confirmed reconnect');

        await leaveAndOpen();
        const retiredRead = await reads.at(3);
        await leaveAndOpen();
        const currentRead = await reads.at(4);
        await resolve(currentRead, { json: snapshot('connected', 'current-meter') });
        await expectConnected('current-meter');
        await resolve(retiredRead, { json: snapshot('disconnected') });
        await expectConnected('current-meter');
        assert.equal(await alert.count(), 0);

        // A POST already authorized by a prior view remains one real operation.
        // A new view may refresh after it settles, but may not send another POST
        // or incorrectly report the older view's success as its own.
        assert.equal(await successNotice.count(), 0, 'no prior success with zero connected servers');
        await activate(reconnect);
        const priorMountReconnect = await reconnects.at(3);
        const oldReads = reads.items.length;
        await leaveAndOpen();
        assert(await reconnect.isDisabled());
        assert.equal(reads.items.length, oldReads, 'read during reconnect must wait for its receipt');
        assert.equal(reconnects.items.length, 4);
        await resolve(priorMountReconnect, { json: snapshot('disconnected') });
        const afterReconnect = await reads.at(5);
        await title(0).waitFor(); await badge('disconnected').waitFor();
        assert.equal(await successNotice.count(), 0, 'retired view announced its own distinct success');
        await resolve(afterReconnect, { json: snapshot('connected', 'later-meter') });
        await expectConnected('later-meter');
        assert.equal(await successNotice.count(), 0, 'retired view announced a later success');
        assert.equal(reconnects.items.length, 4);

        // A real configuration toggle acknowledges before the existing
        // follow-up read. It may legitimately replace the last runtime data.
        const toggle = row.getByRole('switch');
        await activate(toggle);
        const patch = await patches.at(0);
        assert.deepEqual(patch.request.postDataJSON(), { mcpServers: [{ ...meter, enabled: false }] });
        servers = [{ ...meter, enabled: false }];
        await resolve(patch, { json: { settings: { ...settings, locale, mcpServers: servers } } });
        const afterConfig = await reads.at(6);
        await resolve(afterConfig, { json: { tools: [], mcpServers: [{ ...snapshot('disconnected').mcpServers[0], enabled: false }] } });
        await title(0).waitFor(); await badge('disabled').waitFor();
        assert.equal(await tool('later-meter').count(), 0);
        assert.equal(reconnects.items.length, 4);
        assert.equal(reads.items.length, 7);
        assert.equal(patches.items.length, 1);
      }
      assert.deepEqual(denied, []);
      assert.deepEqual(errors, []);
      console.log('MCP catalog ownership', locale, JSON.stringify({ configured, reads: reads.items.length, reconnects: reconnects.items.length,
        interceptedSettings: patches.items.length, denied: denied.length, errorCount: errors.length }));
    } finally {
      reads.releaseAll(); reconnects.releaseAll(); patches.releaseAll();
      await page.close();
    }
  }
}
