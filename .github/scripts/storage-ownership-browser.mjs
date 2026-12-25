import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
function snapshot(cache, logs, other = true) {
  const tasks = other ? 50 : 0, checkpoints = other ? 9 : 0, configuration = other ? 20 : 0;
  return { rootPath: '/synthetic-storage', scannedAt: Date.now(), totalBytes: tasks + checkpoints + configuration + cache + logs, categories: [
    { id: 'tasks_data', path: '/synthetic-storage', bytes: tasks, fileCount: tasks ? 1 : 0, cleanable: false },
    { id: 'cache', path: '/synthetic-storage/cache', bytes: cache, fileCount: cache ? 1 : 0, cleanable: true },
    // Even if an older service advertises it, this is never a UI cleanup target.
    { id: 'checkpoints', path: '/synthetic-storage/checkpoints', bytes: checkpoints, fileCount: checkpoints ? 1 : 0, cleanable: true },
    { id: 'logs', path: '/synthetic-storage/logs', bytes: logs, fileCount: logs ? 1 : 0, cleanable: true },
    { id: 'config', path: '/synthetic-storage', bytes: configuration, fileCount: configuration ? 1 : 0, cleanable: false },
  ] };
}
function requests() {
  const items = [], waiting = new Map();
  return {
    items,
    async capture(route) {
      const request = { request: route.request(), reply: Promise.withResolvers() };
      const index = items.push(request) - 1;
      waiting.get(index)?.resolve(request);
      return route.fulfill(await request.reply.promise);
    },
    async at(index) {
      if (items[index]) return items[index];
      const waiter = waiting.get(index) ?? Promise.withResolvers(); waiting.set(index, waiter);
      let timer;
      try {
        return await Promise.race([waiter.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Expected intercepted storage request ' + index)), 10000);
        })]);
      } finally { clearTimeout(timer); }
    },
    releaseAll() { for (const item of items) item.reply.resolve({ status: 409, json: { error: 'Synthetic fixture cleanup' } }); },
  };
}

