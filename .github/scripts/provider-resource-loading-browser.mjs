import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema, ProviderPresetSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const status={sourceUrl:'https://catalog.example.invalid/',syncedAt:1234567890,modelCount:42,providerCount:1,cacheBytes:20};
const names={
 'en-US':{settings:'Settings',providers:'Providers & Models',pricing:'Model Pricing',close:'Close',configured:'Configured providers (1)',empty:'No providers configured',add:'Add provider',preset:'Add model provider',catalogError:'Could not load the pricing catalog status.',providerError:'Could not load configured providers.',presetError:'Could not load provider templates.',catalogRetry:'Retry pricing catalog status',providerRetry:'Retry configured providers',presetRetry:'Retry provider templates',notSynced:'Catalog not synced yet',noModels:'No enabled model. Sending unavailable.'},
 'zh-CN':{settings:'设置',providers:'供应商与模型',pricing:'模型定价',close:'关闭',configured:'已配置供应商（1）',empty:'尚未配置模型供应商',add:'添加供应商',preset:'添加模型供应商',catalogError:'无法加载价格目录状态。',providerError:'无法加载已配置供应商。',presetError:'无法加载供应商模板。',catalogRetry:'重试价格目录状态',providerRetry:'重试已配置供应商',presetRetry:'重试供应商模板',notSynced:'尚未同步远端价格目录',noModels:'没有可用模型，暂不能发送'},
};
const paths={providers:'/api/providers',presets:'/api/providers/presets',catalog:'/api/catalog/status'};

