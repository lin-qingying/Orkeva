import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const names={
 'en-US':{settings:'Settings',section:'Canvas & Execution',rounds:'Max auto-fix rounds',pattern:/^Add pattern/,restore:'Restore saved value: Max auto-fix rounds',retryRounds:'Retry auto-fix rounds',roundsFailure:'Could not save auto-fix rounds',retryPattern:'Retry protected pattern change',discardPattern:'Discard failed pattern change',patternFailure:'Could not save protected pattern change',add:'Add',network:'Network & Proxy',remove:'Remove pattern '},
 'zh-CN':{settings:'设置',section:'画布与执行',rounds:'测试失败自动修复最大轮次',pattern:/^新增拦截命令片段/,restore:'恢复已保存值：测试失败自动修复最大轮次',retryRounds:'重试保存自动修复轮次',roundsFailure:'无法保存自动修复轮次',retryPattern:'重试保存拦截规则',discardPattern:'放弃失败的规则修改',patternFailure:'无法保存拦截规则修改',add:'添加',network:'网络与出站代理',remove:'移除规则 '},
};
const initialPattern='qa-fixture-existing-inert-marker',firstPattern='qa-fixture-proposed-inert-marker',nextPattern='qa-fixture-newer-inert-marker';

async function exercise(browser,{url,locale,legacy}){
 const zh=locale==='zh-CN',l=names[locale],page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const {settings:original}=await (await page.request.get(url+'/api/settings')).json();
 let settings={...original,locale,appearance:{...original.appearance,startupBehavior:'new_task',reduceMotion:true},
  guardrails:{...original.guardrails,maxAutoFixRounds:3,blockedCommandPatterns:[initialPattern]}};
 const writes=[],held=[],denied=[],errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.addInitScript(()=>{window.qaGuardrailReceipts=[];const json=Response.prototype.json;Response.prototype.json=function(...args){const result=json.apply(this,args),ticket=this.headers.get('X-QA-Guardrail');if(ticket)void result.then(()=>setTimeout(()=>window.qaGuardrailReceipts.push(ticket),0));return result;};});
 await page.route('**/api/**',async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
  if(m==='GET'){
   if(p==='/api/settings')return route.fulfill({json:{settings}});
   if(p==='/api/projects')return route.fulfill({json:{projects:[]}});
   if(p==='/api/tasks')return route.fulfill({json:{tasks:[]}});
   if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
   if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
   if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
   return route.fulfill({status:404,json:{}});
  }
  if(m==='PATCH'&&p==='/api/settings'){
   const patch=req.postDataJSON();writes.push(patch);const ticket=writes.length,h=Promise.withResolvers();held.push(h);const response=await h.promise;
   if(response===200)settings={...settings,guardrails:{...settings.guardrails,...patch.guardrails}};
   return route.fulfill({status:response===200||response==='weak'?200:response,headers:{'X-QA-Guardrail':String(ticket)},json:response===200||response==='weak'?{settings}:{error:'Synthetic private failure detail'}});
  }
  denied.push([m,p]);return route.fulfill({status:409,json:{error:'Synthetic fixture rejects every other operation'}});
 });
 const dialog=page.getByRole('dialog',{name:l.settings,exact:true}),rounds=()=>dialog.getByRole('spinbutton',{name:l.rounds,exact:true}),pattern=()=>dialog.getByPlaceholder(l.pattern);
 const waitWrites=async n=>{const deadline=Date.now()+8000;while(writes.length<n&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n,JSON.stringify(writes));};
 const finish=async (n,response)=>{held[n-1].resolve(response);await page.waitForFunction(ticket=>window.qaGuardrailReceipts.includes(ticket),String(n));await paint(page);};
 const malformed=async()=>{await rounds().click();await page.keyboard.press('Control+a');await page.keyboard.type('4e');assert.equal(await rounds().inputValue(),'');assert(await rounds().evaluate(el=>el.validity.badInput));await page.keyboard.press('Tab');await paint(page);};
 const open=async()=>{await btn(page,l.settings).click();await btn(dialog,l.section).click();await rounds().waitFor();};
 const seedSelection=async field=>{await field.focus();await field.press('End');await field.press('Shift+ArrowLeft');await field.press('Shift+ArrowLeft');return field.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]);};
 const expectSelection=async(field,value,selection)=>assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,el===document.activeElement]),[value,...selection,true]);
 const patternError=()=>dialog.getByRole('alert').filter({hasText:l.patternFailure});
 const roundsError=()=>dialog.getByRole('alert').filter({hasText:l.roundsFailure});
 try{
  await page.goto(url);await open();assert.equal(await rounds().inputValue(),'3');
  await malformed();
  if(legacy){
   await waitWrites(1);assert.deepEqual(writes[0],{guardrails:{maxAutoFixRounds:1}});await finish(1,200);assert.equal(await rounds().inputValue(),'1');
   await pattern().fill(firstPattern);await pattern().press('Enter');await waitWrites(2);
   assert.equal(await pattern().inputValue(),'');await finish(2,503);assert.equal(await pattern().inputValue(),'');assert.equal(await dialog.getByText(firstPattern,{exact:true}).count(),0);
   console.log(locale,'RED malformed native badInput converted 3→1; protected pattern cleared on submit, 503 removed attempted rule/draft',JSON.stringify(writes));return;
  }
  assert.equal(writes.length,0);assert.equal(await rounds().getAttribute('aria-invalid'),'true');
  const invalid=await rounds().evaluate(el=>[el.value,el.validity.badInput]);assert.deepEqual(invalid,['',true]);
  await btn(dialog,l.restore).click();assert.equal(await rounds().inputValue(),'3');assert.equal(await rounds().getAttribute('aria-invalid'),null);assert.equal(writes.length,0);
  // Empty, out of range and fractional are not valid edits.
  for(const value of ['','0','7','2.5']){
   await rounds().fill(value);await page.keyboard.press('Tab');await paint(page);
   assert.equal(await rounds().getAttribute('aria-invalid'),'true');assert.equal(writes.length,0);
  }
  await rounds().fill('4');await page.keyboard.press('Tab');await waitWrites(1);
  assert.deepEqual(writes[0],{guardrails:{maxAutoFixRounds:4}});
  await rounds().fill('5');await rounds().focus();const newer=await rounds().elementHandle();
  await finish(1,200);assert(await newer.evaluate(el=>el===document.activeElement&&el.value==='5'));
  await rounds().press('Enter');await waitWrites(2);await finish(2,503);await roundsError().waitFor();assert.equal(await rounds().inputValue(),'5');
  await rounds().focus();await page.keyboard.press('Tab');await paint(page);assert.equal(writes.length,2);
  await btn(dialog,l.network).click();await btn(dialog,l.section).click();await roundsError().waitFor();assert.equal(await rounds().inputValue(),'5');assert.equal(writes.length,2);
  await btn(dialog,l.retryRounds).click();await waitWrites(3);await finish(3,'weak');await roundsError().waitFor();assert.equal(await rounds().inputValue(),'5');
  await btn(dialog,l.retryRounds).click();await waitWrites(4);await finish(4,200);await roundsError().waitFor({state:'hidden'});assert.equal(await rounds().inputValue(),'5');
  // Native malformed newer draft must survive an older valid acknowledgement.
  await rounds().fill('6');await rounds().press('Enter');await waitWrites(5);await malformed();
  assert.equal(writes.length,5);await finish(5,200);assert.equal(await rounds().getAttribute('aria-invalid'),'true');
  assert(await rounds().evaluate(el=>el.validity.badInput));await btn(dialog,l.restore).click();assert.equal(await rounds().inputValue(),'6');
  // Real composing Return must not perform a write or dismiss a live text edit.
  await pattern().fill(firstPattern);await pattern().press('End');
  const cdp=await page.context().newCDPSession(page);
  try{await cdp.send('Input.imeSetComposition',{text:'中',selectionStart:1,selectionEnd:1});assert.equal(await pattern().inputValue(),firstPattern+'中');await page.keyboard.press('Enter');await paint(page);assert.equal(writes.length,5);assert((await pattern().inputValue()).startsWith(firstPattern));await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});}
  finally{await cdp.detach();}
  await pattern().fill(firstPattern);const originalSelection=await seedSelection(pattern());await pattern().press('Enter');await waitWrites(6);
  await expectSelection(pattern(),firstPattern,originalSelection);assert.equal(await dialog.getByText(firstPattern,{exact:true}).count(),0,'unconfirmed rule appears saved');
  await finish(6,503);await patternError().waitFor();await expectSelection(pattern(),firstPattern,originalSelection);assert.equal(await dialog.getByText(firstPattern,{exact:true}).count(),0);
  // Retry old submitted pattern and type different newer text while it awaits ACK.
  await btn(dialog,l.retryPattern).click();await waitWrites(7);await pattern().fill(nextPattern);const nextSelection=await seedSelection(pattern());
  await pattern().press('Enter');await paint(page);assert.equal(writes.length,7);
  await finish(7,200);await dialog.getByText(firstPattern,{exact:true}).waitFor();await expectSelection(pattern(),nextPattern,nextSelection);
  assert.equal(await patternError().count(),0);
  await pattern().press('Enter');await waitWrites(8);await finish(8,'weak');await patternError().waitFor();await expectSelection(pattern(),nextPattern,nextSelection);
  await btn(dialog,l.retryPattern).click();await waitWrites(9);await finish(9,200);await dialog.getByText(nextPattern,{exact:true}).waitFor();assert.equal(await pattern().inputValue(),'');
  // The sibling remove shares the same collection authority and does not lose input.
  await pattern().fill('qa-fixture-unsubmitted-inert-marker');
  await btn(dialog,l.remove+firstPattern).click();await waitWrites(10);await finish(10,503);await patternError().waitFor();
  assert(await dialog.getByText(firstPattern,{exact:true}).isVisible());assert.equal(await pattern().inputValue(),'qa-fixture-unsubmitted-inert-marker');
  // Navigate away and back while a failure remains; it must retain both input and retry.
  await btn(dialog,l.network).click();await btn(dialog,l.section).click();await patternError().waitFor();assert.equal(await pattern().inputValue(),'qa-fixture-unsubmitted-inert-marker');
  await btn(dialog,l.retryPattern).click();await waitWrites(11);await finish(11,200);await dialog.getByText(firstPattern,{exact:true}).waitFor({state:'hidden'});assert.equal(await pattern().inputValue(),'qa-fixture-unsubmitted-inert-marker');
  await btn(dialog,l.remove+nextPattern).click();await waitWrites(12);await finish(12,503);await patternError().waitFor();
  await btn(dialog,l.discardPattern).click();await patternError().waitFor({state:'hidden'});
  assert(await dialog.getByText(nextPattern,{exact:true}).isVisible());assert.equal(await pattern().inputValue(),'qa-fixture-unsubmitted-inert-marker');assert.equal(writes.length,12);
  assert.deepEqual(writes.slice(0,5).map(p=>p.guardrails.maxAutoFixRounds),[4,5,5,5,6]);
  const added=[initialPattern,firstPattern],both=[...added,nextPattern],removed=[initialPattern,nextPattern];
  assert.deepEqual(writes.slice(5).map(p=>p.guardrails.blockedCommandPatterns),[added,added,both,both,removed,removed,[initialPattern]]);
  assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);assert.equal(await page.getByText('Synthetic private failure detail',{exact:true}).count(),0);
  console.log(locale,'GREEN strict native number validation/restore, scoped late ACK and retry; inert pattern exact draft/caret, confirmed-only list, weak and failed receipt explicit recovery; remove sibling and navigation preserved');
 }finally{for(const h of held)h.resolve(409);await page.close();}
}
export async function exerciseCanvasGuardrailDrafts(browser,{url},{legacy=false}={}){
 for(const locale of Object.keys(names))await exercise(browser,{url,locale,legacy});
}
