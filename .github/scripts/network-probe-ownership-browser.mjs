import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const defaultTarget = 'https://api.openai.com';
const targetA = 'HTTPS://test-user:synthetic-target-secret@A.fixture.TEST:443/private-path?key=fixture-secret#hidden-fragment';
const targetB = 'https://b.fixture.test/actual-path?key=only-fixture';
const targetC = 'https://c.fixture.test/bounded';
const legacyMessage = 'HTTP 206 synthetic raw response message';
const networkSeed = { proxyMode: 'manual', proxyUrl: 'http://loopback-user:fixture-auth@127.0.0.1:39001',
  noProxy: 'initial.fixture', defaultTimeoutMs: 60000, maxRetries: 1, tlsSkipVerify: false };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const terms = {
  'en-US': { settings: 'Settings', network: 'Network & Proxy', general: 'General & Appearance', target: 'Test target URL',
    test: 'Test outbound connection', direct: 'Direct (no proxy)', connection: 'Direct connection',
    manual: 'Manual proxy', bypass: 'Bypass hosts (No Proxy)', result: origin => 'Target: ' + origin, error: 'Connection test failed',
    via: 'Via proxy: http://proxy.fixture.test:39100' },
  'zh-CN': { settings: '设置', network: '网络与出站代理', general: '通用与外观', target: '测试目标地址',
    test: '测试出站连通性', direct: '直连（不使用代理）', connection: '直连（未走代理）',
    manual: '手动指定代理', bypass: '代理绕过列表（直连域名）', result: origin => '目标：' + origin, error: '连接测试失败',
    via: '经由代理：http://proxy.fixture.test:39100' },
};

function success(statusCode, proxy = null) {
  return { result: { ok: true, targetUrl: 'https://server-echo.invalid/unsafe-payload?credentials=hidden',
    statusCode, latencyMs: 19, effectiveProxy: proxy, message: legacyMessage } };
}

async function probeFixture(browser, url, locale, touch) {
  const page = await makeIsolatedPage(browser, url, { locale, viewport: touch ? { width: 392, height: 700 } : { width: 1140, height: 850 },
    ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}) });
  const v = terms[locale];
  const initial = await page.request.get(url + '/api/settings');
  assert(initial.ok(), await initial.text());
  const { settings: untouched } = await initial.json();
  let settings = { ...untouched, locale, appearance: { ...untouched.appearance, startupBehavior: 'new_task', reduceMotion: true },
    network: { ...networkSeed } };
  const probes = [], patches = [], denied = [], errors = [];
  const staged = [], held = new Set(), expectedPatches = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.qaNetworkProbeReceipts = [];
    const native = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const data = native.apply(this, args);
      if (this.url.endsWith('/api/settings/network/test')) {
        void data.then(() => {
          const status = this.status;
          setTimeout(() => window.qaNetworkProbeReceipts.push(status), 0);
        }, () => {});
      }
      return data;
    };
  });
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), pathname = new URL(req.url()).pathname, method = req.method();
    if (pathname === '/api/settings' && method === 'GET') return route.fulfill({ json: { settings } });
    if (pathname === '/api/settings' && method === 'PATCH' && expectedPatches.length) {
      const body = req.postDataJSON();
      patches.push(body);
      const expected = expectedPatches.shift();
      if (JSON.stringify(body) !== JSON.stringify(expected)) {
        denied.push({ pathname, method }); return route.fulfill({ status: 409, json: { error: 'Unexpected isolated settings body' } });
      }
      settings = { ...settings, network: { ...settings.network, ...body.network } };
      return route.fulfill({ json: { settings } });
    }
    if (pathname === '/api/settings/network/test' && method === 'POST' && staged.length) {
      const expected = staged.shift();
      const body = req.postDataJSON();
      probes.push(body);
      expected.arrived.resolve(body);
      const response = await expected.release.promise;
      held.delete(expected);
      return route.fulfill(response);
    }
    if (method !== 'GET') {
      denied.push({ pathname, method });
      return route.fulfill({ status: 409, json: { error: 'No real proxy probes are permitted by this fixture' } });
    }
    return route.continue();
  });
  const click = target => touch ? target.tap() : target.click();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await click(button(page, v.settings));
  const dialog = page.getByRole('dialog', { name: v.settings, exact: true });
  await click(button(dialog, v.network));
  const stage = (targetUrl, network = settings.network) => {
    const phase = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    held.add(phase);
    staged.push(phase);
    return {
      async sent() {
        let timer;
        try {
          const body = await Promise.race([phase.arrived.promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('No intercepted Network probe request')), 7500);
          })]);
          assert.deepEqual(body, { targetUrl, network });
        } finally { clearTimeout(timer); }
      },
      async answer(json, status = 200) {
        const before = await page.evaluate(() => window.qaNetworkProbeReceipts.length);
        phase.release.resolve({ status, json });
        await page.waitForFunction(({ before, status }) => window.qaNetworkProbeReceipts.slice(before).includes(status), { before, status });
        await paint(page);
      },
    };
  };
  return { page, dialog, click, stage, v, probes, patches,
    async mode(mode, name) {
      expectedPatches.push({ network: { proxyMode: mode } });
      const acknowledged = page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH');
      await click(button(dialog, name));
      assert.equal((await acknowledged).status(), 200);
      await paint(page);
    },
    async close() {
      for (const phase of held) phase.release.resolve({ status: 409, json: { error: 'Mock test closed' } });
      try {
        assert.deepEqual(denied, []);
        assert.deepEqual(errors, []);
        assert.deepEqual((await (await page.request.get(url + '/api/settings')).json()).settings.network,
          untouched.network, 'never touch the real test server data or proxy settings');
      } finally {
        await page.close();
      }
    },
  };
}