export async function exerciseStorageOwnership(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: zh ? { width: 392, height: 760 } : { width: 1280, height: 820 }, hasTouch: zh });
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  assert.deepEqual(settings.mcpServers, [], 'This fixture must not use real MCP or external setup');
  const reads = requests(), cleans = requests(), opens = requests(), denied = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws', () => {});
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } } });
      if (path === '/api/storage/overview') return reads.capture(route);
      return route.continue();
    }
    if (req.method() === 'POST' && ['/api/storage/clean/cache', '/api/storage/clean/logs'].includes(path)) return cleans.capture(route);
    if (req.method() === 'POST' && path === '/api/storage/open-folder') return opens.capture(route);
    denied.push([req.method(), path]);
    return route.fulfill({ status: 409, json: { error: 'Fixture blocks every actual mutation, folder launch, cleanup or tool operation' } });
  });
  const activate = control => zh ? control.tap() : control.click();
  const dialog = page.getByRole('dialog', { name: zh ? '设置' : 'Settings', exact: true });
  const section = button(dialog, zh ? '存储空间' : 'Storage');
  const general = button(dialog, zh ? '通用与外观' : 'General & Appearance');
  const regionName = zh ? '本机已占用空间' : 'Local disk usage';
  const region = dialog.getByRole('region', { name: regionName, exact: true });
  const total = region.getByText(regionName, { exact: true }).locator('..');
  const value = value => total.getByText(value, { exact: true });
  const rescan = button(region, zh ? '重新扫描' : 'Rescan');
  const retry = button(region, zh ? '重试扫描存储空间' : 'Retry storage scan');
  const open = button(region, zh ? '打开数据目录' : 'Open data folder');
  const cacheName = zh ? '模型与执行缓存' : 'Model & runtime cache';
  const logsName = zh ? '应用运行日志' : 'Application logs';
  const cacheRow = dialog.getByRole('group', { name: cacheName, exact: true });
  const logsRow = dialog.getByRole('group', { name: logsName, exact: true });
  const cleanName = name => (zh ? '清理 ' : 'Clean ') + name;
  const cleanCache = button(cacheRow, cleanName(cacheName)), cleanLogs = button(logsRow, cleanName(logsName));
  const failedScan = region.getByRole('alert').filter({ hasText: zh ? '无法扫描存储空间。' : 'Could not scan storage.' });
  const failedClean = region.getByRole('alert').filter({ hasText: zh ? '无法确认 ' + logsName : 'Could not confirm cleanup of ' + logsName });
  const failedOpen = region.getByRole('alert').filter({ hasText: zh ? '无法打开数据目录' : 'Could not open the data folder' });
  const retained = zh ? '已保留上次确认的存储占用。' : 'Showing the last confirmed storage usage.';
  const unknown = zh ? '未知' : 'Unknown';
  const heldError = { status: 503, json: { error: 'Synthetic storage failure' } };
  const logsNotice = page.getByText(zh ? '已清理 ' + logsName + '（释放 20 B）' : 'Cleaned ' + logsName + ' (20 B freed)', { exact: true });
  async function resolve(item, receipt) {
    const waiter = page.waitForResponse(response => response.request() === item.request);
    item.reply.resolve(receipt);
    const response = await waiter;
    assert.equal(response.status(), receipt.status ?? 200);
    await response.finished(); await paint(page);
  }
  async function expectUsage(bytes, cache, logs) {
    await value(bytes + ' B').waitFor();
    await cacheRow.getByText(cache + ' B', { exact: true }).waitFor();
    await logsRow.getByText(logs + ' B', { exact: true }).waitFor();
  }
  async function leaveAndOpen() {
    await activate(general); await region.waitFor({ state: 'hidden' });
    await activate(section); await region.waitFor();
  }
  async function actualDisabledActivation(control) {
    await control.scrollIntoViewIfNeeded();
    const point = await control.evaluate(node => {
      const rect = node.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
    });
    assert(point.hit, JSON.stringify(point));
    if (zh) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    await paint(page);
  }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await activate(button(page, zh ? '设置' : 'Settings')); await activate(section);
    const first = await reads.at(0);
    await region.getByRole('status').filter({ hasText: zh ? '正在扫描存储空间' : 'Scanning storage' }).waitFor();
    await value(unknown).waitFor(); assert.equal(await value('0 B').count(), 0);
    await resolve(first, heldError);
    await failedScan.waitFor(); await value(unknown).waitFor();
    assert.equal(await value('0 B').count(), 0);
    assert.equal(await cleanCache.count(), 0);
    await activate(retry); await resolve(await reads.at(1), { json: { storage: snapshot(0, 0, false) } });
    await expectUsage(0, 0, 0);
    assert.equal(await failedScan.count(), 0);
    assert.equal(cleans.items.length + opens.items.length, 0, 'retry is a read-only request');
    await activate(rescan); await resolve(await reads.at(2), { json: { storage: snapshot(700, 20) } });
    await expectUsage(799, 700, 20);
    assert((await cleanCache.ariaSnapshot()).includes('button "' + cleanName(cacheName) + '"'));
    assert((await cleanLogs.ariaSnapshot()).includes('button "' + cleanName(logsName) + '"'));
    assert.equal(await dialog.getByRole('button', { name: zh ? '清理' : 'Clean', exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('group', { name: zh ? '快照与工作树' : 'Checkpoints & worktrees' }).getByRole('button').count(), 0);
    assert.equal(await cleanCache.getAttribute('data-tooltip-content'), cleanName(cacheName));
    assert.equal(await cleanLogs.getAttribute('data-tooltip-content'), cleanName(logsName));
    if (!zh) {
      await cleanCache.hover();
      await page.locator('[role=tooltip]').filter({ hasText: cleanName(cacheName) }).waitFor();
      await page.mouse.move(4, 4);
    }
    // Hold a rescan, clean a confirmed category, and prove no old GET can
    // replace the later complete mutation receipt.
    await activate(rescan); const old = await reads.at(3);
    await activate(cleanCache); const clear = await cleans.at(0);
    assert.equal(new URL(clear.request.url()).pathname, '/api/storage/clean/cache');
    assert(await cleanCache.isDisabled()); assert(await cleanLogs.isDisabled());
    if (!zh) assert(await cleanCache.evaluate(node => node === document.activeElement), 'pending cleanup lost the active opener');
    await actualDisabledActivation(cleanCache); await actualDisabledActivation(cleanLogs);
    assert.equal(cleans.items.length, 1, 'single complete-snapshot mutation across categories');
    const explicitlyFocused = await page.evaluateHandle(() => document.activeElement);
    await resolve(clear, { json: { freedBytes: 700, overview: snapshot(0, 20) } });
    assert(await page.evaluate(node => document.activeElement === node, explicitlyFocused), 'cleanup receipt stole newer focus');
    await explicitlyFocused.dispose();
    await expectUsage(99, 0, 20);
    assert(await cleanCache.isDisabled()); assert(await cleanLogs.isEnabled());
    await resolve(old, { json: { storage: snapshot(700, 20) } });
    await expectUsage(99, 0, 20);
    assert(await cleanCache.isDisabled()); assert.equal(await failedScan.count(), 0);

    // Malformed and failed cleanup acknowledgements must not announce success
    // or enable a blind destructive retry. A read-only recovery can reconcile.
    await activate(cleanLogs); const weak = await cleans.at(1);
    assert.equal(new URL(weak.request.url()).pathname, '/api/storage/clean/logs');
    await resolve(weak, { json: { freedBytes: 20 } });
    await failedClean.waitFor(); assert((await failedClean.textContent()).includes(retained));
    await expectUsage(99, 0, 20);
    assert(await cleanLogs.isDisabled()); assert.equal(await logsNotice.count(), 0);
    await actualDisabledActivation(cleanLogs); assert.equal(cleans.items.length, 2);
    await activate(retry); await resolve(await reads.at(4), { json: { storage: snapshot(0, 20) } });
    await expectUsage(99, 0, 20); assert(await cleanLogs.isEnabled());
    await activate(cleanLogs); await resolve(await cleans.at(2), heldError);
    await failedClean.waitFor(); assert(await cleanLogs.isDisabled());
    await activate(retry); await resolve(await reads.at(5), { json: { storage: { totalBytes: 0 } } });
    await failedScan.waitFor(); assert((await failedScan.textContent()).includes(retained)); await expectUsage(99, 0, 20);
    await activate(retry); await resolve(await reads.at(6), { json: { storage: snapshot(0, 20) } });
    await expectUsage(99, 0, 20);
    assert.equal(await logsNotice.count(), 0);

    // Independent folder action uses a real existing shared action lease. The
    // cleanup lease also survives leaving/reopening the section.
    await activate(cleanLogs); const across = await cleans.at(3);
    await activate(open); const opening = await opens.at(0);
    assert(await open.isDisabled()); await actualDisabledActivation(open);
    assert.equal(opens.items.length, 1);
    const before = reads.items.length;
    await leaveAndOpen();
    assert(await open.isDisabled()); assert(await cleanLogs.isDisabled());
    await actualDisabledActivation(open);
    assert.equal(reads.items.length, before, 'read during cleanup must wait for the actual receipt');
    assert.equal(opens.items.length, 1); assert.equal(cleans.items.length, 4);
    await resolve(opening, { json: { ok:false } });
    assert.equal(await failedOpen.count(), 0, 'old visit open failure must not leak into newer visit');
    await resolve(across, { json: { freedBytes: 20, overview: snapshot(0, 0) } });
    const later = await reads.at(7); await expectUsage(79, 0, 0);
    assert.equal(await logsNotice.count(), 0, 'old visit cleanup success must not create a new success toast');
    await resolve(later, { json: { storage: snapshot(0, 5) } });
    await expectUsage(84, 0, 5); assert(await cleanLogs.isEnabled());
    await activate(open); await resolve(await opens.at(1), { json: { ok:false } });
    await failedOpen.waitFor(); assert(await open.isEnabled());
    await activate(open); await resolve(await opens.at(2), { json: {} });
    await failedOpen.waitFor(); assert(await open.isEnabled());
    await activate(open); await resolve(await opens.at(3), { json: { ok:true } });
    assert.equal(await failedOpen.count(), 0); assert(await open.isEnabled());

    // A retiring visit's independent scan can similarly never publish into
    // the next visit's authoritative result.
    await activate(rescan); const retired = await reads.at(8);
    await leaveAndOpen(); const current = await reads.at(9);
    await resolve(current, { json: { storage: snapshot(3, 5) } });
    await expectUsage(87, 3, 5);
    await resolve(retired, heldError);
    await expectUsage(87, 3, 5); assert.equal(await failedScan.count(), 0);

    assert.deepEqual(cleans.items.map(item => new URL(item.request.url()).pathname), [
      '/api/storage/clean/cache', '/api/storage/clean/logs', '/api/storage/clean/logs', '/api/storage/clean/logs',
    ]);
    assert.equal(opens.items.length, 4); assert.equal(reads.items.length, 10);
    assert.deepEqual(denied, []); assert.deepEqual(errors, []);
    console.log('Storage snapshot ownership', locale, JSON.stringify({ reads: reads.items.length, interceptedCleanup: cleans.items.length,
      interceptedFolderOpen: opens.items.length, denied: denied.length, pageErrors: errors.length }));
  } finally {
    reads.releaseAll(); cleans.releaseAll(); opens.releaseAll(); await page.close();
  }
}
