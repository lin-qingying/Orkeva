import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema, applySettingsPatch } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const provider = ProviderConfigSchema.parse({ id: 'fixture', name: 'Synthetic Provider',
  endpoints: { chat: 'http://127.0.0.1:1/never-dispatch' }, keys: [], // no credentials, never executed
  models: [{ id: 'alpha', displayName: 'Synthetic Alpha' }, { id: 'beta', displayName: 'Synthetic Beta' }] });
const alpha = 'fixture/alpha', beta = 'fixture/beta';

/** A rejected membership intent must not be replayed by an independent later
 * selection. Test real buttons, acknowledgement ordering, and reload against
 * the same pure settings patch rules as the server. No real provider or writes. */
export async function exerciseAssistantRoutingIntents(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, isMobile: zh,
    viewport: { width: zh ? 392 : 1280, height: 820 } });
  const settingsName = zh ? '设置' : 'Settings', providersName = zh ? '供应商与模型' : 'Providers & Models';
  const scopeCustom = zh ? '自定义池' : 'Custom', scopeAll = zh ? '供应商全部' : 'All enabled';
  const scopeDefaults = zh ? '仅默认模型' : 'Defaults only';
  const failureText = zh ? '无法保存智能选模设置' : 'Could not save model routing change';
  const patches = [], errors = [], forbidden = [];
  let settings, slots = [], opening = false;
  const seed = (pool = [], modelPoolScope = 'custom', allowAutoModelSelection = true) => AppSettingsSchema.parse({ locale,
    appearance: { startupBehavior: 'new_task', reduceMotion: true },
    assistantRouting: { allowAutoModelSelection, modelPoolScope, customModelPool: pool } });
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [provider] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
      return route.fulfill({ status: 404, json: {} });
    }
    if (req.method() === 'PATCH' && path === '/api/settings') {
      const patch = req.postDataJSON(), slot = slots.shift();
      patches.push(patch);
      if (slot) {
        slot.seen.resolve(patch);
        const status = await slot.response.promise;
        if (status === 200) settings = applySettingsPatch(settings, patch);
        return route.fulfill({ status, json: status === 200 ? { settings } : { error: 'Synthetic rejected routing change' } });
      }
    }
    forbidden.push([req.method(), path]);
    return route.fulfill({ status: 409, json: { error: 'No real operation permitted' } });
  });
  const dialog = page.getByRole('dialog', { name: settingsName, exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const a = () => button('Synthetic Alpha Synthetic Provider'), b = () => button('Synthetic Beta Synthetic Provider');
  const failure = subject => dialog.getByRole('alert').filter({ hasText: failureText }).filter({ hasText: subject });
  const click = control => zh ? control.tap() : control.click();
  const membership = ids => ({ assistantRouting: { customModelPool: ids } });
  const pressed = async (control, expected) => page.waitForFunction(({ el, expected }) =>
    el.getAttribute('aria-pressed') === String(expected), { el: await control.elementHandle(), expected });
  const reserve = () => {
    const slot = { seen: Promise.withResolvers(), response: Promise.withResolvers() };
    slots.push(slot);
    return { seen: slot.seen.promise, finish: async status => {
      const result = page.waitForResponse(res => new URL(res.url()).pathname === '/api/settings' &&
        res.request().method() === 'PATCH' && res.status() === status);
      slot.response.resolve(status);
      await result; await paint(page);
    }, release: () => slot.response.resolve(503) };
  };
  const open = async () => {
    await page.getByRole('button', { name: settingsName, exact: true }).click();
    await dialog.getByRole('navigation').getByRole('button', { name: providersName, exact: true }).click();
    await dialog.getByRole('heading', { name: zh ? '助手智能选模与思考强度路由' : 'Assistant Smart Model & Reasoning Routing', exact: true }).waitFor();
  };
  const reset = async (pool, scope, enabled = true) => {
    assert.equal(slots.length, 0);
    patches.length = 0;
    settings = seed(pool, scope, enabled);
    if (opening) await page.reload({ waitUntil: 'domcontentloaded' });
    else { opening = true; await page.goto(url, { waitUntil: 'domcontentloaded' }); }
    await open();
  };
  const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await open(); };
  const held = [];
  const next = () => { const stage = reserve(); held.push(stage); return stage; };
  try {
    for (const mode of ['reject-add', 'accept-add', 'reject-remove']) {
      const remove = mode === 'reject-remove', reject = mode !== 'accept-add';
      await reset(remove ? [alpha, beta] : [], 'custom');
      await pressed(a(), remove); await pressed(b(), remove);
      const A = next(), B = next();
      await click(a());
      assert.deepEqual(await A.seen, membership(remove ? [beta] : [alpha]));
      const pendingA = await a().getAttribute('aria-busy');
      await click(b()); // independent intent while the first acknowledgement is outstanding
      await pressed(b(), !remove);
      await A.finish(reject ? 503 : 200);
      const expected = remove ? [alpha] : reject ? [beta] : [alpha, beta];
      assert.deepEqual(await B.seen, membership(expected), 'B composed a rejected A into its request');
      assert.equal(pendingA, 'true', 'pending membership was not exposed to assistive technology');
      if (reject) await failure('Synthetic Alpha').waitFor();
      await B.finish(200);
      await pressed(a(), remove || !reject); await pressed(b(), !remove);
      assert.deepEqual(settings.assistantRouting.customModelPool, expected);
      if (reject) {
        const alert = failure('Synthetic Alpha'); await alert.waitFor();
        assert((await a().getAttribute('aria-describedby')).split(' ').includes(await alert.getAttribute('id')),
          'failed membership is not associated with its model control');
      }
      assert.equal(await failure('Synthetic Beta').count(), 0);
      assert.equal(patches.length, 2);
      if (mode === 'reject-add') {
        // A genuine retry is a new deliberate intent, not a silent replay.
        const retry = next(); await click(a());
        assert.deepEqual(await retry.seen, membership([beta, alpha]));
        await retry.finish(200); await pressed(a(), true);
        await failure('Synthetic Alpha').waitFor({ state: 'hidden' });
        assert.deepEqual(settings.assistantRouting.customModelPool, [beta, alpha]);
        await reload(); await pressed(a(), true); await pressed(b(), true);
      } else {
        await reload(); await pressed(a(), remove || !reject); await pressed(b(), !remove);
      }
    }

    // A second deliberate click on the same model has the opposite desired
    // membership. If the earlier add is rejected, this is already a confirmed
    // no-op: it neither resurrects A nor makes an unnecessary write.
    await reset([], 'custom');
    const same = next(); await click(a());
    assert.deepEqual(await same.seen, membership([alpha])); await pressed(a(), true);
    await click(a()); await pressed(a(), false);
    await same.finish(503);
    await page.waitForFunction(el => !el.hasAttribute('aria-busy'), await a().elementHandle());
    assert.equal(patches.length, 1);
    assert.equal(await failure('Synthetic Alpha').count(), 0, 'superseded same-model intent leaked stale error');
    await reload(); await pressed(a(), false);

    // A scalar routing change is independent from an outstanding member
    // action; it must not embed that rejected whole array or clear its error.
    await reset([], 'custom');
    const member = next(), scope = next();
    await click(a()); assert.deepEqual(await member.seen, membership([alpha]));
    await click(button(scopeDefaults)); await member.finish(503);
    assert.deepEqual(await scope.seen, { assistantRouting: { modelPoolScope: 'defaults_only' } });
    await scope.finish(200); await pressed(button(scopeDefaults), true);
    assert.deepEqual(settings.assistantRouting.customModelPool, []);
    await failure('Synthetic Alpha').waitFor();
    await reload(); await pressed(button(scopeDefaults), true);

    // A speculative switch to custom mode cannot authorize a hidden member
    // update if its own prerequisite is explicitly rejected. The member is
    // reported failed, with no queued real PATCH for an inactive pool.
    await reset([], 'all_enabled_providers');
    const custom = next();
    await click(button(scopeCustom));
    assert.deepEqual(await custom.seen, { assistantRouting: { modelPoolScope: 'custom' } });
    await a().waitFor(); await click(a());
    await custom.finish(503);
    await pressed(button(scopeAll), true);
    await failure('Synthetic Alpha').waitFor();
    await failure(zh ? '候选模型池范围' : 'Allowed model pool').waitFor();
    assert.equal(patches.length, 1, 'failed routing prerequisite authorized a hidden custom model write');
    assert.deepEqual(settings.assistantRouting.customModelPool, []);

    // The first level of the same prerequisite chain follows the same rule.
    await reset([], 'all_enabled_providers', false);
    const enable = next();
    const toggle = dialog.getByRole('switch', { name: zh ? '允许助手为节点自动选择模型与思考强度' : 'Allow assistant to pick model & reasoning effort per node', exact: true });
    await click(toggle);
    assert.deepEqual(await enable.seen, { assistantRouting: { allowAutoModelSelection: true } });
    await button(scopeCustom).waitFor(); await click(button(scopeCustom));
    await enable.finish(503);
    await failure(zh ? '候选模型池范围' : 'Allowed model pool').waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    assert.equal(patches.length, 1, 'a rejected enable authorized a hidden scope write');
    assert.equal(settings.assistantRouting.modelPoolScope, 'all_enabled_providers');
    assert.deepEqual({ errors, forbidden }, { errors: [], forbidden: [] });
    console.log(locale + ': routing intent add/remove failure isolation, accepted chain, explicit retry, scalar isolation, failed prerequisite, reload; no real provider calls');
  } finally {
    for (const ticket of held) ticket.release();
    await page.close();
  }
}
