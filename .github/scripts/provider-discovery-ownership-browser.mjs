import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const providerId = 'qa-provider-discovery-owner';
const providerName = 'QA discovery owner';
const endpointA = 'http://127.0.0.1:1/fixture-a';
const endpointB = 'http://127.0.0.1:1/fixture-b';
const endpointResponses = 'http://127.0.0.1:1/fixture-responses';
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const labels = {
  'en-US': { settings:'Settings', providers:'Providers & Models', close:'Close', fetch:'Fetch & pick models',
    browse:/^Browse models \(/, catalog:/^Browse Models ·/, connected:/^Connected \(/, pending:'Fetching upstream models…',
    refresh:'Refresh', name:'Display name', primary:'Primary protocol', back:'Back to providers',
    discardDialog:'Discard unsaved provider changes?', discard:'Discard & go back' },
  'zh-CN': { settings:'设置', providers:'供应商与模型', close:'关闭', fetch:'拉取并选择上游模型',
    browse:/^浏览上游模型（?\s*\(/, catalog:/^选择上游模型 ·/, connected:/^连接成功（/, pending:'正在从上游接口拉取可用模型列表…',
    refresh:'重新拉取', name:'显示名称', primary:'主通信协议', back:'返回供应商列表',
    discardDialog:'放弃未保存的供应商修改？', discard:'放弃并返回' },
};
const model = id => ({ id, displayName:id, maker:'Synthetic', source:'fetched', metadataSource:'upstream',
  userEdited:false, picked:false, modalities:{input:['text'],output:['text']}, capabilities:{},
  reasoningConfig:{supportedEfforts:[],defaultEffort:''}, limit:{} });

function provider() {
  return { id:providerId, name:providerName, enabled:true, primaryProtocol:'chat',
    endpoints:{chat:endpointA,responses:endpointResponses,anthropic:'',gemini:''}, keys:[],
    keyRoutingStrategy:'priority', authHeader:'auto', customHeaders:{}, extraBody:'', proxyMode:'direct', proxyUrl:'',
    timeoutMs:60000, maxConcurrency:4, maxRetries:2, streamEnabled:true, priceRate:1, models:[] };
}

async function fixture(browser, url, locale, options) {
  const page = await makeIsolatedPage(browser,url,{ locale, ...options });
  const initial = await page.request.get(url+'/api/settings');
  assert(initial.ok(),await initial.text());
  const {settings:original} = await initial.json();
  const path = '/api/providers/'+providerId+'/fetch-models';
  const requests = [], blocked=[], errors=[], pending=new Set();
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(path=>{
    window.__qaDiscoveryDecoded=[];
    const originalJson=Response.prototype.json;
    Response.prototype.json=function(...args) {
      const decoded=originalJson.apply(this,args);
      if(new URL(this.url,location.href).pathname===path) {
        void decoded.then(value=>setTimeout(()=>window.__qaDiscoveryDecoded.push(value.result?.message ?? value.error),0),()=>{});
      }
      return decoded;
    };
  },path);
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(), pathname=new URL(req.url()).pathname;
    if(req.method()==='GET') {
      if(pathname==='/api/settings') return route.fulfill({json:{settings:{...original,locale,filePickerProvider:'orkeva',appearance:{...original.appearance,reduceMotion:true}}}});
      if(pathname==='/api/providers') return route.fulfill({json:{providers:[provider()]}});
      return route.continue();
    }
    if(req.method()!=='POST'||pathname!==path) {
      blocked.push([req.method(),pathname]);
      return route.fulfill({status:409,json:{error:'All nonsynthetic writes blocked'}});
    }
    const body=req.postDataJSON();
    const receive=Promise.withResolvers();
    const seq=requests.length;
    const entry={body,seq,release:receive.resolve};
    pending.add(entry);requests.push(entry);
    const answer=await receive.promise;
    pending.delete(entry);
    return route.fulfill(answer);
  });
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const l=labels[locale];
  await button(page,l.settings).click();
  const settings=page.getByRole('dialog',{name:l.settings,exact:true});
  await button(settings,l.providers).click();
  await settings.getByRole('button',{name:new RegExp('^'+providerName)}).click();
  const endpoint=settings.getByRole('textbox',{name:'OpenAI Chat Completions URL',exact:true});
  const name=settings.getByRole('textbox',{name:l.name,exact:true});
  const fetch=button(settings,l.fetch);
  const browse=settings.getByRole('button',{name:l.browse});
  const catalog=page.getByRole('dialog',{name:l.catalog});
  const close=async()=>{ await button(catalog,l.close).click(); await catalog.waitFor({state:'hidden'}); };
  async function start(trigger=fetch) {
    const count=requests.length;
    await trigger.click();
    await page.waitForFunction(()=>document.querySelector('[role=dialog]'));
    await catalog.waitFor();
    const deadline=Date.now()+10000;
    while(requests.length===count&&Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(requests.length,count+1,'exactly one discovery request');
    return requests[count];
  }
  async function settle(entry,id,status=200) {
    const msg='discovery-fixture-'+entry.seq+'-'+id;
    const data=status===200?{result:{ok:true,protocol:entry.body.primaryProtocol,
      endpointTested:entry.body.endpoints[entry.body.primaryProtocol],latencyMs:7,message:msg,fetchedModels:[model(id)]}}
      :{result:{ok:false,protocol:entry.body.primaryProtocol,endpointTested:'',latencyMs:0,message:msg}};
    entry.release({status:200,json:data});
    await page.waitForFunction(msg=>window.__qaDiscoveryDecoded.includes(msg),msg);
    await paint(page);
    return msg;
  }
  const rendered=id=>catalog.getByRole('button',{name:new RegExp('^'+id+'(?:\\s|$)')});
  const selected=id=>settings.getByRole('group',{name:id,exact:true});
  return {page,l,settings,endpoint,name,fetch,browse,catalog,close,start,settle,rendered,selected,requests,blocked,errors,
    async finish() {
      for(const entry of pending) entry.release({status:409,json:{error:'Fixture cleanup'}});
      assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
      await page.close();
    }};
}

export async function exerciseProviderDiscoveryOwnership(browser,{url}) {
  for(const [locale,options] of [
    ['en-US',{viewport:{width:1280,height:820}}],
    ['zh-CN',{viewport:{width:392,height:820},hasTouch:true,isMobile:true}],
  ]) {
    const f=await fixture(browser,url,locale,options);
    const {page,l,settings,endpoint,name,fetch,browse,catalog,close,start,settle,rendered,selected}=f;
    try {
      const a=await start();
      assert.equal(a.body.endpoints.chat,endpointA);
      await close();
      await endpoint.fill(endpointB);
      await settle(a,'stale-A-never-add');
      // The legacy artifact actually offers the old upstream model for B,
      // not merely an incorrect loading flag. Certify that negative path.
      if(await browse.isVisible()) {
        await browse.click();
        await catalog.getByText(l.connected).waitFor();
        await rendered('stale-A-never-add').click();
        await close();
        await selected('stale-A-never-add').waitFor();
        console.log(locale,'old A result shown Connected and actually added to B');
        assert.fail('old discovery response gained authority over a newer connection');
      }
      assert(await fetch.isEnabled());
      const b=await start();
      assert.equal(b.body.endpoints.chat,endpointB);
      await settle(b,'current-B');
      await catalog.getByText(l.connected).waitFor();
      await rendered('current-B').click();
      await close();
      await selected('current-B').waitFor();

      await name.fill('QA renamed without connection change');
      const requestCount=f.requests.length;
      await browse.click();
      await rendered('current-B').waitFor();
      assert.equal(f.requests.length,requestCount);
      const failed=await start(button(catalog,l.refresh));
      await catalog.getByText(l.pending,{exact:true}).waitFor();
      assert.equal(await rendered('current-B').count(),0,'old catalog remained actionable while refresh pending');
      const failure=await settle(failed,'current-B-failure',503);
      await catalog.getByRole('alert').getByText(failure).waitFor();
      assert.equal(await catalog.getByText(l.connected).count(),0);
      assert.equal(await rendered('current-B').count(),0);
      await close();
      await selected('current-B').waitFor();

      // A -> B -> A must still revoke the first request, not merely compare
      // the final text to its original value. Its completion must not end
      // the newer pending state or repopulate metadata.
      await endpoint.fill(endpointA);
      const revisitedOld=await start();
      await close();
      await endpoint.fill(endpointB);
      await endpoint.fill(endpointA);
      assert(await fetch.isEnabled());
      const revisitedFresh=await start();
      assert.equal(revisitedFresh.body.endpoints.chat,endpointA);
      await settle(revisitedOld,'stale-A-ABA');
      await catalog.getByText(l.pending,{exact:true}).waitFor();
      assert.equal(await rendered('stale-A-ABA').count(),0);
      assert.equal(await catalog.getByText(l.connected).count(),0);
      await settle(revisitedFresh,'current-A-ABA');
      await rendered('current-A-ABA').click();
      await close();
      await selected('current-A-ABA').waitFor();
      await selected('current-B').waitFor();

      // A different protocol is a different discovery owner even with its
      // preexisting URL; an unrelated name edit has already preserved picks.
      await settings.getByRole('combobox',{name:l.primary,exact:true}).click();
      await page.getByRole('option',{name:'OpenAI Responses',exact:true}).click();
      assert(await fetch.isEnabled());
      const responses=await start();
      assert.equal(responses.body.primaryProtocol,'responses');
      assert.equal(responses.body.endpoints.responses,endpointResponses);
      await settle(responses,'responses-fresh');
      await rendered('responses-fresh').waitFor();
      assert.equal(await rendered('current-A-ABA').count(),0);
      await close();
      await selected('current-A-ABA').waitFor();
      await selected('current-B').waitFor();
      // A pending error from a deliberately abandoned editor must not
      // announce itself over a clean subsequent editor or take its focus.
      await browse.click();
      const abandoned=await start(button(catalog,l.refresh));
      await close();
      await button(settings,l.back).click();
      const discard=page.getByRole('dialog',{name:l.discardDialog,exact:true});
      await button(discard,l.discard).click();
      await discard.waitFor({state:'hidden'});
      await settings.getByRole('button',{name:new RegExp('^'+providerName)}).click();
      await name.fill('QA fresh editor draft');
      const latestName=await name.elementHandle();
      const lateError=await settle(abandoned,'abandoned-editor-error',503);
      assert.equal(await page.getByText(lateError,{exact:true}).count(),0);
      assert.equal(await name.inputValue(),'QA fresh editor draft');
      assert(await page.evaluate(node=>node.isConnected&&document.activeElement===node,latestName));
      assert(await fetch.isEnabled());
      assert.equal(f.requests.length,7);
      console.log(locale,'provider discovery request ownership: old endpoint/ABA rejected; explicit picks survive; pending/error truthful; protocol reset');
    } finally { await f.finish(); }
  }
}
