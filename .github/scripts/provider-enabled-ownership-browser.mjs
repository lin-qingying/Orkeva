import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const defer=()=>Promise.withResolvers();
const names={
 'en-US':{settings:'Settings',providers:'Providers & Models',close:'Close',enable:'Enable provider: ',retry:'Retry provider state: ',delete:'Delete provider "',deleteConfirm:'Delete',failed:'Could not save provider state'},
 'zh-CN':{settings:'设置',providers:'供应商与模型',close:'关闭',enable:'启用供应商：',retry:'重试供应商状态：',delete:'删除供应商“',deleteConfirm:'删除',failed:'无法保存供应商状态'},
};
async function exercise(browser,{url,locale,legacy}){
 const zh=locale==='zh-CN',l=names[locale];
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const create=(id,name)=>ProviderConfigSchema.parse({id,name,enabled:true,endpoints:{chat:url+'/never'},models:[{id:'model',displayName:'Synthetic '+name,picked:true,source:'manual'}]});
 const a=create('qa-toggle-a','Alpha provider'),b=create('qa-toggle-b','Beta provider');
 let providers=[a,b],holdA=defer(),holdReenable=defer(),firstA=0;
 const writes=[],errors=[],unknown=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.addInitScript(()=>{
   window.qaProviderEnabledReceipts=[];
   const json=Response.prototype.json;
   Response.prototype.json=function(...args){const result=json.apply(this,args),ticket=this.headers.get('X-QA-Enabled');
     if(ticket)void result.then(()=>setTimeout(()=>window.qaProviderEnabledReceipts.push(ticket),0));return result;};
 });
 await page.route('**/api/**',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
   if(m==='GET'){
     if(p==='/api/settings')return route.fulfill({json:{settings}});
     if(p==='/api/projects')return route.fulfill({json:{projects:[]}});
     if(p==='/api/tasks')return route.fulfill({json:{tasks:[]}});
     if(p==='/api/providers')return route.fulfill({json:{providers}});
     if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
     if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
     return route.fulfill({status:404,json:{}});
   }
   const id=[a.id,b.id].find(id=>p==='/api/providers/'+id);
   if(m==='PATCH'&&id){
     const body=req.postDataJSON();writes.push({id,method:m,body});const ticket=writes.length;
     if(id===a.id&&body.enabled===false&&firstA<(legacy?2:1)){
       firstA++;await holdA.promise;
       return route.fulfill({status:503,headers:{'X-QA-Enabled':String(ticket)},json:{error:'Synthetic provider update rejected'}});
     }
     if(id===a.id&&body.enabled===true){
       await holdReenable.promise;
       return route.fulfill({headers:{'X-QA-Enabled':String(ticket)},json:{provider:{...a,enabled:true}}});
     }
     providers=providers.map(p=>p.id===id?{...p,enabled:body.enabled}:p);
     const current=providers.find(p=>p.id===id);
     // Real endpoint returns a whole provider. Unrelated fields must not be
     // adopted from the narrow enabled action's stale full-config snapshot.
     const response=id===a.id?{...current,name:'Stale full-config name'}:current;
     return route.fulfill({headers:{'X-QA-Enabled':String(ticket)},json:{provider:response}});
   }
   if(m==='DELETE'&&id===a.id){writes.push({id,method:m});providers=providers.filter(p=>p.id!==id);return route.fulfill({json:{ok:true}});}
   unknown.push({p,m});return route.fulfill({status:409,json:{error:'Synthetic fixture blocks all other writes and discovery'}});
 });
 const dialog=page.getByRole('dialog',{name:l.settings,exact:true});
 const sw=p=>dialog.getByRole('switch',{name:l.enable+p.name,exact:true});
 const open=async()=>{await btn(page,l.settings).click();await btn(dialog,l.providers).click();await sw(a).waitFor();};
 const waitWrites=async n=>{const deadline=Date.now()+10000;while(writes.length<n&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n);};
 const settle=async n=>{await page.waitForFunction(ticket=>window.qaProviderEnabledReceipts.includes(ticket),String(n));await paint(page);};
 try{
   await page.goto(url);await open();
   const alpha=sw(a),beta=sw(b);
   await alpha.dblclick();await waitWrites(legacy?2:1);await paint(page);
   const busy=await alpha.getAttribute('aria-busy'),checked=await alpha.getAttribute('aria-checked');
   if(legacy){
     holdA.resolve();await settle(2);
     console.log('LEGACY provider enabled',locale,JSON.stringify({writes,checked,busy,errors,alerts:await dialog.getByRole('alert').count()}));return;
   }
   assert.deepEqual(writes,[{id:a.id,method:'PATCH',body:{enabled:false}}]);
   assert.equal(busy,'true');assert.equal(checked,'true');assert(await alpha.isDisabled());
   await beta.click();await waitWrites(2);await settle(2);
   assert.equal(await beta.getAttribute('aria-checked'),'false');assert.equal(await alpha.getAttribute('aria-checked'),'true');
   assert.equal(await alpha.getAttribute('aria-busy'),'true');
   // A row's pending transport survives closing Settings; B remains independent.
   await btn(dialog,l.close).click();await dialog.waitFor({state:'hidden'});await open();
   assert.equal(await sw(a).getAttribute('aria-busy'),'true');assert(await sw(a).isDisabled());
   holdA.resolve();await settle(1);
   const alert=dialog.getByRole('alert').filter({hasText:l.failed});await alert.waitFor();
   assert.equal(await sw(a).getAttribute('aria-checked'),'true');assert(!await sw(a).isDisabled());
   assert.equal(await sw(b).getAttribute('aria-checked'),'false');assert.equal(await alert.count(),1);
   const retry=btn(dialog,l.retry+a.name);
   await retry.click();await waitWrites(3);await settle(3);
   assert.deepEqual(writes.at(-1),{id:a.id,method:'PATCH',body:{enabled:false}});
   assert.equal(await sw(a).getAttribute('aria-checked'),'false');
   assert.equal(await dialog.getByText('Stale full-config name',{exact:true}).count(),0);
   assert.equal(await alert.count(),0);
   // A late acknowledgement after deliberate synthetic removal cannot restore A
   // or touch B. The backend route itself is blocked/intercepted in every case.
   await sw(a).click();await waitWrites(4);
   const deleteLabel=zh?'删除供应商「'+a.name+'」？':`Delete provider "${a.name}"?`;
   const deleteTrigger=dialog.getByRole('button',{name:deleteLabel,exact:true});
   await deleteTrigger.click();
   const confirm=page.getByRole('dialog',{name:deleteLabel,exact:true});
   await btn(confirm,l.deleteConfirm).click();await waitWrites(5);
   await sw(a).waitFor({state:'hidden'});
   holdReenable.resolve();await settle(4);
   assert.equal(await sw(a).count(),0);assert.equal(await sw(b).getAttribute('aria-checked'),'false');
   assert.equal(await alert.count(),0);assert.deepEqual(errors,[]);assert.deepEqual(unknown,[]);
   console.log('Provider enabled receipt ownership',locale,'rapid pair deduped; checked confirmed and busy; B independent; remount/503 explicit retry; unrelated receipt fields ignored; late A after removal discarded',JSON.stringify(writes));
 }catch(e){console.error(locale,await page.locator('body').innerText().catch(()=>''),writes,errors);throw e;}
 finally{holdA.resolve();holdReenable.resolve();await page.close();}
}
export async function exerciseProviderEnabledOwnership(browser,{url},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN'])await exercise(browser,{url,locale,legacy});
}