export async function exerciseNetworkProbeOwnership(browser, { url }, { legacy = false, locale = 'en-US', touch = false } = {}) {
  const f = await probeFixture(browser, url, locale, touch);
  const { page, dialog, click, v, probes } = f;
  const target = legacy ? dialog.getByPlaceholder(/api\.openai\.com/) : dialog.getByRole('textbox', { name: v.target, exact: true });
  const test = button(dialog, v.test);
  async function current(origin) {
    const view = dialog.getByRole('status').filter({ hasText: v.result(origin) });
    await view.waitFor();
    return view;
  }
  const neverRender = /synthetic-target-secret|private-path|fixture-secret|hidden-fragment|server-echo|unsafe-payload|proxy-auth|proxy-private-path|only-fixture|synthetic raw response/;
  // Assertions against roles run only for the revised result; the former UI had no result role.
  const clear = async () => {
    assert.equal(await dialog.getByRole('status').filter({ hasText: /Target:|目标：/ }).count(), 0);
    assert.equal(await dialog.getByRole('alert').filter({ hasText: v.error }).count(), 0);
  };
  try {
    await target.waitFor();
    assert.equal(probes.length, 0);
    if (legacy) {
      await target.fill(targetA);
      const old = f.stage(targetA);
      await click(test);
      await old.sent();
      await target.fill(targetB);
      await old.answer(success(206));
      await dialog.getByText(legacyMessage, { exact: true }).waitFor();
      assert.equal(await target.inputValue(), targetB);
      await target.fill(targetC);
      await dialog.getByText(legacyMessage, { exact: true }).waitFor();
      assert.equal(probes.length, 1);
      console.log('Old exact Chromium: pending test for A displayed its old HTTP result under B, and kept it after another edit.');
      return;
    }
    const visible = dialog.locator('label').filter({ hasText: v.target }).filter({ visible: true });
    assert.equal(await visible.getAttribute('for'), await target.getAttribute('id'));
    await click(visible);
    await focused(page, target);
    await target.press('Enter');
    assert.equal(probes.length, 0, 'only the explicit test button may send a probe');
    await target.fill('  ');
    const first = f.stage(defaultTarget);
    await click(test);
    await first.sent();
    const originalTest = await test.elementHandle();
    assert.equal(await test.getAttribute('aria-busy'), 'true');
    assert.equal(await test.getAttribute('aria-disabled'), 'true');
    if (!touch) {
      await focused(page, test);
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await focused(page, test);
    }
    assert.equal(probes.length, 1);
    await first.answer(success(204));
    const defaultResult = await current('https://api.openai.com');
    assert((await defaultResult.innerText()).includes(v.connection));
    assert((await defaultResult.innerText()).includes('HTTP 204'));
    assert(await originalTest.evaluate(element => element.isConnected && element.getAttribute('aria-busy') === null));

    await target.fill('  ' + targetA + '  ');
    await clear();
    const slow = f.stage(targetA);
    await click(test);
    await slow.sent();
    await target.fill(targetB);
    await clear();
    assert.equal(await test.isEnabled(), true);
    const newer = f.stage(targetB);
    await click(test);
    await newer.sent();
    await newer.answer(success(206, 'http://p:proxy-auth@proxy.fixture.test:39100/proxy-private-path?hidden=1'));
    const now = await current('https://b.fixture.test');
    assert((await now.innerText()).includes(v.via));
    assert.doesNotMatch(await now.innerText(), neverRender);
    const ownedResult = await now.innerText();
    await slow.answer({ error: 'private rejected reply' }, 503);
    assert.equal(await now.innerText(), ownedResult);
    assert.equal(await dialog.getByRole('alert').filter({ hasText: v.error }).count(), 0);

    await target.fill(targetA);
    await clear();
    const sameAgain = f.stage(targetA);
    await click(test);
    await sameAgain.sent();
    await target.fill(targetB);
    await target.fill(targetA);
    await sameAgain.answer(success(209));
    await clear();
    assert.equal(await test.isEnabled(), true);
    assert.equal(await dialog.getByText('HTTP 209', { exact: true }).count(), 0);

    const changedNetwork = f.stage(targetA);
    await click(test);
    await changedNetwork.sent();
    const bypass = dialog.getByRole('textbox', { name: v.bypass, exact: true });
    await bypass.fill('unsubmitted.fixture');
    assert.equal(await test.isEnabled(), true, 'editing an effective draft invalidates before its save');
    assert.equal(f.patches.length, 0);
    await bypass.fill(networkSeed.noProxy);
    await f.mode('direct', v.direct);
    await f.mode('manual', v.manual);
    await changedNetwork.answer(success(208));
    await clear();
    assert.equal(await dialog.getByText('HTTP 208', { exact: true }).count(), 0);

    const leftScope = f.stage(targetA);
    await click(test);
    await leftScope.sent();
    await click(button(dialog, v.general));
    await click(button(dialog, v.network));
    await target.waitFor();
    assert.equal(await target.inputValue(), defaultTarget);
    await leftScope.answer(success(207));
    await clear();

    await target.fill(targetC);
    const failure = f.stage(targetC);
    await click(test);
    await failure.sent();
    await target.focus();
    await failure.answer({ result: { ok: false, targetUrl: 'https://server-echo.invalid/unsafe-payload',
      effectiveProxy: 'not URL proxy-auth', latencyMs: -1, statusCode: 999, message: legacyMessage } });
    await focused(page, target);
    const failed = dialog.getByRole('alert').filter({ hasText: v.error });
    await failed.waitFor();
    assert.match(await failed.innerText(), /https:\/\/c\.fixture\.test/);
    assert.doesNotMatch(await failed.innerText(), neverRender);
    assert.equal(await failed.getByText(v.connection, { exact: true }).count(), 0);
    assert.equal(await failed.getByText('HTTP 999', { exact: true }).count(), 0);
    assert.equal(probes.length, 7, 'no implicit retry on error');
    const retry = f.stage(targetC);
    await click(test);
    await retry.sent();
    await retry.answer(success(203));
    await current('https://c.fixture.test');
    await target.fill(targetA);
    await clear();

    const final = f.stage(targetA);
    await click(test);
    await final.sent();
    await final.answer(success(218));
    const last = await current('https://a.fixture.test');
    assert.doesNotMatch(await last.innerText(), neverRender);
    assert((await last.innerText()).includes('HTTP 218'));
    assert.equal(probes.length, 9);
    assert.deepEqual(f.patches, [{ network: { proxyMode: 'direct' } }, { network: { proxyMode: 'manual' } }]);
    console.log('Network connectivity receipt ' + locale + (touch ? ' 392px coarse' : '') +
      ': real default/normalized URL, explicit native activation and focus, concurrent reversed acknowledgements, target/settings ABA/edit and section scope, redacted success/failure, no forwarded probe or settings writes.');
  } finally { await f.close(); }
}
