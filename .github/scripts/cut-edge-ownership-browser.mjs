import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const names={'en-US':{expand:'Expand sidebar',cut:'Disconnect',details:'Connection details',failure:'Could not confirm connection removal',undo:'Undone: Disconnect',redo:'Redone: Disconnect'},'zh-CN':{expand:'展开侧边栏',cut:'断开连线',details:'连线详情',failure:'无法确认连线断开',undo:'已撤销：断开连线',redo:'已重做：断开连线'}};

export async function exerciseCutEdgeOwnership(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
 for(const locale of Object.keys(names)){
  const l=names[locale],now=Date.now(),project={id:'cut-project',name:'Cut project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:2,createdAt:now,updatedAt:now};
  const tasks=['A','B'].map((letter,i)=>({id:'cut-task-'+letter,title:'Cut task '+letter,projectId:project.id,status:'idle',createdAt:now+i,updatedAt:now+i,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true}));
  const graphs=tasks.map((task,i)=>{
   const node=(suffix,x)=>({id:task.id+'-'+suffix,title:task.title+' '+suffix,type:'code',nodeKind:'workflow',status:'pending',position:{x,y:suffix==='target'?310:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}});
   const nodes=[node('source',80),node('target',500)];
   return {id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic never execute',repoPath:projectRoot,status:'idle',createdAt:now+i,updatedAt:now+i,nodes,edges:[{id:'fixture-edge-'+i,source:nodes[0].id,target:nodes[1].id,edgeKind:'context',payloadMode:'summary',enabled:false,label:'Custom disabled '+i,tokenEstimate:0}]};
  });
  const originals=graphs.map(g=>({...g.edges[0]}));
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:1280,height:820}});
  const {settings}=await (await page.request.get(url+'/api/settings')).json();
  const writes=[],held=[],denied=[],errors=[],sockets=new Map();page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>{sockets.set(socket,null);socket.onMessage(raw=>{try{const msg=JSON.parse(String(raw)); if(msg.type==='subscribe')sockets.set(socket,msg.taskId);}catch{}});});
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname,m=req.method();
   if(m==='GET'){
    if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
    if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks}});
    const i=tasks.findIndex(t=>p==='/api/tasks/'+t.id);
    if(i>=0)return route.fulfill({json:{task:tasks[i],project,graph:graphs[i],messages:[],runs:{},chatRevision:0}});
    return route.continue();
   }
   if(m==='PATCH'&&p.endsWith('/graph/positions'))return route.fulfill({json:{ok:true}});
   if((m==='DELETE'||m==='POST')&&/^\/api\/tasks\/cut-task-[AB]\/edges(?:\/[\w-]+)?$/.test(p)){
    writes.push({m,p,q:u.search,body:req.postDataJSON()});const h=Promise.withResolvers();held.push(h);return route.fulfill(await h.promise);
   }
   denied.push([m,p]);return route.fulfill({status:409,json:{error:'Unplanned synthetic fixture operation'}});
  });
  const wait=async n=>{const d=Date.now()+5000;while(writes.length<n&&Date.now()<d)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n,JSON.stringify(writes));};
  const side=page.locator('#workbench-sidebar'),panel=page.getByRole('region',{name:l.details,exact:true});
  const open=async i=>{const row=button(side,tasks[i].title);if(!(await row.isVisible())){if(await button(page,l.expand).isVisible())await button(page,l.expand).click();if(!(await row.isVisible()))await button(side,project.name).click();}await row.click();await page.getByTestId('rf__node-'+graphs[i].nodes[0].id).waitFor(); await page.getByTestId('rf__edge-'+graphs[i].edges[0].id).waitFor({state:'attached'}); await paint(page);};
  const select=async i=>{const link=page.getByTestId('rf__edge-'+graphs[i].edges[0].id);const hit=await link.evaluate(el=>{const path=el.querySelector('path.react-flow__edge-interaction')||el.querySelector('path[stroke="transparent"]');for(const f of [.4,.6,.3,.7,.5]){const p=path.getPointAtLength(path.getTotalLength()*f).matrixTransform(path.getScreenCTM());if(el.contains(document.elementFromPoint(p.x,p.y)))return {x:p.x,y:p.y};}return null;});assert(hit,'hit-test connection');await page.mouse.click(hit.x,hit.y);await panel.waitFor();};
  const pressHistory=async (i,key)=>{await page.getByTestId('rf__node-'+graphs[i].nodes[0].id).focus();await page.keyboard.press(key);};
  const patch=(i,fields)=>{const g=graphs[i],msg=JSON.stringify({type:'graph.patched',taskId:g.taskId,graphId:g.id,timestamp:Date.now(),...fields});for(const [socket] of sockets)socket.send(msg);};
  const finish=(i,json,status=200)=>held[i].resolve({status,json});
  const currentPanel=()=>panel.isVisible();
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});await open(0);await select(0);
   const disconnect=button(panel,l.cut);await disconnect.click();await wait(1);await paint(page);
   assert.equal(await currentPanel(),!legacy,'pending cut should not clear selection');
   if(!legacy){assert(await disconnect.isDisabled());const other=page.locator('.react-flow__edgelabel-renderer').getByRole('button',{name:l.cut,exact:true});await other.waitFor();assert(await other.isDisabled(),'shared pill must also be busy');await page.getByTestId('rf__edge-'+originals[0].id).focus();await page.keyboard.press('Delete');await paint(page);assert.equal(writes.length,1,'busy shortcut duplicated the cut');}
   finish(0,{ok:false});
   if(legacy){await paint(page);console.log(locale,'RED inspector clears selection while DELETE pending; weak200 accepted');}
   else {await page.getByText(l.failure,{exact:true}).waitFor();assert(await currentPanel());assert.equal(await disconnect.isDisabled(),false);await pressHistory(0,'Control+z');await paint(page);assert.equal(writes.length,1,'weak delete must not create phantom Undo');}
   // Actual pill initiates A cut, then navigate to B while held.
   await select(0);
   const pill=button(page,'Custom disabled 0');
   await pill.hover();
   const cut=page.locator('.react-flow__edgelabel-renderer').getByRole('button',{name:l.cut,exact:true});
   await cut.click();await wait(2);
   if(!legacy){assert(await cut.isDisabled());assert(await currentPanel());}
   await open(1);await select(1);graphs[0].edges=[];finish(1,{ok:true});await page.waitForTimeout(200);await paint(page);
   assert(await currentPanel(),'late A receipt changed B selection');
   // A pill emitted a global success after leaving A; B is still selected.
   const staleToast=await page.getByText(l.cut,{exact:true}).count();
   if(legacy)assert(staleToast>1,'legacy A toast should be present alongside B button');
   else assert.equal(await page.getByText(l.cut,{exact:true}).count(),1,'stale success toast leaked into new task');
   await button(panel,l.cut).click();await wait(3);
   const b=originals[1];graphs[1].edges=[];patch(1,{removeEdgeIds:[b.id]});finish(2,{ok:true});
   await page.getByTestId('rf__edge-'+b.id).waitFor({state:'detached'});await panel.waitFor({state:'hidden'});
   await pressHistory(1,'Control+z');await wait(4);const restoration=writes[3].body;
   if(legacy){assert.equal(restoration.enabled,undefined);assert.equal(restoration.label,undefined);console.log(locale,'RED late pill ACK toast on B; ordinary Undo POST lost disabled and custom label',JSON.stringify(restoration));}
   else {assert.equal(restoration.enabled,false);assert.equal(restoration.label,b.label);assert.deepEqual(restoration.expectedGraph,{graphId:graphs[1].id,graphCreatedAt:graphs[1].createdAt});assert.equal(new URLSearchParams(writes[2].q).get('graphId'),graphs[1].id);}
   const restored={...b,id:'restored-fixture-edge',enabled:restoration.enabled??true,label:restoration.label};graphs[1].edges=[restored];
   patch(1,{upsertEdges:[restored]});finish(3,{edge:restored},201);
   await page.getByTestId('rf__edge-'+restored.id).waitFor();await page.getByText(l.undo,{exact:true}).waitFor();
   if(!legacy){
     await select(1);assert.equal(await panel.getByRole('switch').getAttribute('aria-checked'),'false');assert(await button(page,b.label).isVisible());
     await pressHistory(1,'Control+Shift+z');await wait(5);
     const redo=writes[4];assert.equal(redo.p,'/api/tasks/'+tasks[1].id+'/edges/'+restored.id);
     assert.equal(new URLSearchParams(redo.q).get('history'),'unlocked');
     graphs[1].edges=[];patch(1,{removeEdgeIds:[restored.id]});finish(4,{ok:true});
     await page.getByText(l.redo,{exact:true}).waitFor();await page.getByTestId('rf__edge-'+restored.id).waitFor({state:'detached'});
     await pressHistory(1,'Control+z');await wait(6);
     const second={...restored,id:'restored-again-fixture-edge'};
     graphs[1].edges=[second];patch(1,{upsertEdges:[second]});finish(5,{edge:second},201);
     await page.getByTestId('rf__edge-'+second.id).waitFor({state:'attached'});
     const target=page.getByTestId('rf__node-'+second.target);await target.click();
     const inspector=page.locator('.orkeva-canvas-inspector-slot');
     await inspector.getByText(locale==='zh-CN'?'上下文':'Context',{exact:true}).click();
     const rowCut=button(inspector,l.cut+(locale==='zh-CN'?'：':': ')+graphs[1].nodes[0].title);
     await rowCut.click();await wait(7);assert(await rowCut.isDisabled());
     graphs[1].edges=[];patch(1,{removeEdgeIds:[second.id]});finish(6,{ok:true});
     await rowCut.waitFor({state:'detached'});
     assert(await target.evaluate(el=>el.classList.contains('selected')),'node inspector cut must preserve node selection');
     await pressHistory(1,'Control+z');await wait(8);assert.equal(writes[7].body.label,b.label);assert.equal(writes[7].body.enabled,false);
     const third={...second,id:'node-inspector-restored-edge'};graphs[1].edges=[third];patch(1,{upsertEdges:[third]});finish(7,{edge:third},201);
     await page.getByTestId('rf__edge-'+third.id).waitFor({state:'attached'});
     console.log(locale,'GREEN inspector/pill share busy; weak 200 preserves selection/no Undo; late A receipt silent; exact scoped atomic disabled+label restore and guarded Redo; incoming node inspector follows same reversible action without clearing node selection');
   }
   assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
  }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture closed'}});await page.close();}
 }
}
