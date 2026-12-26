import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const names={'en-US':{context:'Context',config:'Config',payload:'Payload mode',expand:'Expand sidebar',node:'Node details',edge:'Edge details',xml:'XML',error:'Could not update connection'},'zh-CN':{context:'上下文',config:'设置',payload:'负载模式',expand:'展开侧边栏',node:'节点详情',edge:'连线详情',xml:'XML',error:'无法更新连线'}};
export async function exerciseEdgeControlSemantics(browser,{url,projectRoot='/tmp'},{legacy=false,cases=[['en-US',false],['zh-CN',true],['zh-CN',false]]}={}){
for(const [locale,narrow] of cases){
 const l=names[locale], now=Date.now(), project={id:'edge-controls-project',name:'Edge control fixture',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:2,createdAt:now,updatedAt:now};
 const task={id:'edge-controls-task',title:'Edge control task',projectId:project.id,status:'idle',createdAt:now,updatedAt:now,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true};
 const node=(id,title,x)=>({id,title,type:'code',nodeKind:'workflow',status:'pending',position:{x,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}});
 const edge={id:'edge-control-connection',source:'source-control-node',target:'target-control-node',edgeKind:'context',payloadMode:'summary',enabled:true,label:'',tokenEstimate:0};
 const graph={id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,edges:[edge],nodes:[node(edge.source,'Control source',80),node(edge.target,'Control target',800)]};
 const otherTask={...task,id:task.id+'-other',title:'Other edge control task'};
 const otherGraph={...graph,taskId:otherTask.id,id:otherTask.id+'-graph',title:otherTask.title};
 graph.nodes[1].latestRunId='edge-control-run';
 const run={id:'edge-control-run',nodeId:edge.target,status:'completed',compiledContext:{nodeId:edge.target,rootGoal:'Synthetic',slices:[],totalTokens:0,budgetTokens:16000,compiledAt:now},steps:[
  {id:'tool-preview',kind:'tool',callId:'qa-preview',tool:'read_file',argsSummary:'Synthetic preview',status:'ok',preview:'Fixture tool detail',timestamp:now},
  {id:'tool-no-preview',kind:'tool',callId:'qa-no-preview',tool:'list_dir',argsSummary:'No detail',status:'ok',timestamp:now},
  {id:'tool-last-recorded',kind:'tool',callId:'qa-last-recorded',tool:'read_index',argsSummary:'Last entry',status:'running',timestamp:now}
 ],output:'',usage:{promptTokens:0,completionTokens:0,totalTokens:0},startedAt:now};
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:narrow?392:1280,height:820},...(narrow?{hasTouch:true,isMobile:true}:{})});
 const {settings}=await (await page.request.get(url+'/api/settings')).json();
 const writes=[],held=[],denied=[],errors=[],cuts=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
   window.__edgePointerTrace=[];
   for(const type of ['pointerdown','pointerup','click','pointercancel'])document.addEventListener(type,event=>{
     if(event.isTrusted)window.__edgePointerTrace.push({type,pointer:event.pointerType,edge:!!event.target?.closest?.('[data-testid="rf__edge-edge-control-connection"]'),pill:!!event.target?.closest?.('.react-flow__edgelabel-renderer button')});
   },true);
 });
 await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
 await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
  if(m==='GET'){if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
  if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
  if(p==='/api/tasks')return route.fulfill({json:{tasks:[task,otherTask]}});if(p==='/api/tasks/'+otherTask.id)return route.fulfill({json:{task:otherTask,project,graph:otherGraph,messages:[],runs:{[run.id]:run},chatRevision:0}});if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{[run.id]:run},chatRevision:0}});return route.continue();}
  if(m==='PATCH'&&p==='/api/tasks/'+task.id+'/edges/'+edge.id){writes.push(req.postDataJSON());const h=Promise.withResolvers();held.push(h);return route.fulfill(await h.promise);}
  if(m==='PATCH'&&p.endsWith('/graph/positions'))return route.fulfill({json:{ok:true}});
  if(m==='DELETE'&&p==='/api/tasks/'+task.id+'/edges/'+edge.id){cuts.push(p);return route.fulfill({status:200,json:{ok:true}});}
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
 const disclosure=btn(inspector,'read_file Synthetic preview '+(locale==='zh-CN'?'成功':'Succeeded'));
 await disclosure.waitFor();assert.equal(await disclosure.getAttribute('aria-expanded'),'false');await disclosure.click();
 await inspector.getByText('Fixture tool detail',{exact:true}).waitFor();assert.equal(await disclosure.getAttribute('aria-expanded'),'true');
 assert(await disclosure.isVisible(),'expanded trace retains the same single status in its accessible name');
 assert.equal(await inspector.getByRole('button',{name:/list_dir.*No detail/}).count(),0);
 const recorded=inspector.getByText('read_index',{exact:true}).locator('../..');
 assert((await recorded.ariaSnapshot()).includes(locale==='zh-CN'?'最后记录时仍在运行':'Last recorded as running'));
 assert.equal(await recorded.locator('svg.animate-spin').count(),0,'a recorded step must not claim live execution');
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
 const pathPoint=(fraction=.5)=>link.evaluate((el,fraction)=>{
   const path=el.querySelector('path.react-flow__edge-interaction')||el.querySelector('path[stroke="transparent"]');
   if(!path)return null;
   const point=path.getPointAtLength(path.getTotalLength()*fraction).matrixTransform(path.getScreenCTM());
   return {x:point.x,y:point.y,owned:el.contains(document.elementFromPoint(point.x,point.y))};
 },fraction);
 const center=()=>pathPoint(.5);
 const edgePanel=page.getByRole('region',{name:locale==='zh-CN'?'连线详情':'Connection details',exact:true});
 const closeEdge=btn(edgePanel,locale==='zh-CN'?'关闭连线详情':'Close connection details');
 const pill=btn(page,locale==='zh-CN'?'代码变更':'Git diff');
 const freshCenter=async()=>{
   await page.mouse.move(3,3);await pill.waitFor({state:'hidden'});
   const point=await center();assert(point?.owned,'expected the exact midpoint to hit the real SVG path');return point;
 };
 const resetTrace=()=>page.evaluate(()=>{window.__edgePointerTrace=[];});
 const readTrace=()=>page.evaluate(()=>window.__edgePointerTrace);
 const assertSelected=async()=>{
   try{await edgePanel.waitFor({timeout:3000});}catch(error){throw new Error(locale+' center selection failed: '+JSON.stringify(await readTrace()),{cause:error});}
   assert.match(await link.getAttribute('class'),/\bselected\b/);
   const trace=await readTrace();
   assert(trace.some(e=>e.type==='pointerdown'&&e.edge)&&trace.some(e=>e.type==='pointerup'&&e.edge)&&trace.some(e=>e.type==='click'&&e.edge),JSON.stringify(trace));
 };
 // mouse.click(x,y) first moves the pointer. An HTML pill can legitimately
 // settle over the previously hit-tested SVG point between that move and
 // mousePressed. Test actual native SVG presses without introducing an
 // intervening move; the separate ordinary mouse test below exercises a
 // settled exposed path, and the pill test exercises the settled HTML target.
 const exactMouse=await page.context().newCDPSession(page);
 const centerClick=async(point)=>{
   assert(point?.owned,'expected actual hit-tested SVG midpoint');
   await resetTrace();
   await exactMouse.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,x:point.x,y:point.y});
   await exactMouse.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:point.x,y:point.y});
   await assertSelected();
   assert.equal(await pill.getAttribute('aria-expanded'),'false','SVG press must inspect, not open the pill menu');
 };
 try {
   const hit=await center();
   await centerClick(hit);
   await closeEdge.click();await edgePanel.waitFor({state:'hidden'});
   for(let i=0;i<3;i++){
     const point=await freshCenter();await centerClick(point);
     await closeEdge.click();await edgePanel.waitFor({state:'hidden'});
   }
 }finally{await exactMouse.detach();}
 // An ordinary physical pointer move followed by click must remain usable
 // on the uncovered edge even after its hover label has settled at midpoint.
 const middle=await freshCenter();
 await page.mouse.move(middle.x,middle.y);
 await pill.waitFor();
 await paint(page);
 assert(!(await center()).owned,'settled hover pill did not cover the fixture midpoint');
 const bare=await pathPoint(.18);
 assert(bare?.owned,'fixture must expose its SVG edge segment beside the settled label');
 await page.mouse.move(bare.x,bare.y);
 await paint(page);
 const actual=await page.evaluate(({x,y,id})=>Boolean(document.elementFromPoint(x,y)?.closest('[data-testid="rf__edge-'+id+'"]')),{...bare,id:edge.id});
 assert(actual,'real pointer movement must leave the exposed SVG segment as hit target');
 await resetTrace();
 await page.mouse.down();await page.mouse.up();
 await assertSelected();
 assert.equal(await pill.getAttribute('aria-expanded'),'false','uncovered SVG click opened pill menu');
 await closeEdge.click();await edgePanel.waitFor({state:'hidden'});
 // Observe the actual hover label during a held press: never activate on down.
 let point=await freshCenter();await resetTrace();
 const mouseProtocol=await page.context().newCDPSession(page);
 const downAt=p=>mouseProtocol.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,x:p.x,y:p.y});
 const upAt=p=>mouseProtocol.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:p.x,y:p.y});
 const moveAt=p=>mouseProtocol.send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:p.x,y:p.y});
 await downAt(point);
 await pill.waitFor();assert.equal(await edgePanel.count(),0);
 assert((await center()).owned,'hover label took ownership of the active SVG press');
 await upAt(point);await assertSelected();
 await closeEdge.click();await edgePanel.waitFor({state:'hidden'});
 // Drag outside and back must not be reinterpreted as a click.
 point=await freshCenter();await resetTrace();await downAt(point);
 await moveAt({x:point.x,y:point.y+65});await moveAt(point);await upAt(point);await mouseProtocol.detach();await paint(page);
 assert.equal(await edgePanel.count(),0,'drag-away and return incorrectly inspected the edge');
 // Right-click never triggers SVG inspection.
 point=await freshCenter();await page.mouse.click(point.x,point.y,{button:'right'});await paint(page);assert.equal(await edgePanel.count(),0);
 await page.keyboard.press('Escape');
 // Headless Chromium cannot reliably generate a native window blur by
 // activating another tab. Exercise the lifecycle boundary explicitly while
 // a genuine trusted SVG pointer is held, then release with native input.
 point=await freshCenter();const blurProtocol=await page.context().newCDPSession(page);
 await resetTrace();await blurProtocol.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,x:point.x,y:point.y});
 await pill.waitFor();assert((await center()).owned);assert((await readTrace()).some(e=>e.type==='pointerdown'&&e.edge));
 await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await paint(page);
 assert(!(await center()).owned,'simulated window blur left the settled label inert');
 await blurProtocol.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:point.x,y:point.y});await blurProtocol.detach();
 await paint(page);assert.equal(await edgePanel.count(),0,'window blur lifecycle did not cancel the held edge press');
 // Genuine touch cancellation/multitouch and an ordinary tap through CDP.
 point=await freshCenter();
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
 const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
 const at=(p,id)=>({x:p.x,y:p.y,id});
 await resetTrace();await touch('touchStart',[at(point,1)]);await touch('touchCancel',[]);await paint(page);
 assert.equal(await edgePanel.count(),0,'cancelled touch selected the edge');
 assert((await readTrace()).some(e=>e.type==='pointercancel'&&e.pointer==='touch'));
 point=await center();assert(point.owned);await touch('touchStart',[at(point,2)]);await touch('touchStart',[at(point,2),at({x:point.x,y:point.y+65},3)]);
 await touch('touchEnd',[]);await paint(page);assert.equal(await edgePanel.count(),0,'multitouch selected the edge');
 point=await center();assert(point.owned);await resetTrace();await touch('touchStart',[at(point,4)]);await touch('touchEnd',[]);await assertSelected();
 const currentPillPoint=()=>pill.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,owned:el.contains(document.elementFromPoint(x,y))};});
 const pillPoint=await currentPillPoint();
 assert(pillPoint.owned,'selected pill must be directly accessible to touch');
 await touch('touchStart',[at(pillPoint,5)]);await touch('touchEnd',[]);await page.waitForFunction(el=>el.getAttribute('aria-expanded')==='true',await pill.elementHandle());
 const openPillPoint=await currentPillPoint();assert(openPillPoint.owned);await touch('touchStart',[at(openPillPoint,6)]);await touch('touchEnd',[]);await page.waitForFunction(el=>el.getAttribute('aria-expanded')==='false',await pill.elementHandle());
 await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});await cdp.detach();
 const edgeChoice=edgePanel.getByRole('group',{name:l.payload,exact:true});
 assert.equal(await btn(edgeChoice,'diff').getAttribute('aria-pressed'),'true');
 await pill.waitFor();assert.equal(await pill.getAttribute('aria-expanded'),'false');
 await pill.click();assert.equal(await pill.getAttribute('aria-expanded'),'true');
 const menu=page.locator('[id="'+await pill.getAttribute('aria-controls')+'"]');
 const menuDiff=menu.getByRole('button',{name:/^diff(?:\s|$)/});assert.equal(await menuDiff.getAttribute('aria-pressed'),'true');
 for(let n=0;n<8 && !(await menuDiff.evaluate(el=>el===document.activeElement));n++)await page.keyboard.press('Tab');
 assert(await menuDiff.evaluate(el=>el===document.activeElement),'native Tab reaches the open mode choices');
 await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
 await closeEdge.click();await edgePanel.waitFor({state:'hidden'});
 point=await freshCenter();await page.mouse.move(point.x,point.y);await pill.waitFor();await paint(page);
 assert(!(await center()).owned,'settled hover pill must be pointer reachable');
 const mousePill=await currentPillPoint();assert(mousePill.owned,'settled hover action must own its visible center');
 await page.mouse.move(mousePill.x,mousePill.y);await paint(page);
 assert((await currentPillPoint()).owned,'hover-stable pill lost its actual pointer target');
 await resetTrace();await page.mouse.down();await page.mouse.up();
 await edgePanel.waitFor();assert.equal(await pill.getAttribute('aria-expanded'),'true');
 const pillTrace=await readTrace();
 assert(['pointerdown','pointerup','click'].every(type=>pillTrace.some(event=>event.type===type&&event.pill&&!event.edge)),JSON.stringify(pillTrace));
 await pill.focus();await page.keyboard.press('Enter');assert.equal(await pill.getAttribute('aria-expanded'),'false');
 await page.keyboard.press('Enter');assert.equal(await pill.getAttribute('aria-expanded'),'true');
 await page.keyboard.press('Enter');assert.equal(await pill.getAttribute('aria-expanded'),'false');
 // The settled pill's independent Disconnect action retains its own exact
 // click; the DELETE here is intercepted before it can affect any real data.
 const cut=page.locator('.react-flow__edgelabel-renderer').getByRole('button',{name:locale==='zh-CN'?'断开连线':'Disconnect',exact:true});
 await cut.click();await edgePanel.waitFor({state:'hidden'});for(let n=0;n<50&&cuts.length===0;n++)await page.waitForTimeout(20);
 assert.deepEqual(cuts,['/api/tasks/'+task.id+'/edges/'+edge.id]);
 // A task visit change during a held SVG press cannot inspect the new graph,
 // even if graph B happens to reuse the exact same edge and node IDs.
 point=await freshCenter();const switchProtocol=await page.context().newCDPSession(page);
 await switchProtocol.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,x:point.x,y:point.y});
 const otherRow=btn(side,otherTask.title),readOther=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/'+otherTask.id);
 await otherRow.focus();await page.keyboard.press('Enter');await readOther;await page.waitForFunction(el=>el.getAttribute('aria-current')==='page',await otherRow.elementHandle());
 await link.waitFor({state:'attached'});await paint(page);
 await switchProtocol.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:point.x,y:point.y});await switchProtocol.detach();
 await paint(page);assert.equal(await edgePanel.count(),0,'old pointer press inspected a different task visit');
 // Ordinary blank-canvas pan remains a native drag rather than an edge action.
 const viewport=page.locator('.react-flow__viewport'),beforePan=await viewport.evaluate(el=>getComputedStyle(el).transform);
 const blank=await page.locator('.react-flow__pane').evaluate(el=>{const r=el.getBoundingClientRect();
   for(const y of [.72,.55,.88])for(const x of [.2,.5,.7]){const px=r.left+r.width*x,py=r.top+r.height*y;if(document.elementFromPoint(px,py)===el)return {x:px,y:py};}return null;
 });
 assert(blank,'fixture must expose a real blank pane');await page.mouse.move(blank.x,blank.y);await page.mouse.down();await page.mouse.move(blank.x+35,blank.y+20,{steps:4});await page.mouse.up();await paint(page);
 assert.notEqual(await viewport.evaluate(el=>getComputedStyle(el).transform),beforePan,'edge press ownership blocked native canvas pan');
 console.log(locale,'GREEN exact center x4, exposed SVG down/up, held press, drag/return, right-click, touch cancel/multitouch/tap, stable label mouse/touch/keyboard, intercepted cut, simulated blur, cross-visit guard and pan');

 console.log(locale,'1280px GREEN shared edge selector, XML, source, no-op selected reasoning, tool disclosure, exact receipt and no duplicate');
 }
 }
 assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
 }finally{for(const h of held)h.resolve({status:409,json:{error:'fixture cleanup'}});await page.close();}
}}
