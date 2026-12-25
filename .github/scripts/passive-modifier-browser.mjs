import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));

export async function exercisePassiveModifiers(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
 for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
  const zh=locale==='zh-CN', expand=zh?'展开侧边栏':'Expand sidebar',collapse=zh?'收起侧边栏':'Collapse sidebar';
  for(const expression of ['LeftCtrl+F8','Ctrl+F8','Hold:500:LeftCtrl+F8','Seq:LeftCtrl+F8>>LeftCtrl+F9']){
   const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},reducedMotion:'reduce',hasTouch:zh});
   const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
   const {settings}=await(await page.request.get(url+'/api/settings')).json();
   const now=Date.now(), project={id:'modifier-fixture-project',name:'Modifier fixture project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',taskCount:1,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now};
   const task={id:'modifier-fixture-task',projectId:project.id,title:'Modifier fixture task',status:'idle',createdAt:now,updatedAt:now,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true};
   const common={status:'pending',userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic only',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}};
   const nodes=[{...common,id:'goal',title:'Fixture goal',type:'goal',nodeKind:'workflow',position:{x:0,y:50}},
     {...common,id:'sql',title:'Notes database',type:'tool',nodeKind:'tool',toolConfig:{toolKind:'database'},position:{x:500,y:50}}];
   const graph={id:'modifier-fixture-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,nodes,edges:[{id:'fixture-edge',source:'goal',target:'sql',edgeKind:'context',payloadMode:'summary',enabled:true,tokenEstimate:0}]};
   const keymap={...settings.keymap,version:1,user:[{op:'bind',binding:{id:'toggleSidebar',commandId:'toggleSidebar',scope:'global',combo:expression,allowWhileTyping:true,priority:500}}],profiles:[],workspaces:[],macros:[]};
   await page.routeWebSocket('**/ws',()=>{});
   await page.route('**/api/**',route=>{
    const request=route.request(),p=new URL(request.url()).pathname;
    if(request.method()!=='GET'){writes.push([request.method(),p]);return route.fulfill({status:409,json:{error:'All mutations intercepted before dispatch'}});}
    if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,keymap,appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
    if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
    if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});
    if(p==='/api/health')return route.fulfill({json:{ok:true}});
    return route.fulfill({json:{}});
   });
   await page.addInitScript(()=>{
    window.__modifierTrace=[];
    for(const type of ['keydown','keyup']){
     document.addEventListener(type,e=>{if(e.isTrusted)window.__modifierTrace.push([type,e.code,'capture',e.defaultPrevented]);},true);
    }
   });
   const side=page.locator('#workbench-sidebar'), isOpen=()=>btn(page,collapse).isVisible();
   async function showSidebar(){if(!(await isOpen()))await btn(page,expand).click();await btn(page,collapse).waitFor();}
   async function focus(target){await target.waitFor();await target.focus();await page.waitForFunction(el=>document.activeElement===el,await target.elementHandle());}
   async function gesture(sideKey,{short=false}={}){
    await page.evaluate(()=>{window.__modifierTrace=[];});
    await page.keyboard.down(sideKey);
    if(expression==='LeftCtrl+F8'){
      const control=btn(page,await isOpen()?collapse:expand);
      const hint=control.locator('[data-shortcut-command="toggleSidebar"][data-shortcut-visible="true"]');
      await paint(page);
      assert.equal(await hint.count()>0,sideKey==='ControlLeft','held hint disagrees with the real sided modifier');
    }
    await page.keyboard.down('F8');
    if(expression.startsWith('Hold:')){
      await paint(page);
      if(!short)await page.waitForTimeout(650);
    }
    await page.keyboard.up('F8');await page.keyboard.up(sideKey);
    if(expression.startsWith('Seq:')){
      await page.keyboard.down(sideKey);await page.keyboard.press('F9');await page.keyboard.up(sideKey);
    }
    await paint(page);
    return page.evaluate(()=>window.__modifierTrace);
   }
   async function scenario(target,label,graphActive){
    for(const modifier of ['ControlRight','ControlLeft']){
     await focus(target());
     const before=await isOpen();
     const trace=await gesture(modifier);
     const shouldToggle=modifier==='ControlLeft'||expression==='Ctrl+F8';
     const toggled=before!==await isOpen();
     if(graphActive)assert(trace.some(([type,code,stage,prevented])=>type==='keydown'&&code===modifier&&stage==='bubble'&&prevented),
       'native graph modifier owner did not retain its own default prevention');
     if(legacy&&graphActive&&modifier==='ControlLeft'&&expression!=='Ctrl+F8'){
       assert.equal(toggled,false,JSON.stringify(trace));
       console.log(locale,width,expression,label,'RED actual native-owned modifier prevents sided shortcut',JSON.stringify(trace));
     }else assert.equal(toggled,shouldToggle,locale+' '+expression+' '+label+' '+modifier+' '+JSON.stringify(trace));
     if(!await isOpen()&&label!=='workbench')await showSidebar();
    }
   }
   try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await page.locator('textarea').first().waitFor();await showSidebar();
    // Add bubble trace after production listeners have mounted.
    await page.evaluate(()=>{for(const type of ['keydown','keyup'])window.addEventListener(type,e=>{if(e.isTrusted)window.__modifierTrace.push([type,e.code,'bubble',e.defaultPrevented]);});});
    await scenario(()=>btn(page,collapse),'welcome',false);
    const row=btn(side,task.title);if(!(await row.isVisible()))await btn(side,project.name).click();await row.click();
    const node=page.getByTestId('rf__node-sql');await node.waitFor();
    const workbench=btn(node,(zh?'打开交互工作台：':'Open workbench: ')+'Notes database').filter({hasText:zh?'打开交互工作台':'Open workbench'});
    // No SQL or workbench action is ever invoked: only its actual focusable opener.
    const fit=btn(page,zh?'适应视图':'Fit view');if(await fit.isVisible())await fit.click();
    await scenario(()=>workbench,'workbench',true);await showSidebar();
    await scenario(()=>btn(page,collapse),'sidebar',true);
    if(!legacy&&expression==='Hold:500:LeftCtrl+F8'){
      await focus(btn(page,collapse));const before=await isOpen();await gesture('ControlLeft',{short:true});
      await page.waitForTimeout(550);assert.equal(await isOpen(),before,'short native-owned hold fired after release');
      await page.keyboard.down('ControlLeft');await page.keyboard.down('F8');await focus(workbench);
      await page.waitForTimeout(550);await page.keyboard.up('F8');await page.keyboard.up('ControlLeft');
      assert.equal(await isOpen(),before,'pending native-owned hold crossed focus');
    }
    if(!legacy&&expression==='LeftCtrl+F8'){
      await focus(btn(page,collapse));
      const before=await isOpen();
      // Native target owner consumes F8 before the global bubble arbiter.
      await page.evaluate(()=>{
        const target=document.activeElement;
        function own(event){if(event.code==='F8'){event.preventDefault();target.removeEventListener('keydown',own);}}
        target.addEventListener('keydown',own);
      });
      const ownedTrace=await gesture('ControlLeft');
      assert(ownedTrace.some(([type,code,stage,prevented])=>type==='keydown'&&code==='F8'&&stage==='bubble'&&prevented),JSON.stringify(ownedTrace));
      assert.equal(await isOpen(),before,'native-owned ordinary key incorrectly dispatched');
      await focus(btn(page,collapse));await page.keyboard.down('ControlLeft');
      await focus(workbench);await page.keyboard.press('F8');await page.keyboard.up('ControlLeft');
      assert.equal(await isOpen(),before,'sided identity crossed focus boundary');
      await focus(btn(page,collapse));await page.keyboard.down('ControlLeft');
      await page.evaluate(()=>document.activeElement.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
      await page.keyboard.press('F8');await page.evaluate(()=>document.activeElement.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
      await page.keyboard.up('ControlLeft');assert.equal(await isOpen(),before,'composition dispatched shortcut');
      // Native canvas selection (Shift) and unmodified pan must retain their
      // original pointer owner; the passive observer never consumes either.
      if(await isOpen())await btn(page,collapse).click();
      const pane=page.locator('.react-flow__pane'),viewport=page.locator('.react-flow__viewport');
      const blank=await pane.evaluate(el=>{
        const r=el.getBoundingClientRect();
        for(const y of [.65,.48,.78,.24])for(const x of [.2,.45,.7]){
          const px=r.left+r.width*x,py=r.top+r.height*y;
          if(document.elementFromPoint(px,py)===el&&document.elementFromPoint(px+25,py+20)===el)return {x:px,y:py};
        }return null;
      });
      assert(blank,'fixture requires an actual unobstructed canvas drag path');
      await page.mouse.move(blank.x,blank.y);await page.keyboard.down('ShiftLeft');await page.mouse.down();
      try{
        await page.mouse.move(blank.x+25,blank.y+20,{steps:4});
        await page.locator('.react-flow__selection').waitFor();
      }finally{await page.mouse.up();await page.keyboard.up('ShiftLeft');}
      await page.locator('.react-flow__selection').waitFor({state:'hidden'});
      const previous=await viewport.evaluate(el=>getComputedStyle(el).transform);
      await page.mouse.move(blank.x,blank.y);await page.mouse.down();await page.mouse.move(blank.x+25,blank.y+20,{steps:4});await page.mouse.up();await paint(page);
      assert.notEqual(await viewport.evaluate(el=>getComputedStyle(el).transform),previous,'native pane drag no longer pans');
      console.log(locale,width,'GREEN real Shift marquee and ordinary pane drag, no selection writes');

    }
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
    if(!legacy)console.log(locale,width,expression,'GREEN welcome, active graph workbench and sidebar, physical left/right, no real writes');
   }finally{await page.close();}
  }
 }
}
