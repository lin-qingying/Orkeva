import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

export async function exerciseDocumentLocale(browser, { url }, browserLocale) {
  const page = await makeIsolatedPage(browser, url, { locale:browserLocale });
  const { settings } = await (await page.request.get(url+'/api/settings')).json();
  let state = { ...settings, locale:'system', filePickerProvider:'orkeva' }, reject=false;
  const writes=[], errors=[], mismatches=[];
  page.on('pageerror', e=>errors.push(e.message));
  await page.route('**/api/**', route=>{
    const request=route.request(), path=new URL(request.url()).pathname;
    if (path === '/api/settings' && request.method()==='GET') return route.fulfill({json:{settings:state}});
    if (path === '/api/settings' && request.method()==='PATCH') {
      const patch=request.postDataJSON(); writes.push(patch);
      if(reject) return route.fulfill({status:503,json:{error:'simulated locale save failure'}});
      state={...state,...patch}; return route.fulfill({json:{settings:state}});
    }
    return request.method()==='GET' ? route.continue() : route.abort('blockedbyclient');
  });
  const button=(scope,label)=>scope.getByRole('button',{name:label,exact:true});
  const language=(locale)=>page.getByRole('group',{name:locale==='en-US'?'Language':'界面语言',exact:true});
  const view=async(locale,mark)=>{
    await language(locale).waitFor();
    const doc=await page.locator('html').getAttribute('lang');
    if(doc!==locale) mismatches.push({mark,actual:doc,expected:locale});
  };
  const inSettings=async(locale)=>{await button(page,locale==='en-US'?'Settings':'设置').click();};
  try{
    await page.goto(url); await inSettings(browserLocale); await view(browserLocale,'system startup');
    const opposite=browserLocale==='en-US'?'zh-CN':'en-US';
    const otherButton=button(language(browserLocale),opposite==='en-US'?'English':'中文');
    await otherButton.click(); await view(opposite,'explicit selection');
    await page.reload(); await inSettings(opposite); await view(opposite,'persisted preference');
    reject=true; const system=button(language(opposite),opposite==='en-US'?'System':'跟随系统');
    const response=page.waitForResponse(r=>r.url()===url+'/api/settings' && r.status()===503);
    await system.click(); await response; await view(opposite,'rollback after failed switch');
    reject=false; await system.click(); await view(browserLocale,'system restored');
    assert.deepEqual(writes,[{locale:opposite},{locale:'system'},{locale:'system'}]);
    assert.deepEqual(errors,[]); assert.deepEqual(mismatches,[],browserLocale+' visible UI and document language disagree');
    console.log('Document locale '+browserLocale+': OS preference, explicit switch, reload, rejected save rollback and successful retry all agree');
  } finally { await page.close(); }
}
