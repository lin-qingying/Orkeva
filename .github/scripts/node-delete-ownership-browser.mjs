import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { revealInspectorTaskNavigation } from './inspector-navigation-fixture.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const names={
 'en-US':{pause:'Pause',resume:'Resume',stop:'Stop',run:'Run (1)',expand:'Expand sidebar',delete:'Delete node',confirm:'Delete',menu:'Delete node'},
 'zh-CN':{pause:'暂停',resume:'继续',stop:'停止',run:'运行 (1)',expand:'展开侧边栏',delete:'删除节点',confirm:'删除',menu:'删除节点'},
};

export async function exerciseNodeDeleteOwnership(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN']){
  const l=names[locale],now=Date.now(), project={id:'graph-action-project',name:'Graph action project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:3,createdAt:now,updatedAt:now};
  const tasks=['running','paused','idle'].map((status,i)=>({id:'graph-action-task-'+i,title:'Graph owner '+i,projectId:project.id,status,createdAt:now+i,updatedAt:now+i,archived:false,pinned:false,model:'',nodeCount:1,hasGraph:true}));
  const graphBase=(task,i)=>({id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic never execute',repoPath:projectRoot,status:task.status,createdAt:task.createdAt,updatedAt:now,edges:[],nodes:[{id:'graph-action-node-'+i,title:'Graph node '+i,type:'code',nodeKind:'workflow',status:'pending',position:{x:100,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Inert',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}}]});
  const graph=(task,i)=>{
    const base=graphBase(task,i);
    if(i===0&&locale==='en-US')base.nodes.push({...base.nodes[0],id:'graph-action-other-node-0',title:'Other inert node',position:{x:560,y:280}});
    return base;
  };
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:locale==='zh-CN'?392:1280,height:820},...(locale==='zh-CN'?{hasTouch:true,isMobile:true}:{})});
  const {settings}=await (await page.request.get(url+'/api/settings')).json();
  const writes=[],held=[],denied=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
   const req=route.request(),method=req.method(),p=new URL(req.url()).pathname;
   if(method==='GET'){
    if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true},keymap:{version:1,user:[{op:'bind',binding:{id:'qa-delete',commandId:'deleteEdge',scope:'canvas',combo:'F8'}}],profiles:[],workspaces:[],macros:[]}}}});
    if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks}});
    const i=tasks.findIndex(t=>p==='/api/tasks/'+t.id);
    if(i>=0)return route.fulfill({json:{task:tasks[i],project,graph:graph(tasks[i],i),messages:[],runs:{},chatRevision:0}});
    return route.continue();
   }
   if(method==='DELETE'&&/\/api\/tasks\/graph-action-task-\d\/nodes\/graph-action-node-\d$/.test(p)){
    writes.push({p,method,body:req.postDataJSON()}); const w=Promise.withResolvers();held.push(w);return route.fulfill(await w.promise);
   }
   if(method==='PATCH'&&/\/graph\/positions$/.test(p))return route.fulfill({json:{ok:true}});
   denied.push([method,p]);return route.fulfill({status:409,json:{error:'Unplanned synthetic fixture operation'}});
  });
  const wait=async n=>{const d=Date.now()+5000;while(writes.length<n&&Date.now()<d)await new Promise(r=>setTimeout(r,15));assert.equal(writes.length,n,JSON.stringify(writes));};
  const sidebar=page.locator('#workbench-sidebar');
  const card=i=>page.getByTestId('rf__node-graph-action-node-'+i);
  const open=async i=>{if(!legacy)await revealInspectorTaskNavigation(page,locale,{required:locale==='zh-CN'&&i===1});const row=btn(sidebar,tasks[i].title);if(!(await row.isVisible())){const expand=btn(page,l.expand);if(await expand.isVisible())await expand.click();if(!(await row.isVisible()))await btn(sidebar,project.name).click();}await row.click();await card(i).waitFor();};
  const finish=(i,good=false,weak=false)=>held[i].resolve({status:good?200:503,json:good?{ok:!weak}:{error:'fixture old graph failure'}});
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});await open(0);
   const menu=async i=>{
     await card(i).click({button:'right'});
     const item=page.getByRole('menuitem',{name:l.menu,exact:true});
     await item.waitFor(); return item;
   };
   const confirm=async()=>{
     const dialog=page.getByRole('dialog').filter({has:btn(page,l.confirm)});
     await btn(dialog,l.confirm).click(); await dialog.waitFor({state:'hidden'});
   };
   if(locale==='en-US'){
     const other=page.getByTestId('rf__node-graph-action-other-node-0');
     await other.click();assert(await other.evaluate(el=>el.classList.contains('selected')));
   }
   const first=await menu(0);await first.click();await confirm();await wait(1); assert.equal(writes[0].p,'/api/tasks/'+tasks[0].id+'/nodes/graph-action-node-0');
   if(!legacy){
     const inspectorDelete=btn(page.locator('.orkeva-canvas-inspector-slot'),l.delete);
     await inspectorDelete.waitFor();assert(await inspectorDelete.isDisabled());
     if(locale==='en-US'){const second=await menu(0);assert(await second.isDisabled());await page.keyboard.press('Escape');}
     await card(0).focus(); await page.keyboard.press('F8'); await paint(page);
     assert.equal(writes.length,1);
     assert.equal(await page.getByRole('dialog').filter({has:btn(page,l.confirm)}).count(),0);
   }
   await open(1); await card(1).click(); await paint(page);
   const selected=()=>card(1).evaluate(el=>el.classList.contains('selected'));
   assert(await selected(),'fixture B must select node before old receipt');
   finish(0,true);await page.waitForTimeout(180);await paint(page);
   if(legacy){assert.equal(await selected(),false);console.log(locale,'RED context deletion late A receipt removed B selection');}
   else {
     assert(await selected(),'late A receipt cleared B selection');
     assert.equal(await page.getByText(locale==='zh-CN'?'已删除节点：Graph node 0':'Deleted node: Graph node 0',{exact:true}).count(),0);
     const activateB=async()=>{
       if(locale==='zh-CN'){await btn(page.locator('.orkeva-canvas-inspector-slot'),l.delete).click();}
       else await (await menu(1)).click();
     };
     await activateB();await confirm();await wait(2);finish(1,true,true);
     await page.getByText(locale==='zh-CN'?'无法删除节点':'Could not delete node',{exact:true}).waitFor();
     assert(await selected(),'weak receipt cleared B selection');
     await activateB();await confirm();await wait(3);finish(2,true);
     await page.waitForFunction(el=>!el.classList.contains('selected'),await card(1).elementHandle());
     console.log(locale,'GREEN context and scoped command coalesced, old success leaves B, weak receipt retains selection, current successful delete clears exact selection');
   }
   assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
  }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture closed'}});await page.close();}
 }
}