async function exercise(browser,{url,locale,failed,legacy,race=false}){
 const labels=names[locale],zh=locale==='zh-CN';
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const settings=AppSettingsSchema.parse({locale,roleModels:{assistant:'fixture/bravo'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic confirmed provider',enabled:true,endpoints:{chat:url+'/never'},models:[
   {id:'bravo',displayName:'Bravo',source:'manual',picked:true},{id:'delta',displayName:'Delta',source:'manual',picked:true}]});
 const preset=ProviderPresetSchema.parse({id:'custom',name:'Synthetic template',note:'Read-only template',primaryProtocol:'chat',endpoints:{chat:url+'/never'},noKeyRequired:true});
 const calls={providers:0,presets:0,catalog:0},writes=[],errors=[];
 const received=Promise.withResolvers(), heldCatalog=Promise.withResolvers(), releaseCatalog=Promise.withResolvers();let startupSettled=0;
 page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.addInitScript(()=>{
   window.qaOldCatalogConsumed=false;
   const original=Response.prototype.json;
   Response.prototype.json=function(...args){
     const result=original.apply(this,args);
     if(this.headers.get('X-QA-Old-Catalog'))void result.then(()=>setTimeout(()=>{window.qaOldCatalogConsumed=true;},0));
     return result;
   };
 });
 await page.route('**/api/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(req.method()!=='GET'){
     writes.push({path,method:req.method()});
     if(race&&path==='/api/catalog/sync'&&req.method()==='POST')return route.fulfill({json:{status:{...status,modelCount:99},providers:[{...provider,name:'Synthetic newer synced provider'}]}});
     return route.fulfill({status:409,json:{error:'Synthetic read fixture blocks all mutations and live discovery'}});
   }
   const resource=Object.keys(paths).find(key=>paths[key]===path);
   if(resource){
     const seq=++calls[resource];
     const body=resource==='providers'?{providers:[provider]}:resource==='presets'?{presets:[preset]}:{status};
     if(race&&resource==='catalog'&&seq===2){heldCatalog.resolve();await releaseCatalog.promise;}
     if(resource===failed && seq===1) await route.fulfill({status:503,json:{error:'Synthetic read unavailable'}});
     else await route.fulfill({json:body,...(race&&resource==='catalog'&&seq===2&&{headers:{'X-QA-Old-Catalog':'1'}})});
     if(seq===1&&++startupSettled===3)received.resolve();
     return;
   }
   if(path==='/api/settings')return route.fulfill({json:{settings}});
   if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
   if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
   return route.fulfill({status:404,json:{}});
 });
 try{
   await page.goto(url);await received.promise;await paint(page);
   const bravo=btn(page,'Bravo');
   if(!legacy&&failed!=='providers')await bravo.waitFor();
   const modelBefore=await bravo.isVisible();
   const settingsDialog=page.getByRole('dialog',{name:labels.settings,exact:true});
   await btn(page,labels.settings).click();await btn(settingsDialog,labels.providers).click();await paint(page);
   if(legacy){
      console.log('LEGACY provider resources',locale,JSON.stringify({failed,modelBefore,empty:await settingsDialog.getByText(labels.empty,{exact:true}).isVisible(),provider:await settingsDialog.getByText(provider.name,{exact:true}).isVisible(),calls,captions:await settingsDialog.innerText()}));
      return;
   }
   const resourceError=labels[failed==='catalog'?'catalogError':failed==='providers'?'providerError':'presetError'];
   const retryLabel=labels[failed==='catalog'?'catalogRetry':failed==='providers'?'providerRetry':'presetRetry'];
   const notice=settingsDialog.getByRole('alert').filter({hasText:resourceError});
   await notice.waitFor();
   assert.equal(await settingsDialog.getByText(labels.empty,{exact:true}).count(),0,'unknown is not an empty configured collection');
   if(failed!=='providers'){
     assert(modelBefore,'valid configured model lost because another resource failed');
     assert(await settingsDialog.getByText(provider.name,{exact:true}).isVisible());
     assert(await settingsDialog.getByText(labels.configured,{exact:true}).isVisible());
   } else assert.equal(await settingsDialog.getByText(labels.configured,{exact:true}).count(),0,'unknown count displayed');
   if(failed==='presets'){
     await btn(settingsDialog,labels.add).click();
     const presetDialog=page.getByRole('dialog',{name:labels.preset,exact:true});
     await presetDialog.getByRole('alert').filter({hasText:resourceError}).waitFor();
     await btn(presetDialog,retryLabel).click();
     await presetDialog.getByText(preset.name,{exact:true}).waitFor();
     await btn(presetDialog,labels.close).click();
   }else if(failed==='catalog'){
     await btn(settingsDialog,labels.pricing).click();
     await settingsDialog.getByRole('alert').filter({hasText:resourceError}).waitFor();
     assert.equal(await settingsDialog.getByText(labels.notSynced,{exact:true}).count(),0);
     assert(await settingsDialog.getByText(provider.name,{exact:true}).isVisible());
     await btn(settingsDialog,retryLabel).click();
     if(race){
       await heldCatalog.promise;
       // Only this explicit synthetic click may call the sync endpoint; all
       // network stays intercepted. Its newer receipt supersedes held GET.
       await btn(settingsDialog,zh?'立即同步最新价格':'Sync latest pricing').click();
       await settingsDialog.getByText(zh?/已索引 99 个模型/:/99 models indexed/).waitFor();
       await settingsDialog.getByText('Synthetic newer synced provider',{exact:true}).waitFor();
       const stale=page.waitForResponse(r=>new URL(r.url()).pathname===paths.catalog&&r.request().method()==='GET');
       releaseCatalog.resolve();const response=await stale;await response.finished();await page.waitForFunction(()=>window.qaOldCatalogConsumed===true);await paint(page);
       assert(await settingsDialog.getByText(zh?/已索引 99 个模型/:/99 models indexed/).isVisible());
       assert(await settingsDialog.getByText('Synthetic newer synced provider',{exact:true}).isVisible());
       assert.equal(await settingsDialog.getByText(zh?/已索引 42 个模型/:/42 models indexed/).count(),0);
     }else await settingsDialog.getByText(zh?/已索引 42 个模型/:/42 models indexed/).waitFor();
   }else{
     await btn(settingsDialog,retryLabel).click();
     await settingsDialog.getByText(labels.configured,{exact:true}).waitFor();
   }
   assert.deepEqual(calls,{providers:failed==='providers'?2:1,presets:failed==='presets'?2:1,catalog:failed==='catalog'?2:1});
   assert.deepEqual(writes,race?[{path:'/api/catalog/sync',method:'POST'}]:[]);assert.deepEqual(errors,[]);
   await btn(settingsDialog,labels.close).click();await bravo.waitFor();
   await bravo.click();
   const list=page.getByRole('dialog',{name:zh?'选择模型':'Select model',exact:true});
   await list.getByRole('option',{name:'Delta',exact:true}).waitFor();
   await list.getByRole('option',{name:'Bravo',exact:true}).click();
   console.log('Provider independent resource loading',locale,failed,JSON.stringify(calls),race?'held old GET cannot roll back explicitly intercepted newer sync':'known models/presets/status survive; only failed GET retried; no model or catalog sync');
 }catch(e){console.error(locale,failed,await page.locator('body').innerText().catch(()=>''));throw e;}
 finally{releaseCatalog.resolve();await page.close();}
}
export async function exerciseProviderResourceLoading(browser,{url},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN']){
   for(const failed of legacy?['catalog']:['catalog','providers','presets'])await exercise(browser,{url,locale,failed,legacy});
   if(!legacy)await exercise(browser,{url,locale,failed:'catalog',race:true,legacy});
 }
}
