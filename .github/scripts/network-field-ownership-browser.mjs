import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const proxyA = 'http://127.0.0.1:38200';
const proxyB = 'http://127.0.0.1:38201';
const proxyC = 'http://127.0.0.1:38202';
const proxyD = 'http://127.0.0.1:38203';
const baseBypass = 'initial.test';
const draftBypass = 'new.test, another.test';
const changedBypass = 'new.test,another.test';
const privateError = 'Synthetic rejected network transport text';
const vocabulary = {
  'en-US': { settings: 'Settings', section: 'Network & Proxy', proxy: 'Proxy URL', bypass: 'Bypass hosts (No Proxy)',
    timeout: 'Default timeout (ms)', retries: 'Automatic retries', error: label => 'Could not save ' + label + '.' },
  'zh-CN': { settings: '设置', section: '网络与出站代理', proxy: '代理服务器地址', bypass: '代理绕过列表（直连域名）',
    timeout: '全局请求超时 (ms)', retries: '失败自动重试次数', error: label => '未能保存“' + label + '”。' },
};

async function fixture(browser, url, locale, touch) {
  const page = await makeIsolatedPage(browser, url, { locale, viewport: touch ? { width: 392, height: 700 } : { width: 1120, height: 850 },
    ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}) });
  const routeSettings = url + '/api/settings';
  const initial = await page.request.get(routeSettings);
  assert(initial.ok(), await initial.text());
  const { settings: untouched } = await initial.json();
  let settings = { ...untouched, locale, appearance: { ...untouched.appearance, startupBehavior: 'new_task', reduceMotion: true },
    network: { ...untouched.network, proxyMode: 'manual', proxyUrl: proxyA, noProxy: baseBypass, defaultTimeoutMs: 60000, maxRetries: 1 } };
  const pending = [];
  const held = new Set();
  const writes = [];
  const denied = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/api/settings' && req.method() === 'GET') return route.fulfill({ json: { settings } });
    if (path === '/api/settings' && req.method() === 'PATCH' && pending.length) {
      const next = pending.shift();
      const data = req.postDataJSON();
      writes.push(data);
      next.arrived.resolve(data);
      const result = await next.release.promise;
      held.delete(next);
      if (result.status !== 200) return route.fulfill({ status: result.status, json: { error: privateError } });
      settings = { ...settings, network: { ...settings.network, ...data.network, ...result.differentAuthority } };
      return route.fulfill({ json: { settings } });
    }
    if (req.method() !== 'GET') {
      denied.push({ path, method: req.method() });
      return route.fulfill({ status: 409, json: { error: 'All real network actions are blocked in this fixture' } });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    const counts = (window.qaNetworkReceipts = []);
    const json = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const result = json.apply(this, args);
      if (this.url.endsWith('/api/settings')) {
        const status = this.status;
        void result.then(() => setTimeout(() => counts.push(status), 0), () => {});
      }
      return result;
    };
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const v = vocabulary[locale];
  const opener = button(page, v.settings);
  if (touch) await opener.tap();
  else await opener.click();
  const dialog = page.getByRole('dialog', { name: v.settings, exact: true });
  const section = button(dialog, v.section);
  if (touch) await section.tap();
  else await section.click();
  return { page, dialog, v, writes, denied, errors, stage(field, value) {
    const entry = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    pending.push(entry);
    held.add(entry);
    return { async sent() {
      let timer;
      try {
        assert.deepEqual(await Promise.race([entry.arrived.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('No intercepted settings write for ' + field)), 7500);
        })]), { network: { [field]: value } });
      } finally { clearTimeout(timer); }
    }, async complete(status, differentAuthority) {
      const count = await page.evaluate(() => window.qaNetworkReceipts.length);
      entry.release.resolve({ status, differentAuthority });
      await page.waitForFunction(({ count, status }) => window.qaNetworkReceipts.slice(count).includes(status), { count, status });
      await paint(page);
    } };
  }, async close() {
    for (const item of held) item.release.resolve({ status: 409 });
    try {
      assert.deepEqual(denied, []);
      assert.deepEqual(errors, []);
      const observed = await page.request.get(routeSettings);
      assert.deepEqual((await observed.json()).settings.network, untouched.network, 'test wrote to the real fixture server');
    } finally { await page.close(); }
  } };
}

