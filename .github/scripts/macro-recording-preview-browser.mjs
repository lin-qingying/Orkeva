import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const metrics=region=>region.evaluate(el=>({
  height:el.clientHeight,scrollHeight:el.scrollHeight,top:el.scrollTop,tabIndex:el.tabIndex,
  role:el.getAttribute('role'),name:el.getAttribute('aria-label'),focused:document.activeElement===el,
}));
async function outerScroll(region) {
  return region.evaluate(el=>{
    const result=[];
    for(let ancestor=el.parentElement;ancestor;ancestor=ancestor.parentElement)
      result.push([ancestor.tagName,ancestor.scrollTop,ancestor.scrollLeft]);
    return {ancestors:result,window:[scrollX,scrollY]};
  });
}
export async function exerciseMacroRecordingPreview(browser,{url},{legacy=false}={}){
  for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
    const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},hasTouch:zh,reducedMotion:'reduce'});
    const labels={settings:zh?'设置':'Settings',bindings:zh?'快捷键':'Keybindings',more:zh?'更多快捷键操作':'More shortcut actions',
      panel:zh?'命令宏':'Command macros',record:zh?'录制命令':'Record commands',stop:zh?'停止录制':'Stop recording',
      discard:zh?'舍弃录制草稿':'Discard recording draft',manual:zh?'保留手动步骤':'Keep manual steps',
      recorded:zh?'使用录制步骤':'Use recorded steps',name:zh?'宏名称':'Macro name',steps:zh?'有序命令步骤（JSON）':'Ordered command steps (JSON)',
      preview:zh?'录制的命令步骤':'Recorded command steps'};
    const {settings}=await(await page.request.get(url+'/api/settings')).json();
    const macro={id:'reading.fixture',name:'Reading fixture',steps:[{id:'toggleSidebar'}]};
    const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/ws',()=>{});
    await page.route('**/api/**',route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(req.method()!=='GET'){writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'No real operation'}});}
      if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,keybindings:{},
        keymap:{version:1,user:[],profiles:[],workspaces:[],macros:[macro]},appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
      return route.fulfill({json:p==='/api/projects'?{projects:[]}:p==='/api/tasks'?{tasks:[]}:{}});
    });
    const dialog=page.getByRole('dialog',{name:labels.settings,exact:true});
    const panel=page.getByRole('dialog',{name:labels.panel,exact:true});
    const select=panel.getByRole('combobox',{name:labels.panel,exact:true});
    const steps=panel.getByRole('textbox',{name:labels.steps,exact:true});
    const chooseRecorded=btn(panel,labels.recorded),keepManual=btn(panel,labels.manual);
    const open=async()=>{
      await page.keyboard.press('Control+,');await dialog.waitFor();
      if(!await btn(dialog,labels.more).isVisible())await btn(dialog,labels.bindings).click();
      await btn(dialog,labels.more).click();await page.getByRole('menuitem',{name:labels.panel,exact:true}).click();await panel.waitFor();
    };
    const close=async()=>{await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});};
    const recorded=count=>Array.from({length:count},()=>({id:'toggleSidebar'}));
    const openPreview=async(count)=>{
      await select.selectOption(macro.id);await steps.fill('[{"id":"toggleAssistant"}]');
      await btn(panel,labels.record).click();await close();
      for(let i=0;i<count;i++)await page.keyboard.press('Control+b');
      await open();await btn(panel,labels.stop).click();
      await panel.locator('pre').waitFor();
      assert.deepEqual(JSON.parse(await panel.locator('pre').textContent()),recorded(count));
    };
    const scroll=async(region,key)=>{
      const before=(await metrics(region)).top;
      await region.evaluate(el=>{el.dataset.qaEnded='false';el.addEventListener('scrollend',()=>{el.dataset.qaEnded='true';},{once:true});});
      await page.keyboard.press(key);
      await page.waitForFunction(({el,before})=>document.activeElement===el&&el.dataset.qaEnded==='true'&&el.scrollTop>before,
        {el:await region.elementHandle(),before},{timeout:4000});
    };
    try{
      await page.goto(url,{waitUntil:'domcontentloaded'});await page.locator('textarea').first().waitFor();await open();
      await openPreview(8);
      if(legacy){
        const pre=panel.locator('pre'),m=await metrics(pre);assert(m.scrollHeight>m.height*2,'actual preview must overflow');
        const ax=await panel.ariaSnapshot();
        await steps.focus();await page.keyboard.press('Tab');await paint(page);
        const focused=await page.evaluate(()=>({tag:document.activeElement.tagName,role:document.activeElement.getAttribute('role'),name:document.activeElement.getAttribute('aria-label'),text:document.activeElement.textContent?.slice(0,60)}));
        const outerBefore=await outerScroll(pre);await page.keyboard.press('PageDown');await page.waitForTimeout(300);
        const afterPage=await metrics(pre);await page.keyboard.press('ArrowDown');await page.waitForTimeout(300);
        const afterArrow=await metrics(pre),outerAfter=await outerScroll(pre);
        await page.keyboard.press('Tab');await paint(page);
        const next=await page.evaluate(()=>({tag:document.activeElement.tagName,text:document.activeElement.textContent?.slice(0,60),name:document.activeElement.getAttribute('aria-label')}));
        assert.equal(await panel.getByRole('region',{name:labels.preview,exact:true}).count(),0);
        console.log(locale,width,'RED overflowed recording preview lacks named shared reader',JSON.stringify({m,focused,afterPage,afterArrow,outerBefore,outerAfter,next,axPreviewNamed:ax.includes(labels.preview)}));
        assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);continue;
      }
      const region=panel.getByRole('region',{name:labels.preview,exact:true});
      await region.waitFor();await page.waitForFunction(el=>el.scrollHeight>el.clientHeight&&el.tabIndex===0,await region.elementHandle());
      await steps.focus();await page.keyboard.press('Tab');await page.waitForFunction(el=>document.activeElement===el,await region.elementHandle());
      const outerBefore=await outerScroll(region);
      await scroll(region,'PageDown');await scroll(region,'ArrowDown');
      assert.deepEqual(await outerScroll(region),outerBefore,'reader key scrolled an ancestor or the document');
      await page.keyboard.press('Tab');await page.waitForFunction(el=>document.activeElement===el,await chooseRecorded.elementHandle());
      await page.keyboard.press('Shift+Tab');await page.waitForFunction(el=>document.activeElement===el,await region.elementHandle());
      await page.keyboard.press('Tab');await page.keyboard.press('Enter');
      assert.deepEqual(JSON.parse(await steps.inputValue()),recorded(8));assert.equal(await region.count(),0);
      await btn(panel,labels.discard).click();
      await openPreview(1);
      await region.waitFor();await page.waitForFunction(el=>el.scrollHeight<=el.clientHeight&&el.tabIndex===-1,await region.elementHandle());
      await steps.focus();await page.keyboard.press('Tab');await page.waitForFunction(el=>document.activeElement===el,await chooseRecorded.elementHandle());
      await page.keyboard.press('Tab');await page.waitForFunction(el=>document.activeElement===el,await keepManual.elementHandle());
      await page.keyboard.press('Enter');assert.deepEqual(JSON.parse(await steps.inputValue()),[{id:'toggleAssistant'}]);assert.equal(await region.count(),0);
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
      console.log(locale,width,'GREEN overflowing named recording reader real Tab/PageDown/ArrowDown isolated; short reader skipped; both real keyboard resolutions retained; no writes');
    }finally{await page.close();}
  }
}
