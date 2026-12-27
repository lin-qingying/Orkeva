import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const button = (root, name) => root.getByRole('button', { name, exact: true });
export async function exerciseSettingsReadRecovery(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 800 } });
  const base = await page.request.get(url + '/api/settings');
  assert(base.ok());
  const { settings } = await base.json();
  const t = zh ? { dialog: '设置', general: '通用与外观', retry: '重新加载设置', loading: '正在读取设置…', error: '无法读取设置。', picker: '文件选择器', system: '系统', close: '关闭' }
    : { dialog: 'Settings', general: 'General & Appearance', retry: 'Retry loading settings', loading: 'Loading settings…', error: 'Could not load settings.', picker: 'File picker', system: 'System', close: 'Close' };
  const blocked = [], failures = [], ids = [], capabilities = [];
  const pending = new Map();
  page.on('pageerror', e => failures.push(e.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
  await page.route(u => u.origin === url && u.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/workspace/native-picker' && request.method() === 'POST' && request.postDataJSON()?.action === 'capability') {
      capabilities.push(request.postDataJSON());
      return route.fulfill({ json: { status: 'capability', available: false, reason: 'platform' } });
    }
    if (request.method() !== 'GET') { blocked.push(path); return route.fulfill({ status: 409, json: { error: 'Unexpected fixture mutation' } }); }
    if (path === '/api/settings') {
      const id = ids.length + 1; ids.push(id);
      if (id > 3) throw Error('Unexpected duplicate settings request');
      if (id === 1) return route.fulfill({ status: 503, json: { error: 'Synthetic error detail must not be shown' } });
      const hold = deferred(); pending.set(id, hold);
      const status = await hold.promise;
      return route.fulfill(status === 200 ? { json: { settings: { ...settings, locale, filePickerProvider: 'system' } } }
        : { status, json: { error: 'Synthetic temporary error' } });
    }
    if (path === '/api/projects' || path === '/api/tasks') return route.fulfill({ json: { [path.split('/').at(-1)]: [] } });
    return route.continue();
  });
  try {
    const first = page.waitForResponse(r => r.url() === url+'/api/settings' && r.status() === 503);
    await page.goto(url, { waitUntil: 'domcontentloaded' }); await first;
    const dialog = page.getByRole('dialog', { name: t.dialog, exact: true });
    const open = button(page, t.dialog);
    await open.click(); await dialog.getByRole('heading', { name:t.general }).waitFor();
    const retry=button(dialog,t.retry), group=dialog.getByRole('group',{name:t.picker,exact:true});
    await dialog.getByRole('alert').filter({hasText:t.error}).waitFor();
    assert.equal(await group.count(),0); assert.equal(await retry.count(),1);
    assert(!(await dialog.innerText()).includes('Synthetic error'));
    await button(dialog,t.close).click();await dialog.waitFor({state:'hidden'});
    await open.click();await retry.waitFor();assert.deepEqual(ids,[1]);
    await retry.focus();
    for(const [id,status] of [[2,503],[3,200]]) {
      const req=page.waitForRequest(r=>r.url()===url+'/api/settings' && r.method()==='GET');
      await page.keyboard.press('Enter');await req;
      await dialog.getByRole('status').filter({hasText:t.loading}).waitFor();
      assert.equal(await retry.getAttribute('aria-disabled'),'true');await focused(page,retry);
      await page.keyboard.press('Enter');await page.keyboard.press('Space');
      assert.equal(ids.length,id);
      if (zh && status === 200) await button(dialog,t.close).focus(); // completing a read must not reclaim newer focus
      pending.get(id).resolve(status);
      if(status===503){await dialog.getByRole('alert').filter({hasText:t.error}).waitFor();await focused(page,retry);}
    }
    await group.waitFor();assert.equal(await button(group,t.system).getAttribute('aria-pressed'),'true');
    await focused(page,zh ? button(dialog,t.close) : dialog.getByRole('heading',{name:t.general,exact:true}));
    assert.deepEqual(capabilities,[{action:'capability'}], 'restoring a preference only checks native capability, never opens a real picker');
    assert.equal(await retry.count(),0);assert.deepEqual(ids,[1,2,3]);assert.deepEqual(failures,[]);assert.deepEqual(blocked,[]);
    console.log('Settings read recovery',locale,'503 is not empty; explicit owned retries coalesce, focus survives, confirmed System preference displayed, zero writes');
  } finally { for (const holder of pending.values()) holder.resolve(503);await page.context().close(); }
}