// Use only the built app, genuine input/Tab/IME, attached labels, and held synthetic settings replies.
export async function exerciseNetworkFieldOwnership(browser, { url }, { legacy = false, locale = 'en-US', touch = false } = {}) {
  const f = await fixture(browser, url, locale, touch);
  const { page, dialog, v, writes } = f;
  const proxy = legacy ? dialog.getByPlaceholder('http://127.0.0.1:7890', { exact: true })
    : dialog.getByRole('textbox', { name: v.proxy, exact: true });
  const bypass = legacy ? dialog.getByPlaceholder('localhost,127.0.0.1,::1', { exact: true })
    : dialog.getByRole('textbox', { name: v.bypass, exact: true });
  try {
    if (!legacy) {
      for (const [label, control] of [
        [v.proxy, proxy], [v.bypass, bypass],
        [v.timeout, dialog.getByRole('spinbutton', { name: v.timeout, exact: true })],
        [v.retries, dialog.getByRole('spinbutton', { name: v.retries, exact: true })],
      ]) {
        const visibleLabel = dialog.locator('label').filter({ hasText: label }).filter({ visible: true });
        assert.equal(await visibleLabel.getAttribute('for'), await control.getAttribute('id'));
        if (touch) await visibleLabel.tap();
        else await visibleLabel.click();
        await focused(page, control);
      }
    }
    const pendingProxy = f.stage('proxyUrl', proxyB);
    await proxy.fill(proxyB);
    await page.keyboard.press('Tab');
    await pendingProxy.sent();
    await focused(page, bypass);
    await bypass.fill(draftBypass);
    const handle = await bypass.elementHandle();
    await pendingProxy.complete(409);
    assert(await page.evaluate(node => node === document.activeElement, handle));
    assert.equal(await bypass.inputValue(), legacy ? baseBypass : draftBypass);
    assert.equal(writes.length, 1, 'focused bypass was never explicitly committed');
    if (legacy) {
      assert.equal(await proxy.inputValue(), proxyA);
      console.log('Old exact Chromium: rejected Proxy URL replaced the focused, never-submitted Bypass hosts draft.');
      return;
    }
    const role = dialog.getByRole('alert').filter({ hasText: v.error(v.proxy) });
    await role.waitFor();
    assert.equal(await proxy.inputValue(), proxyB, 'rejection lost draft in owning field');
    assert(!(await bypass.getAttribute('aria-describedby')).includes(await role.getAttribute('id')));
    assert((await proxy.getAttribute('aria-describedby')).includes(await role.getAttribute('id')));
    assert.equal(await page.getByText(privateError, { exact: true }).count(), 0);

    const bypassRequest = f.stage('noProxy', draftBypass);
    await page.keyboard.press('Tab');
    await bypassRequest.sent();
    // LocalSettingsStore returns the submitted string unchanged. A complete
    // but different 200 receipt is authoritative data, not acceptance of
    // this edit; preserve its draft and expose its own retryable failure.
    await bypassRequest.complete(200, { noProxy: changedBypass });
    const bypassError = dialog.getByRole('alert').filter({ hasText: v.error(v.bypass) });
    await bypassError.waitFor();
    assert.equal(await bypass.inputValue(), draftBypass, 'mismatched receipt discarded the owning draft');
    assert((await bypass.getAttribute('aria-describedby')).includes(await bypassError.getAttribute('id')));
    await role.waitFor();
    const retryBypass = f.stage('noProxy', draftBypass);
    await bypass.focus();
    await bypass.press('Enter');
    await retryBypass.sent();
    await retryBypass.complete(200); // Exact production wire round-trip.
    await bypassError.waitFor({ state: 'hidden' });
    assert.equal(await bypass.inputValue(), draftBypass);
    await role.waitFor(); // A success in another field does not clear the owning failure.

    const older = f.stage('proxyUrl', proxyC);
    await proxy.fill(proxyC);
    await proxy.press('Enter');
    await older.sent();
    await proxy.fill(proxyD);
    const newer = f.stage('proxyUrl', proxyD);
    await proxy.press('Enter');
    assert.equal(writes.length, 4, 'transport queue was bypassed');
    assert.equal(await proxy.inputValue(), proxyD);
    await older.complete(409);
    await newer.sent();
    assert.equal(await proxy.inputValue(), proxyD);
    assert.equal(await role.count(), 0, 'an obsolete failure leaked into the new same-field attempt');
    await newer.complete(200);

    const before = writes.length;
    const currentInput = await proxy.elementHandle();
    const cdp = await page.context().newCDPSession(page);
    try {
      await proxy.fill('Composing draft ');
      await proxy.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await proxy.inputValue(), 'Composing draft 中');
      await page.keyboard.press('Enter');
      await paint(page);
      assert.equal(writes.length, before);
      assert(await page.evaluate(element => element === document.activeElement, currentInput));
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      await proxy.press('Shift+Enter');
      await paint(page);
      assert.equal(writes.length, before);
      assert.deepEqual(f.denied, []);
    } finally { await cdp.detach(); }
    assert.deepEqual(writes, [
      { network: { proxyUrl: proxyB } }, { network: { noProxy: draftBypass } }, { network: { noProxy: draftBypass } },
      { network: { proxyUrl: proxyC } }, { network: { proxyUrl: proxyD } },
    ]);
    console.log('Network field ownership ' + locale + (touch ? ' 392px coarse' : '') +
      ': actual delayed rejection preserved unrelated native draft/focus, localized owning alerts, mismatched authority rejected and exact retry accepted, queued same-field changes, linked labels and native IME, zero live outbound or duplicate writes.');
  } finally { await f.close(); }
}
