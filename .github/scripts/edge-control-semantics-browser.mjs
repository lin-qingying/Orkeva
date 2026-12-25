import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const names={'en-US':{context:'Context',config:'Config',payload:'Payload mode',expand:'Expand sidebar',node:'Node details',edge:'Edge details',xml:'XML',error:'Could not update connection'},'zh-CN':{context:'上下文',config:'设置',payload:'负载模式',expand:'展开侧边栏',node:'节点详情',edge:'连线详情',xml:'XML',error:'无法更新连线'}};
export async function exerciseEdgeControlSemantics(browser,{url,projectRoot='/tmp'},{legacy=false}={}){
for(const [locale,narrow] of [['en-US',false],['zh-CN',true],['zh-CN',false]]){
 const l=names[locale], now=Date.now(), project={id:'edge-controls-project',name:'Edge control fixture',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now};
 const task={id:'edge-controls-task',title:'Edge control task',projectId:project.id,status:'idle',createdAt:now,updatedAt:now,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true};
 const node=(id,title,x)=>({id,title,type:'code',nodeKind:'workflow',status:'pending',position:{x,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}});
 const edge={id:'edge-control-connection',source:'source-control-node',target:'target-control-node',edgeKind:'context',payloadMode:'summary',enabled:true,label:'',tokenEstimate:0};
 const graph={id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,edges:[edge],nodes:[node(edge.source,'Control source',80),node(edge.target,'Control target',500)]};
 graph.nodes[1].latestRunId='edge-control-run';
 const run={id:'edge-control-run',nodeId:edge.target,status:'completed',compiledContext:{nodeId:edge.target,rootGoal:'Synthetic',slices:[],totalTokens:0,budgetTokens:16000,compiledAt:now},steps:[
  {id:'tool-preview',kind:'tool',callId:'qa-preview',tool:'read_file',argsSummary:'Synthetic preview',status:'ok',preview:'Fixture tool detail',timestamp:now},
  {id:'tool-no-preview',kind:'tool',callId:'qa-no-preview',tool:'list_dir',argsSummary:'No detail',status:'ok',timestamp:now}
 ],output:'',usage:{promptTokens:0,completionTokens:0,totalTokens:0},startedAt:now};
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:narrow?392:1280,height:820},...(narrow?{hasTouch:true,isMobile:true}:{})});
 const {settings}=await (await page.request.get(url+'/api/settings')).json();
 const writes=[],held=[],denied=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
 await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
  if(m==='GET'){if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
  if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
  if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{[run.id]:run},chatRevision:0}});return route.continue();}
  if(m==='PATCH'&&p==='/api/tasks/'+task.id+'/edges/'+edge.id){writes.push(req.postDataJSON());const h=Promise.withResolvers();held.push(h);return route.fulfill(await h.promise);}
  if(m==='PATCH'&&p.endsWith('/graph/positions'))return route.fulfill({json:{ok:true}});
  denied.push([m,p]);return route.fulfill({status:409,json:{error:'No real operation allowed'}});
 });
 const wait=async n=>{const d=Date.now()+5000;while(writes.length<n&&Date.now()<d)await new Promise(r=>setTimeout(r,10));assert.equal(writes.length,n);};
 try {
 await page.goto(url,{waitUntil:'domcontentloaded'});const side=page.locator('#workbench-sidebar');const row=btn(side,task.title);
 if(!(await row.isVisible())){if(await btn(page,l.expand).isVisible())await btn(page,l.expand).click();if(!(await row.isVisible()))await btn(side,project.name).click();}
 await row.click();const target=page.getByTestId('rf__node-'+edge.target);await target.click();
 const inspector=page.locator('.orkeva-canvas-inspector-slot');
 const context=inspector.getByText(l.context,{exact:true});await context.click();await btn(inspector,l.xml).waitFor();
 const choices=inspector.getByRole('button',{name:'summary',exact:true});const diff=inspector.getByRole('button',{name:'diff',exact:true});
 if(legacy){assert.equal(await choices.getAttribute('aria-pressed'),null);assert.equal(await btn(inspector,l.xml).getAttribute('aria-pressed'),null);await diff.click();await wait(1);await diff.click();await wait(2);held[0].resolve({status:200,json:{edge}});held[1].resolve({status:200,json:{edge}});console.log(locale,'RED incoming mode lacks pressed semantics and repeats PATCH; XML state absent');}
 else {
 assert.equal(await choices.getAttribute('aria-pressed'),'true'); assert.equal(await diff.getAttribute('aria-pressed'),'false');
 assert.equal(await btn(inspector,l.xml).getAttribute('aria-pressed'),'false');await btn(inspector,l.xml).click();assert.equal(await btn(inspector,l.xml).getAttribute('aria-pressed'),'true');await btn(inspector,l.xml).click();
 await diff.click();await wait(1);assert(await diff.isDisabled());assert.equal(await diff.getAttribute('aria-pressed'),'false');held[0].resolve({status:200,json:{edge}});await page.getByText(l.error,{exact:true}).waitFor();assert.equal(await choices.getAttribute('aria-pressed'),'true');
 await diff.click();await wait(2);held[1].resolve({status:200,json:{edge:{...edge,payloadMode:'diff'}}});await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await diff.elementHandle());assert.deepEqual(writes,[{payloadMode:'diff'},{payloadMode:'diff'}]);
 await inspector.getByText(locale==='zh-CN'?'执行':'Execution',{exact:true}).click();
 const disclosure=inspector.getByRole('button',{name:/read_file.*Synthetic preview/});
 await disclosure.waitFor();assert.equal(await disclosure.getAttribute('aria-expanded'),'false');await disclosure.click();
 await inspector.getByText('Fixture tool detail',{exact:true}).waitFor();assert.equal(await disclosure.getAttribute('aria-expanded'),'true');
 assert.equal(await inspector.getByRole('button',{name:/list_dir.*No detail/}).count(),0);
 await inspector.getByText(l.config,{exact:true}).click();const reasoning=inspector.getByRole('group',{name:locale==='zh-CN'?'思考强度覆盖':'Reasoning effort'});
 const defaultEffort=btn(reasoning,locale==='zh-CN'?'默认':'auto');await defaultEffort.waitFor();assert.equal(await defaultEffort.getAttribute('aria-pressed'),'true');await defaultEffort.click();assert.equal(writes.length,2);
 await inspector.getByText(l.context,{exact:true}).click();await btn(inspector,'Control source').click();await inspector.getByRole('heading',{name:'Control source',exact:true}).waitFor();
 // The canvas label's disclosure and the selected-edge panel use the same
 // mode selection semantics and acknowledged graph state.
 await btn(inspector,locale==='zh-CN'?'关闭节点详情':'Close node details').click();
 if(narrow){
   // The full edge disclosure interaction needs a pointer-accessible edge;
   // narrow coverage above checks the complete inspector, and the Chinese
   // desktop scenario independently checks the edge label and popover.
   console.log(locale,'392px GREEN inspector shared mode, XML, source, reasoning, Disclosure and exact acknowledgement');
 } else {
 const link=page.getByTestId('rf__edge-'+edge.id);
 const hit=await link.evaluate(el=>{
   const path=el.querySelector('path.react-flow__edge-interaction')||el.querySelector('path[stroke="transparent"]');
   if(!path)return null;
   for(const fraction of [.5,.4,.6,.3,.7]){
     const point=path.getPointAtLength(path.getTotalLength()*fraction).matrixTransform(path.getScreenCTM());
     if(el.contains(document.elementFromPoint(point.x,point.y)))return {x:point.x,y:point.y};
   }
   return null;
 });
 assert(hit,'expected actual hit-tested SVG connection in desktop viewport');await page.mouse.click(hit.x,hit.y);
 const edgePanel=page.getByRole('region',{name:locale==='zh-CN'?'连线详情':'Connection details',exact:true});
 await edgePanel.waitFor();const edgeChoice=edgePanel.getByRole('group',{name:l.payload,exact:true});
 assert.equal(await btn(edgeChoice,'diff').getAttribute('aria-pressed'),'true');
 const pill=btn(page,locale==='zh-CN'?'代码变更':'Git diff');await pill.waitFor();assert.equal(await pill.getAttribute('aria-expanded'),'false');
 await pill.click();assert.equal(await pill.getAttribute('aria-expanded'),'true');
 const menu=page.locator('[id="'+await pill.getAttribute('aria-controls')+'"]');
 const menuDiff=menu.getByRole('button',{name:/^diff(?:\s|$)/});assert.equal(await menuDiff.getAttribute('aria-pressed'),'true');
 for(let n=0;n<8 && !(await menuDiff.evaluate(el=>el===document.activeElement));n++)await page.keyboard.press('Tab');
 assert(await menuDiff.evaluate(el=>el===document.activeElement),'native Tab reaches the open mode choices');
 await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
 console.log(locale,'1280px GREEN shared edge selector, XML, source, no-op selected reasoning, tool disclosure, exact receipt and no duplicate');
 }
 }
 assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
 }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture cleanup'}});await page.close();}
}}
