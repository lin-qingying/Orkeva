import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));

export async function exerciseMacroRecordingOwner(browser,{url},{legacy=false}={}){
 for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
  const zh=locale==='zh-CN', page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},hasTouch:zh,reducedMotion:'reduce'});
  const labels={settings:zh?'设置':'Settings',bindings:zh?'快捷键':'Keybindings',more:zh?'更多快捷键操作':'More shortcut actions',
   panel:zh?'命令宏':'Command macros',record:zh?'录制命令':'Record commands',stop:zh?'停止录制':'Stop recording',
   cancel:zh?'取消录制':'Cancel recording',discard:zh?'舍弃录制草稿':'Discard recording draft',save:zh?'保存':'Save',
   manual:zh?'保留手动步骤':'Keep manual steps',recorded:zh?'使用录制步骤':'Use recorded steps',
   name:zh?'宏名称':'Macro name',steps:zh?'有序命令步骤（JSON）':'Ordered command steps (JSON)'};
  const path='/api/settings', existing=[{id:'route.fixture',name:'Route macro',steps:[{id:'toggleSidebar'}]},
   {id:'other.fixture',name:'Other macro',steps:[{id:'toggleSidebar'}]}];
  const recordedTwice=[{id:'toggleSidebar'},{id:'toggleSidebar'}];
  const initial=await(await page.request.get(url+path)).json();
  let settings={...initial.settings,locale,appearance:{...initial.settings.appearance,startupBehavior:'new_task',reduceMotion:true},
   keymap:{version:1,user:[],profiles:[],workspaces:[],macros:existing}};
  const writes=[],denied=[],errors=[];let held,replaceOnReset=false,resetCount=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(p===path&&req.method()==='GET')return route.fulfill({json:{settings}});
   if(req.method()==='GET')return route.fulfill({json:p==='/api/projects'?{projects:[]}:p==='/api/tasks'?{tasks:[]}:{}});
   if(p===path+'/reset'&&req.method()==='POST'&&replaceOnReset){
    // A simulated authoritative concurrent settings change, not a real reset
    // or filesystem action. The recording target's ID has been reused.
    replaceOnReset=false;resetCount++;
    settings={...settings,keymap:{...settings.keymap,macros:settings.keymap.macros.map(m=>
      m.id==='route.fixture'?{...m,name:'External replacement',steps:[{id:'toggleAssistant'}]}:m)}};
    return route.fulfill({json:{settings}});
   }
   if(p===path&&req.method()==='PATCH'){
    const patch=req.postDataJSON();writes.push(patch);
    const current=held;held=null;if(current){current.seen.resolve(patch);const status=await current.reply.promise;
     if(status!==200)return route.fulfill({status,json:{error:'synthetic rejected macro save'}});
    }
    settings={...settings,...patch};return route.fulfill({json:{settings}});
   }
   denied.push([req.method(),p]);return route.fulfill({status:409,json:{error:'No real operation allowed'}});
  });
  const panel=page.getByRole('dialog',{name:labels.panel,exact:true});
  const dialog=page.getByRole('dialog',{name:labels.settings,exact:true});
  const select=panel.getByRole('combobox',{name:labels.panel,exact:true}),name=panel.getByRole('textbox',{name:labels.name,exact:true}),
   steps=panel.getByRole('textbox',{name:labels.steps,exact:true}),save=btn(panel,labels.save);
  const state=async()=>({target:await select.inputValue(),name:await name.inputValue(),steps:JSON.parse(await steps.inputValue()),recording:await btn(panel,labels.stop).count()>0});
  const open=async()=>{
   await page.keyboard.press('Control+,');await dialog.waitFor();
   if(!(await btn(dialog,labels.more).isVisible()))await btn(dialog,labels.bindings).click();
   await btn(dialog,labels.more).click();await page.getByRole('menuitem',{name:labels.panel,exact:true}).click();await panel.waitFor();
  };
  const close=async()=>{await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});};
  const recordLocal=async()=>{await page.keyboard.press('Control+b');await page.keyboard.press('Control+b');await paint(page);};
  const saveNow=async()=>{
   const ack=page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='PATCH');
   await save.click();const receipt=await ack;assert.equal(receipt.status(),200);await paint(page);
  };
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});await page.locator('textarea').first().waitFor();
   await open();await select.selectOption('route.fixture');await name.fill('Edited route before recording');await btn(panel,labels.record).click();
   const start=await state();assert.equal(start.target,'route.fixture');assert.equal(start.name,'Edited route before recording');
   await close();await recordLocal();await open();
   const reopened=await state();
   if(legacy){
    assert.deepEqual(reopened,{target:'',name:'',steps:[],recording:true});
    await btn(panel,labels.stop).click();const lost=await state();
    assert.equal(lost.target,'');assert.equal(lost.name,'');assert.deepEqual(lost.steps,recordedTwice);
    await select.selectOption('route.fixture');assert.deepEqual((await state()).steps,existing[0].steps);
    console.log(locale,width,'RED start/reopen/stop/reselect',JSON.stringify({start,reopened,lost}));
    assert.deepEqual(writes,[]);continue;
   }
   assert.deepEqual(reopened,start);assert(await select.isDisabled(),'recording target can silently switch');
   await btn(panel,labels.stop).click();assert.deepEqual(await state(),{target:'route.fixture',name:start.name,steps:recordedTwice,recording:false});
   await close();await open();assert.deepEqual(await state(),{target:'route.fixture',name:start.name,steps:recordedTwice,recording:false});
   assert(await select.isDisabled());await saveNow();
   const saved=()=>settings.keymap.macros.find(m=>m.id==='route.fixture');
   assert.deepEqual(saved(),{id:'route.fixture',name:start.name,steps:recordedTwice});
   assert.equal(settings.keymap.macros.length,2);await page.waitForFunction(el=>!el.disabled,await select.elementHandle());
   // A genuine manual draft does not get replaced when recording completes.
   await select.selectOption('other.fixture');await name.fill('Manual before recording');await steps.fill('[{"id":"toggleAssistant"}]');
   await btn(panel,labels.record).click();await steps.fill('[{"id":"toggleSidebar"},{"id":"toggleAssistant"}]');
   await close();await recordLocal();await open();await btn(panel,labels.stop).click();
   assert.deepEqual((await state()).steps,[{id:'toggleSidebar'},{id:'toggleAssistant'}]);assert(await save.isDisabled());
   await btn(panel,labels.manual).click();assert.deepEqual((await state()).steps,[{id:'toggleSidebar'},{id:'toggleAssistant'}]);
   await btn(panel,labels.discard).click();assert.deepEqual(await state(),{target:'other.fixture',name:'Other macro',steps:existing[1].steps,recording:false});
   await name.fill('Cancel keeps my rename');await btn(panel,labels.record).click();await close();await recordLocal();await open();
   await btn(panel,labels.cancel).click();assert.deepEqual(await state(),{target:'other.fixture',name:'Cancel keeps my rename',steps:existing[1].steps,recording:false});
   await close();await open();assert.equal(await btn(panel,labels.stop).count(),0);assert.equal(await name.inputValue(),'Cancel keeps my rename');
   await btn(panel,labels.discard).click();await select.selectOption('');
   // A new recording reserves one ID across rejected/pending save and dialog
   // remount; an earlier receipt must not overwrite edits made after it.
   await name.fill('New recording');await btn(panel,labels.record).click();await close();await recordLocal();await open();
   await btn(panel,labels.stop).click();
   const ticket=held={seen:Promise.withResolvers(),reply:Promise.withResolvers()};
   await save.click();const first=await ticket.seen.promise;
   const draft=first.keymap.macros.find(m=>m.name==='New recording');assert(draft&&draft.id.startsWith('macro.'));
   await close();await open();assert.equal(await save.getAttribute('aria-busy'),'true');assert.equal(await save.getAttribute('aria-disabled'),'true');
   await name.fill('New recording edited during save');await steps.fill('[{"id":"toggleSidebar"}]');
   const ack=page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='PATCH');ticket.reply.resolve(200);await ack;await paint(page);
   await page.waitForFunction(el=>el.getAttribute('aria-busy')!=='true',await save.elementHandle());
   assert.equal(await select.inputValue(),draft.id);assert.equal(await name.inputValue(),'New recording edited during save');
   assert.deepEqual((await state()).steps,[{id:'toggleSidebar'}]);
   await saveNow();assert.deepEqual(settings.keymap.macros.find(m=>m.id===draft.id),{id:draft.id,name:'New recording edited during save',steps:[{id:'toggleSidebar'}]});
   await page.waitForFunction(el=>!el.disabled,await select.elementHandle());await close();await open();
   assert.equal(await select.inputValue(),'','saved recording leaked a stale locked draft across a later editor visit');
   assert.equal(settings.keymap.macros.length,3);assert.equal(writes.length,3);
   assert.deepEqual(settings.keymap.macros.find(m=>m.id==='other.fixture'),existing[1]);
   // While Settings is closed, the target can change in a fresh settings
   // receipt. Exercise an actual UI configuration transaction whose server
   // response is intercepted to simulate that concurrent change.
   await select.selectOption('route.fixture');await name.fill('Recording against older config');await btn(panel,labels.record).click();
   await close();await recordLocal();await page.keyboard.press('Control+,');await dialog.waitFor();
   await btn(dialog,zh?'存储空间':'Storage').click();
   await btn(dialog,zh?'恢复默认偏好':'Reset preferences').click();
   const confirmation=page.getByRole('dialog',{name:zh?'重置应用偏好':'Reset preferences',exact:true});
   replaceOnReset=true;
   const replaced=page.waitForResponse(r=>new URL(r.url()).pathname===path+'/reset'&&r.request().method()==='POST');
   await btn(confirmation,zh?'恢复默认':'Reset').click();await replaced;await confirmation.waitFor({state:'hidden'});await paint(page);
   await btn(dialog,labels.bindings).click();await btn(dialog,labels.more).click();await page.getByRole('menuitem',{name:labels.panel,exact:true}).click();
   assert.equal(await select.inputValue(),'route.fixture');assert.equal(await name.inputValue(),'Recording against older config');
   const conflict=panel.getByRole('alert').filter({hasText:zh?'保存的命令宏已更改或不存在':'The saved macro changed or no longer exists'});
   await conflict.waitFor();await btn(panel,labels.stop).click();assert(await save.isDisabled());assert.equal(writes.length,3);
   await btn(panel,zh?'另存为新宏':'Save as new macro').click();assert.equal(await select.inputValue(),'');assert.equal(await conflict.count(),0);
   await saveNow();assert.equal(resetCount,1);assert.equal(writes.length,4);assert.equal(settings.keymap.macros.length,4);
   assert.deepEqual(saved(),{id:'route.fixture',name:'External replacement',steps:[{id:'toggleAssistant'}]});
   const fork=settings.keymap.macros.find(m=>m.name==='Recording against older config');
   assert(fork&&fork.id!=='route.fixture');assert.deepEqual(fork.steps,recordedTwice);

   assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
   console.log(locale,width,'GREEN existing stable ID across recording/stop/remount, exact saved commands, manual edit decision, cancel/discard, new pending save remount + late receipt, explicit save-as-new on changed target, no wrong macro or real services');
  }finally{held?.reply.resolve(409);await page.close();}
 }
}
