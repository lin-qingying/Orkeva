import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const names={
 'en-US':{pause:'Pause',resume:'Resume',stop:'Stop',run:'Run (1)',expand:'Expand sidebar',delete:'Delete node',confirm:'Delete',menu:'Delete node'},
 'zh-CN':{pause:'暂停',resume:'继续',stop:'停止',run:'运行 (1)',expand:'展开侧边栏',delete:'删除节点',confirm:'删除',menu:'删除节点'},
};
const reports={
 'en-US':{pause:'Could not pause graph',resume:'Could not resume graph',stop:'Could not stop graph',run:'Could not run graph'},
 'zh-CN':{pause:'无法暂停画布',resume:'无法继续画布',stop:'无法停止画布',run:'无法运行画布'}
};
export async function exerciseGraphCommandOwnership(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN']){
  const l=names[locale],now=Date.now(), project={id:'graph-action-project',name:'Graph action project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:3,createdAt:now,updatedAt:now};
  const tasks=['running','paused','idle'].map((status,i)=>({id:'graph-action-task-'+i,title:'Graph owner '+i,projectId:project.id,status,createdAt:now+i,updatedAt:now+i,archived:false,pinned:false,model:'',nodeCount:1,hasGraph:true}));
  const graph=(task,i)=>({id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic never execute',repoPath:projectRoot,status:task.status,createdAt:task.createdAt,updatedAt:now,edges:[],nodes:[{id:'graph-action-node-'+i,title:'Graph node '+i,type:'code',nodeKind:'workflow',status:'pending',position:{x:100,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Inert',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}}]});
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:locale==='zh-CN'?392:1280,height:820},...(locale==='zh-CN'?{hasTouch:true,isMobile:true}:{})});
  const {settings}=await (await page.request.get(url+'/api/settings')).json();
  const writes=[],held=[],denied=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
   const req=route.request(),method=req.method(),p=new URL(req.url()).pathname;
   if(method==='GET'){
    if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true},keymap:{version:1,user:[{op:'bind',binding:{id:'qa-stop',commandId:'stopGraph',scope:'global',combo:'F8'}}],profiles:[],workspaces:[],macros:[]}}}});
    if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks}});
    const i=tasks.findIndex(t=>p==='/api/tasks/'+t.id);
    if(i>=0)return route.fulfill({json:{task:tasks[i],project,graph:graph(tasks[i],i),messages:[],runs:{},chatRevision:0}});
    return route.continue();
   }
   if((method==='POST'&&/\/api\/tasks\/graph-action-task-\d\/graph\/(run|pause|resume|stop)$/.test(p))||(method==='DELETE'&&/\/api\/tasks\/graph-action-task-\d\/nodes\/graph-action-node-\d$/.test(p))){
    writes.push({p,method,body:req.postDataJSON()}); const w=Promise.withResolvers();held.push(w);return route.fulfill(await w.promise);
   }
   if(method==='PATCH'&&/\/graph\/positions$/.test(p))return route.fulfill({json:{ok:true}});
   denied.push([method,p]);return route.fulfill({status:409,json:{error:'Unplanned synthetic fixture operation'}});
  });
  const wait=async n=>{const d=Date.now()+5000;while(writes.length<n&&Date.now()<d)await new Promise(r=>setTimeout(r,15));assert.equal(writes.length,n,JSON.stringify(writes));};
  const sidebar=page.locator('#workbench-sidebar');
  const card=i=>page.getByTestId('rf__node-graph-action-node-'+i);
  const open=async i=>{const row=btn(sidebar,tasks[i].title);if(!(await row.isVisible())){const expand=btn(page,l.expand);if(await expand.isVisible())await expand.click();if(!(await row.isVisible()))await btn(sidebar,project.name).click();}await row.click();await card(i).waitFor();};
  const finish=(i,good=false,weak=false)=>held[i].resolve({status:good?200:503,json:good?{ok:!weak}:{error:'fixture old graph failure'}});
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});await open(0);
   const pause=btn(page,l.pause);await pause.waitFor();
   await pause.click(); await wait(1);
   if(legacy){await pause.click();await wait(2);}
   else {assert.equal(await pause.getAttribute('aria-busy'),'true');assert(await pause.isDisabled());await page.keyboard.press('F8');await paint(page);assert.equal(writes.length,1);}
   await open(1);await btn(page,l.resume).waitFor();
   finish(0); if(legacy)finish(1);
   if(legacy){await page.getByText('fixture old graph failure',{exact:true}).first().waitFor();console.log(locale,'RED duplicate pause and late old failure toast',writes.length);}
   else {
    await paint(page);await page.waitForTimeout(120);
    assert.equal(await page.getByText('fixture old graph failure',{exact:true}).count(),0);
    assert.equal(await page.getByText(reports[locale].pause,{exact:true}).count(),0);
    await btn(page,l.resume).click();await wait(2);assert.equal(await btn(page,l.resume).getAttribute('aria-busy'),'true');assert.match(writes[1].body.reviewedRevision,/^[a-f0-9]{64}$/);finish(1,true,true);
    await page.getByText(reports[locale].resume,{exact:true}).waitFor();
    await btn(page,l.stop).click();await wait(3);await page.keyboard.press('F8');await paint(page);assert.equal(writes.length,3);finish(2,true);
    await open(2);await btn(page,l.run).click();await wait(4);assert.match(writes[3].body.reviewedRevision,/^[a-f0-9]{64}$/);finish(3);await page.getByText(reports[locale].run,{exact:true}).waitFor();
    console.log(locale,'GREEN pause/resume/stop/run common busy, exact weak/failure, scoped old receipt, reviewed hash and command dedup');
   }
   assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
  }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture closed'}});await page.close();}
 }
}
