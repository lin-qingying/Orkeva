import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderModelEntrySchema, ProviderPresetSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
async function exercise(browser,{url,locale,legacy}){
 const zh=locale==='zh-CN',t=(en,cn)=>zh?cn:en;
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const preset=ProviderPresetSchema.parse({id:'fixture-regional',name:'Synthetic regional preset',primaryProtocol:'chat',
   note:'Fixture routing only',noteZh:'合成模板说明',endpoints:{chat:url+'/initial'},noKeyRequired:true,
   regions:[{id:'east',name:'Fixture region East',endpoints:{chat:url+'/east'}},{id:'west',name:'Fixture region West',endpoints:{chat:url+'/west'}}]});
 const catalog=[['batch-alpha','Batch family Alpha'],['batch-beta','Batch family Beta'],['unrelated','Other model']].map(([id,displayName])=>ProviderModelEntrySchema.parse({id,displayName,source:'fetched',picked:false}));
 const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()==='GET'){
     if(p==='/api/settings')return route.fulfill({json:{settings}});
     if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
     if(p==='/api/providers/presets')return route.fulfill({json:{presets:[preset]}});
     if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
     if(p==='/api/tasks')return route.fulfill({json:{tasks:[]}});
     if(p==='/api/projects')return route.fulfill({json:{projects:[]}});
     return route.fulfill({status:404,json:{}});
   }
   writes.push({p,method:req.method(),body:req.postDataJSON()});
   if(req.method()==='POST'&&/^\/api\/providers\/prov_[^/]+\/fetch-models$/.test(p)){
     assert.equal(req.postDataJSON().endpoints.chat,url+'/west');
     return route.fulfill({json:{result:{ok:true,protocol:'chat',endpointTested:url+'/west',latencyMs:1,message:'Synthetic intercepted discovery',fetchedModels:catalog}}});
   }
   return route.fulfill({status:409,json:{error:'Synthetic fixture blocks all other writes and live provider connections'}});
 });
 const seen=[];
 const prove=async(button,name)=>{
   await button.waitFor();
   const evidence=await button.evaluate(el=>({shared:el.classList.contains('orkeva-action-button'),shortcut:el.getAttribute('aria-keyshortcuts'),title:el.getAttribute('title')}));
   seen.push({name,...evidence});
   if(!legacy)assert.deepEqual(evidence,{shared:true,shortcut:null,title:null},name+' not shared');
 };
 const activate=async(control)=>{await control.focus();await page.keyboard.press('Enter');await paint(page);};
 try{
   await page.goto(url);
   await btn(page,t('Settings','设置')).click();
   const dialog=page.getByRole('dialog',{name:t('Settings','设置'),exact:true});
   await btn(dialog,t('Providers & Models','供应商与模型')).click();
   await btn(dialog,t('Add provider','添加供应商')).click();
   const templates=page.getByRole('dialog',{name:t('Add model provider','添加模型供应商'),exact:true});
   const template=templates.getByRole('button',{name:/^Synthetic regional preset/});
   await prove(template,'provider preset');
   assert((await template.innerText()).includes(t(preset.note,preset.noteZh)));
   await activate(template);await templates.waitFor({state:'hidden'});
   const endpoint=dialog.getByRole('textbox',{name:'OpenAI Chat Completions URL',exact:true});await endpoint.waitFor();
   assert.equal(await endpoint.inputValue(),url+'/initial');
   const region=btn(dialog,'Fixture region West');await prove(region,'provider region');await activate(region);
   assert.equal(await endpoint.inputValue(),url+'/west');await focused(page,region);
   assert.deepEqual(writes,[],'template and region are draft-only, not remote actions');
   const fetch=btn(dialog,t('Fetch & pick models','拉取并选择上游模型'));
   await activate(fetch);
   const browserDialog=page.getByRole('dialog',{name:zh?/^选择上游模型 ·/:/^Browse Models ·/});
   await browserDialog.waitFor();
   const search=browserDialog.getByPlaceholder(t('Search model ID or name…','输入关键字快速搜索模型 ID 或别名…'));
   await search.fill('Batch family');
   const add=btn(browserDialog,t('Add all filtered (2)','添加当前筛选全部 (2)'));
   await prove(add,'batch filtered models');
   await activate(add);await add.waitFor({state:'hidden'});
   const focusAfter=await page.evaluate(()=>document.activeElement?.tagName);
   seen.push({name:'batch focus',focusAfter});
   if(!legacy)await focused(page,search);
   await btn(browserDialog,t('Close','关闭')).click();
   await dialog.getByText('Batch family Alpha',{exact:true}).waitFor();
   await dialog.getByText('Batch family Beta',{exact:true}).waitFor();
   assert.equal(await dialog.getByText('Other model',{exact:true}).count(),0);
   assert.equal(writes.length,1);assert.deepEqual(errors,[]);
   console.log(legacy?'LEGACY raw provider template actions':'Shared provider template actions',locale,JSON.stringify(seen),'only one explicitly mocked discovery, no update or save');
 }catch(e){console.error(locale,await page.locator('body').innerText().catch(()=>''),writes,seen);throw e;}
 finally{await page.close();}
}
export async function exerciseProviderTemplateActions(browser,{url},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN'])await exercise(browser,{url,locale,legacy});
}
