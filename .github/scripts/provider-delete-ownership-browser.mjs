import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const names={
 'en-US':{settings:'Settings',providers:'Providers & Models',close:'Close',enable:'Enable provider: ',confirm:'Delete',cancel:'Cancel',retry:'Retry provider deletion: ',failed:'Could not delete provider: ',back:'Back to providers',discard:'Discard & go back',discardTitle:'Discard unsaved provider changes?',name:'Display name'},
 'zh-CN':{settings:'设置',providers:'供应商与模型',close:'关闭',enable:'启用供应商：',confirm:'删除',cancel:'取消',retry:'重试删除供应商：',failed:'无法删除供应商：',back:'返回供应商列表',discard:'放弃并返回',discardTitle:'放弃未保存的供应商修改？',name:'显示名称'},
};
async function exercise(browser,{url,locale,legacy}){
 const zh=locale==='zh-CN',l=names[locale];
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const common='Same account name';
 const make=id=>ProviderConfigSchema.parse({id,name:common,enabled:true,primaryProtocol:'chat',endpoints:{chat:url+'/never'},
  keys:[{id:'hidden-key-'+id,label:'Primary',apiKey:'',hasApiKey:true}],models:[{id:'model',displayName:'Same model',picked:true,source:'manual'}]});
 const a=make('qa-delete-account-alpha'),b=make('qa-delete-account-beta');
 let providers=[a,b];const writes=[],held=[],errors=[],denied=[];
 const target=n=>legacy?common:zh?common+'（供应商 ID：'+[a,b][n-1].id+'）':common+' (provider ID: '+[a,b][n-1].id+')';
 const deleteLabel=name=>zh?'删除供应商「'+name+'」？':'Delete provider "'+name+'"?';
 const settingsDialog=page.getByRole('dialog',{name:l.settings,exact:true});
 const row=name=>settingsDialog.getByRole('button').filter({has:page.getByText(name,{exact:true})});
 const cut=name=>btn(settingsDialog,deleteLabel(name));
 const sw=name=>settingsDialog.getByRole('switch',{name:l.enable+name,exact:true});
 const waitWrites=async n=>{const end=Date.now()+8000;while(writes.length<n&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n,JSON.stringify(writes));};
 const waitReceipt=async n=>{await page.waitForFunction(ticket=>window.qaProviderDeletes.includes(ticket),String(n));await paint(page);};
 page.on('pageerror',error=>errors.push(error.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.addInitScript(()=>{window.qaProviderDeletes=[];const json=Response.prototype.json;Response.prototype.json=function(...args){const result=json.apply(this,args),ticket=this.headers.get('X-QA-Delete');if(ticket)void result.then(()=>setTimeout(()=>window.qaProviderDeletes.push(ticket),0));return result;};});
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
  if(m==='DELETE'&&id){
   writes.push({id,m});const ticket=writes.length,h=Promise.withResolvers();held.push(h);const response=await h.promise;
   if(response.status===200&&response.json.ok===true)providers=providers.filter(p=>p.id!==id);
   return route.fulfill({...response,headers:{'X-QA-Delete':String(ticket)}});
  }
  if(m==='PATCH'&&id){
   const body=req.postDataJSON();writes.push({id,m,body});providers=providers.map(p=>p.id===id?{...p,enabled:body.enabled}:p);
   return route.fulfill({json:{provider:providers.find(p=>p.id===id)},headers:{'X-QA-Delete':String(writes.length)}});
  }
  denied.push([m,p]);return route.fulfill({status:409,json:{error:'Synthetic fixture never permits actual writes'}});
 });
 const open=async()=>{await btn(page,l.settings).click();await btn(settingsDialog,l.providers).click();await sw(target(1)).first().waitFor();};
 const confirmFor=async (name,trigger=cut(name))=>{await trigger.click();const dialog=page.getByRole('dialog',{name:deleteLabel(name),exact:true});await dialog.waitFor();return dialog;};
 const confirm=async name=>{const dialog=await confirmFor(name,legacy?cut(name).first():cut(name));await btn(dialog,l.confirm).click();await dialog.waitFor({state:'hidden'});};
 const error=()=>settingsDialog.getByRole('alert').filter({hasText:l.failed+target(1)});
 try{
  await page.goto(url);await open();
  if(legacy){
   assert.equal(await row(common).count(),2);assert.equal(await cut(common).count(),2);assert.equal(await sw(common).count(),2);
   const duplicateSnapshots=await cut(common).all();assert.equal(await duplicateSnapshots[0].ariaSnapshot(),await duplicateSnapshots[1].ariaSnapshot());assert.equal(await row(common).nth(0).ariaSnapshot(),await row(common).nth(1).ariaSnapshot());
   await confirm(common);await waitWrites(1);assert(!await cut(common).first().isDisabled());
   await confirm(common);await waitWrites(2);
   for(const h of held)h.resolve({status:503,json:{error:'Synthetic private API detail'}});
   await waitReceipt(1);await waitReceipt(2);
   assert.deepEqual(writes,[{id:a.id,m:'DELETE'},{id:a.id,m:'DELETE'}]);assert.equal(errors.length,2);assert.equal(await settingsDialog.getByRole('alert').count(),0);
   console.log(locale,'RED identical visible/AX accounts and destructive dialog; exact same A DELETE twice, both 503 => uncaught errors and no alert',JSON.stringify({writes,errors}));return;
  }
  const aName=target(1),bName=target(2);
  for(const name of [aName,bName]){
   assert.equal(await row(name).count(),1);assert.equal(await cut(name).count(),1);assert.equal(await sw(name).count(),1);
   assert((await row(name).ariaSnapshot()).includes(name));assert((await row(name).innerText()).includes(name));
  }
  const visible=await settingsDialog.innerText();
  for(const id of [a.keys[0].id,b.keys[0].id])assert(!visible.includes(id),'private key account ID leaked');
  const bDialog=await confirmFor(bName);assert((await bDialog.ariaSnapshot()).includes(bName));await btn(bDialog,l.cancel).click();await bDialog.waitFor({state:'hidden'});
  await page.waitForFunction(el=>el===document.activeElement,await cut(bName).elementHandle());assert.deepEqual(writes,[]);
  // A reordered authoritative collection still refers to the exact same public account IDs.
  providers=[b,a];await page.reload({waitUntil:'domcontentloaded'});await open();
  assert(await row(aName).isVisible());assert(await row(bName).isVisible());
  assert(await row(bName).evaluate((el,other)=>Boolean(el.compareDocumentPosition(other)&Node.DOCUMENT_POSITION_FOLLOWING),await row(aName).elementHandle()));
  await confirm(aName);await waitWrites(1);assert(await cut(aName).isDisabled());assert.equal(await cut(aName).getAttribute('aria-busy'),'true');
  await page.waitForFunction(el=>el===document.activeElement,await cut(aName).elementHandle());
  await page.keyboard.press('Enter');await paint(page);assert.equal(writes.length,1);assert.equal(await page.getByRole('dialog',{name:deleteLabel(aName)}).count(),0);
  assert(!await cut(bName).isDisabled());assert(!await sw(bName).isDisabled());
  await sw(bName).click();await waitWrites(2);await waitReceipt(2);assert.equal(await sw(bName).getAttribute('aria-checked'),'false');
  await btn(settingsDialog,l.close).click();await settingsDialog.waitFor({state:'hidden'});await open();
  assert(await cut(aName).isDisabled());assert.equal(await cut(aName).getAttribute('aria-busy'),'true');
  held[0].resolve({status:200,json:{ok:false}});await waitReceipt(1);await error().waitFor();
  assert(!await cut(aName).isDisabled());assert(await row(aName).isVisible());
  const retry=()=>btn(settingsDialog,l.retry+aName);
  const retryDialog=await confirmFor(aName,retry());await btn(retryDialog,l.cancel).click();await retryDialog.waitFor({state:'hidden'});
  await page.waitForFunction(el=>el===document.activeElement,await retry().elementHandle());assert.equal(writes.length,2);
  const retry2=await confirmFor(aName,retry());await btn(retry2,l.confirm).click();await retry2.waitFor({state:'hidden'});await waitWrites(3);
  held[1].resolve({status:503,json:{error:'Synthetic private API detail'}});await waitReceipt(3);await error().waitFor();
  assert(await row(aName).isVisible());assert.equal(await page.getByText('Synthetic private API detail',{exact:true}).count(),0);
  const retry3=await confirmFor(aName,retry());await btn(retry3,l.confirm).click();await retry3.waitFor({state:'hidden'});await waitWrites(4);
  // Navigate to B while A's validated removal is outstanding. A cannot close B's editor or erase its draft.
  await row(bName).click();
  const editor=settingsDialog.getByRole('textbox',{name:l.name,exact:true});await editor.waitFor();
  assert(await settingsDialog.getByText(bName,{exact:true}).isVisible(),'duplicate identity is lost in editor header');
  await editor.fill('Independent unsaved beta draft');await editor.focus();const editing=await editor.elementHandle();
  held[2].resolve({status:200,json:{ok:true}});await waitReceipt(4);
  assert(await editing.evaluate(el=>el.isConnected&&el===document.activeElement&&el.value==='Independent unsaved beta draft'));
  await btn(settingsDialog,l.back).click();const discard=page.getByRole('dialog',{name:l.discardTitle,exact:true});await btn(discard,l.discard).click();await discard.waitFor({state:'hidden'});
  await row(common).waitFor();assert.equal(await row(aName).count(),0);
  assert.equal(await sw(common).getAttribute('aria-checked'),'false');assert.equal(await error().count(),0);
  // An independently confirmed B removal restores focus to the collection when
  // its pending trigger disappears; it does not reuse A's account identity.
  await confirm(common);await waitWrites(5);await page.waitForFunction(el=>el===document.activeElement,await cut(common).elementHandle());
  held[3].resolve({status:200,json:{ok:true}});await waitReceipt(5);
  const heading=settingsDialog.getByRole('heading',{name:zh?'已配置供应商（0）':'Configured providers (0)',exact:true});
  await heading.waitFor();await page.waitForFunction(el=>el===document.activeElement,await heading.elementHandle());
  assert.deepEqual(writes,[{id:a.id,m:'DELETE'},{id:b.id,m:'PATCH',body:{enabled:false}},{id:a.id,m:'DELETE'},{id:a.id,m:'DELETE'},{id:b.id,m:'DELETE'}]);
  assert.deepEqual(errors,[]);assert.deepEqual(denied,[]);
  console.log(locale,'GREEN stable distinct accounts/dialog/editor; A busy no duplicate; B independent; weak200+503 kept A, explicit retry; late success removed only A with B editor draft/focus intact');
 }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture closed'}});await page.close();}
}
export async function exerciseProviderDeleteOwnership(browser,{url},{legacy=false}={}){
 for(const locale of Object.keys(names))await exercise(browser,{url,locale,legacy});
}
