import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const labels = {
  'en-US': { add: 'Add local project', pending: 'File picker', folder: 'Select folder', cancel: 'Cancel', retry: 'Try again',
    items: 'Add items', file: 'Add file', system: 'Choose with system picker' },
  'zh-CN': { add: '添加本地项目', pending: '文件选择器', folder: '选择文件夹', cancel: '取消', retry: '重试',
    items: '添加素材或工具', file: '添加文件', system: '使用系统选择器' },
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const routePath = { internal: '/api/workspace/picker', native: '/api/workspace/native-picker' };

export async function exercisePickerProviderStartup(browser, { url }, { locale = 'en-US', scenario = 'system' } = {}) {
  const zh = locale === 'zh-CN';
  const t = labels[locale];
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  const requests = [], writes = [], errors = [];
  const initial = Promise.withResolvers(), firstStarted = Promise.withResolvers();
  const second = Promise.withResolvers(), secondStarted = Promise.withResolvers();
  let gets = 0;
  const provider = scenario === 'orkeva' ? 'orkeva' : 'system';
  page.on('pageerror', error => errors.push(error.message));
  try {
    const initialSettings = await page.request.get(url + '/api/settings');
    assert(initialSettings.ok(), await initialSettings.text());
    const { settings } = await initialSettings.json();
    const payload = { settings: { ...settings, locale, filePickerProvider: provider,
      appearance: { ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true } } };
    // Prevent opening any actual file input. Count calls at the production browser boundary
    // and record whether the caller retained a real trusted user activation.
    await page.addInitScript(() => {
      const click = HTMLInputElement.prototype.click;
      window.__syntheticFileInputs = [];
      HTMLInputElement.prototype.click = function () {
        if (this.type !== 'file') return click.call(this);
        window.__syntheticFileInputs.push({ active: navigator.userActivation?.isActive, multiple: this.multiple });
        this.dispatchEvent(new Event('cancel'));
      };
    });
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (pathname === '/api/settings' && request.method() === 'GET') {
        const number = ++gets;
        if (number === 1) {
          firstStarted.resolve();
          if (!(await initial.promise)) return route.fulfill({ status: 503, json: { error: 'synthetic cold failure' } });
          if (scenario === 'sparse-retry') {
            // Unlike normalized legacy disk data, this deliberately omits a
            // required field at the successful HTTP wire boundary.
            const { keymap: _missing, ...incomplete } = payload.settings;
            return route.fulfill({ json: { settings: incomplete } });
          }
        } else if (number === 2) {
          secondStarted.resolve();
          await second.promise;
        }
        return route.fulfill({ json: payload });
      }
      if (request.method() === 'POST' && Object.values(routePath).includes(pathname)) {
        const body = request.postDataJSON();
        requests.push({ pathname, body });
        if (pathname === routePath.native) return route.fulfill({ json: { status: 'cancelled' } });
        return route.fulfill({ json: { status: 'listing', path: '/synthetic-provider-root', parentPath: null,
          breadcrumbs: [], locations: [], entries: [{ path: '/synthetic-provider-root/sub', name: 'sub', kind: 'directory', hidden: false }],
          nextOffset: null, truncated: false } });
      }
      if (request.method() !== 'GET') {
        writes.push(pathname);
        return route.fulfill({ status: 409, json: { error: 'synthetic fixture rejects writes' } });
      }
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      return route.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await firstStarted.promise;
    const pending = page.getByRole('dialog', { name: t.pending, exact: true });
    const folder = page.getByRole('dialog', { name: t.folder, exact: true });
    const coldOpen = async () => {
      await button(page, t.add).click();
      // Baseline opens the built-in chooser; candidate must instead hold this
      // exact user request without invoking either provider.
      await Promise.race([pending.waitFor(), folder.waitFor()]);
      assert.equal(await folder.count(), 0, 'cold settings opened the wrong provider before its preference arrived');
      assert.deepEqual(requests, []);
    };
    if (scenario === 'browser-ready' || scenario === 'browser-delayed') {
      const delayed = scenario === 'browser-delayed';
      initial.resolve(!delayed);
      await button(page, t.items).waitFor();
      await button(page, t.items).click();
      await page.getByText(t.file, { exact: true }).click();
      if (delayed) {
        await pending.getByRole('alert').waitFor();
        assert.equal(await page.evaluate(() => window.__syntheticFileInputs.length), 0);
        await button(pending, t.retry).click();
        await secondStarted.promise;
        // Playwright evaluations themselves may be marked as user gestures.
        // Inspect the actual activation via CDP with userGesture explicitly false.
        const cdp = await page.context().newCDPSession(page);
        const deadline = Date.now() + 15000;
        let active = true;
        while (active && Date.now() < deadline) {
          const { result } = await cdp.send('Runtime.evaluate', {
            expression: 'navigator.userActivation.isActive', userGesture: false, returnByValue: true,
          });
          active = result.value;
          if (active) await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal(active, false, 'the original activation did not expire');
        const received = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.ok());
        second.resolve();
        await received;
        // Do not introduce a Playwright-generated gesture until the application
        // has processed that receipt and committed the explicit continuation.
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.__syntheticFileInputs.length))))',
          awaitPromise: true, userGesture: false, returnByValue: true,
        });
        assert.equal(result.value, 0, 'expired activation opened a native file input without another gesture');
        await cdp.detach();
        await button(pending, t.system).waitFor();
        assert.equal(await page.evaluate(() => window.__syntheticFileInputs.length), 0);
        await button(pending, t.system).click();
      }
      await page.waitForFunction(() => window.__syntheticFileInputs.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__syntheticFileInputs.map(call => call.active)), [true],
        'native file control lost its real user activation');
      await pending.waitFor({ state: 'hidden' });
      assert.deepEqual(requests, []);
      assert.equal(gets, delayed ? 2 : 1);
    } else {
      await coldOpen();
      const nativeReceipt = provider === 'system' ? page.waitForResponse(r => new URL(r.url()).pathname === routePath.native && r.ok()) : undefined;
      nativeReceipt?.catch(() => {}); // If a prior assertion fails, page close cancels the waiter.
      if (scenario === 'cancel') {
        await button(pending, t.cancel).click();
        await pending.waitFor({ state: 'hidden' });
        const received = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.ok());
        initial.resolve(true);
        await received;
        await button(page, t.items).waitFor(); // startup may only finish after reading settings
        await paint(page);
        assert.deepEqual(requests, [], 'cancelled settings wait resurrected a chooser');
        assert.equal(await folder.count(), 0);
        assert.equal(await pending.count(), 0);
        await button(page, t.add).click();
      } else if (scenario === 'retry' || scenario === 'sparse-retry') {
        initial.resolve(scenario === 'sparse-retry');
        await pending.getByRole('alert').waitFor();
        assert.deepEqual(requests, []);
        await button(pending, t.retry).click();
        await secondStarted.promise;
        assert.deepEqual(requests, []);
        const received = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.ok());
        second.resolve();
        await received;
      } else {
        initial.resolve(true);
      }
      if (provider === 'orkeva') {
        await folder.getByRole('option', { name: 'sub', exact: true }).waitFor();
        assert.equal(requests.length, 1);
        assert.equal(requests[0].pathname, routePath.internal);
        await button(folder, t.cancel).click();
      } else {
        await nativeReceipt;
        // Synchronize on the actual mocked native receipt, then confirm this
        // was the only selection provider (no OS chooser is launched).
        await page.waitForFunction(() => !document.querySelector('[data-workspace-native-picker-pending]'));
        assert.deepEqual(requests.map(r => [r.pathname, r.body.action]), [[routePath.native, 'pick']]);
      }
      await pending.waitFor({ state: 'hidden' });
      assert.equal(gets, scenario === 'retry' || scenario === 'sparse-retry' ? 2 : 1);
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log(locale + ' provider ' + scenario + ' passed');
  } finally {
    initial.resolve(true); second.resolve();
    await page.close();
  }
}
