import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const names={'en-US':{expand:'Expand sidebar',open:'Open workbench: ',success:'Created browser node for localhost:31871',failed:'Could not create browser node',sql:'SQL query'},'zh-CN':{expand:'展开侧边栏',open:'打开交互工作台：',success:'已创建 localhost:31871 浏览器节点',failed:'无法创建浏览器节点',sql:'SQL 查询'}};
export async function exerciseWorkbenchControlSemantics(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
for(const locale of ['en-US','zh-CN']){
 const l=names[locale],now=Date.now(),project={id:'workbench-control-project',name:'Workbench control project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now};
 const task={id:'workbench-control-task',title:'Workbench control task',projectId:project.id,status:'idle',createdAt:now,updatedAt:now,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true};
 const tool=(id,title,toolConfig,toolSnapshot,x)=>({id,title,type:'tool',nodeKind:'tool',status:'running',position:{x,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Inert fixture',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000},toolConfig,toolSnapshot});
 const terminal=tool('workbench-terminal','Workbench terminal',{toolKind:'terminal',command:'never execute'},{status:'running',sessionId:'synthetic',ports:[31871],logTail:[]},80);
 const db=tool('workbench-db','Workbench database',{toolKind:'database',dbPath:'synthetic.db',sql:'SELECT 1;'},{status:'ok',tables:[{name:'qa"odd',columns:['synthetic_column']}],rows:[],columns:[]},510);
 const graph={id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,edges:[],nodes:[terminal,db]};
 const hash=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
 const capture=(cfg)=>({id:randomUUID(),taskId:task.id,graphId:graph.id,graphCreatedAt:graph.createdAt,nodeId:db.id,
   target:hash(['sqlite-target-v1',cfg.dbPath?.trim()??'',projectRoot,'','']),query:hash(['sqlite-query-v1',cfg.sql?.trim()??''])});
 db.toolSnapshot.databaseObservation=capture(db.toolConfig);
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:locale==='zh-CN'?392:1280,height:820},...(locale==='zh-CN'?{hasTouch:true,isMobile:true}:{})});
 const {settings}=await (await page.request.get(url+'/api/settings')).json();
 const writes=[],held=[],denied=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
 await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
  if(m==='GET'){if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
  if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
  if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});return route.continue();}
  if(m==='POST'&&p.endsWith('/nodes/'+terminal.id+'/append')){writes.push({p,body:req.postDataJSON()});const h=Promise.withResolvers();held.push(h);return route.fulfill(await h.promise);}
  if(m==='PATCH'&&p.endsWith('/nodes/'+db.id)){const body=req.postDataJSON();writes.push({p,body});return route.fulfill({json:{node:{...db,toolConfig:body.toolConfig}}});}
  if(m==='POST'&&p.endsWith('/nodes/'+db.id+'/tool/run')){writes.push({p,body:req.postDataJSON()});return route.fulfill({json:{snapshot:{status:'ok',tables:[],rows:[],columns:[],databaseObservation:capture(req.postDataJSON())}}});}
  if(m==='PATCH'&&p.endsWith('/graph/positions'))return route.fulfill({json:{ok:true}});
  denied.push([m,p]);return route.fulfill({status:409,json:{error:'No real operation allowed'}});
 });
 const wait=async n=>{const d=Date.now()+5000;while(writes.length<n&&Date.now()<d)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n);};
 const open=async n=>{const card=page.getByTestId('rf__node-'+n.id);await btn(card,l.open+n.title).filter({hasText:locale==='zh-CN'?'打开交互工作台':'Open workbench'}).click();const dialog=page.getByRole('dialog',{name:n.title,exact:true});await dialog.waitFor();return dialog;};
 const close=async dialog=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});};
 try{
 await page.goto(url,{waitUntil:'domcontentloaded'});const side=page.locator('#workbench-sidebar'),row=btn(side,task.title);
 if(!(await row.isVisible())){if(await btn(page,l.expand).isVisible())await btn(page,l.expand).click();if(!(await row.isVisible()))await btn(side,project.name).click();}
 await row.click();let dialog=await open(terminal);let port=dialog.getByRole('button',{name:/localhost:31871/});
 await port.click();await wait(1);
 if(legacy){await port.click();await wait(2);}
 else assert(await port.isDisabled());
 await close(dialog);dialog=await open(db);
 held[0].resolve({status:200,json:{}});if(legacy)held[1].resolve({status:200,json:{}});
 if(legacy){await page.getByText(l.success,{exact:true}).first().waitFor();}else{await page.waitForTimeout(150);assert.equal(await page.getByText(l.success,{exact:true}).count(),0);}
 const table=dialog.getByRole('button',{name:/qa"odd/});await table.click();await wait(legacy?4:3);
 const actual=writes[legacy?2:1].body.toolConfig.sql;
 assert.equal(actual,legacy?'SELECT * FROM "qa"odd" LIMIT 50;':'SELECT * FROM "qa""odd" LIMIT 50;');
 assert.equal(await dialog.getByRole('textbox',{name:l.sql,exact:true}).inputValue(),actual);
 if(!legacy){await close(dialog);dialog=await open(terminal);port=dialog.getByRole('button',{name:/localhost:31871/});await port.click();await wait(4);
 held[1].resolve({status:200,json:{}});await dialog.getByRole('alert').filter({hasText:l.failed}).waitFor();
 assert(await port.isEnabled());await port.click();await wait(5);
 const expected=writes[4].body;held[2].resolve({status:200,json:{node:{id:'synthetic-browser',type:'tool',nodeKind:'tool',toolConfig:expected.toolConfig}}});
 await dialog.getByRole('status').filter({hasText:/31871/}).waitFor();}
 console.log(locale,legacy?'RED port duplicate + weak stale success, incorrectly quoted table identifier':'GREEN port one lease, scoped weak receipt, quoted SQL identifier; no real tool or db action');
 assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
 }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture cleanup'}});await page.close();}
}}
