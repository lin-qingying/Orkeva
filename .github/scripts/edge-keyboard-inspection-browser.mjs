import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
export async function exerciseEdgeKeyboardInspection(browser,{url,projectRoot='/tmp'},{legacy=false,phaseOnly=false}={}){
for(const [locale,width,remap] of (phaseOnly?[['en-US',392,'phase'],['zh-CN',392,'phase']]:legacy?[['en-US',392,false],['zh-CN',392,false]]:[['en-US',1280,false],['en-US',392,false],['zh-CN',1280,false],['zh-CN',392,false],['en-US',392,true],['zh-CN',392,true],['en-US',392,'phase'],['zh-CN',392,'phase'],['en-US',392,'hold'],['zh-CN',392,'hold']])){
 const zh=locale==='zh-CN', touch=zh&&width===392;
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:810},hasTouch:touch,reducedMotion:'reduce'});
 const taskId='qa-horizontal-task',edgeId='qa-horizontal-edge',otherEdge='qa-horizontal-edge-other';
 const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
   window.__edgeReceipts=[];
   const set=Storage.prototype.setItem;
   Storage.prototype.setItem=function(key,value){const result=set.call(this,key,value);if(key==='orkeva.canvas.viewport.v1:qa-horizontal-task')window.__edgeReceipts.push(JSON.parse(value));return result;};
 });
 const {settings}=await(await page.request.get(url+'/api/settings')).json();
 const now=Date.now(),project={id:'qa-horizontal-project',name:'Horizontal fixture project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',taskCount:1,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now};
 const shared={type:'code',nodeKind:'process',status:'pending',userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic local graph',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}};
 const nodes=[{...shared,id:'qa-horizontal-source',title:'Source node',position:{x:0,y:100}},{...shared,id:'qa-horizontal-target',title:'Target node',position:{x:900,y:100}}];
 const task={id:taskId,projectId:project.id,title:'Horizontal fixture task',status:'idle',archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true,createdAt:now,updatedAt:now};
 const edge={id:edgeId,source:nodes[0].id,target:nodes[1].id,edgeKind:'context',payloadMode:'summary',tokenEstimate:0,enabled:true};
 const graph={id:taskId+'-graph',taskId,title:task.title,rootGoal:'Never execute',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,nodes,
   edges:legacy?[edge]:[edge,{...edge,id:otherEdge}]};
 const keymap=remap?{version:1,user:[
    {op:'bind',binding:{id:'qa-enter-remap',commandId:'toggleSidebar',scope:'global',combo:remap==='phase'?'Up:Enter':remap==='hold'?'Hold:250:Enter':'Enter',priority:900}},
    {op:'bind',binding:{id:'qa-space-sequence',commandId:'toggleSidebar',scope:'global',combo:remap==='phase'?'Repeat:Space':remap==='hold'?'Hold:250:Space':'Seq:Space>>F8',priority:900}}
 ],profiles:[],workspaces:[],macros:[]}:settings.keymap;
 await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
 await page.route('**/api/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  if(req.method()!=='GET'){writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'All writes intercepted before dispatch'}});}
  if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,keymap,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}});
  if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
  if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
  if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
  if(p==='/api/tasks/'+taskId)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});
  return route.fulfill({status:404,json:{}});
 });
 const sidebar=page.locator('#workbench-sidebar'),canvas=page.getByRole('region',{name:zh?'画布':'Canvas',exact:true});
 const wrapper=id=>page.getByTestId('rf__edge-'+id);
 const details=page.getByRole('region',{name:zh?'连线详情':'Connection details',exact:true});
 const fit=button(page,zh?'适应视图':'Fit view'),close=button(details,zh?'关闭连线详情':'Close connection details');
 const activate=control=>touch?control.tap():control.click();
 const isFocused=el=>el.evaluate(node=>node===document.activeElement);
 async function fitView(){const count=await page.evaluate(()=>window.__edgeReceipts.length);await fit.waitFor();await activate(fit);
   await page.waitForFunction(count=>{const receipt=window.__edgeReceipts.slice(count).at(-1),view=document.querySelector('.react-flow__viewport');if(!receipt||!view)return false;const m=new DOMMatrixReadOnly(getComputedStyle(view).transform);return Math.abs(m.a-receipt.zoom)<.002&&Math.abs(m.e-receipt.x)<.002&&Math.abs(m.f-receipt.y)<.002;},count);}
 async function focusByTab(el){for(let i=0;i<85;i++){if(await isFocused(el))return;await page.keyboard.press('Tab');}assert.fail('Tab did not reach exact control');}
 async function selected(id){await details.waitFor();assert.match(await wrapper(id).getAttribute('class'),/\bselected\b/);if(!legacy)assert.doesNotMatch(await wrapper(id===edgeId?otherEdge:edgeId).getAttribute('class'),/\bselected\b/);}
 async function clickStroke(){
  const hit=await canvas.evaluate(root=>{for(const el of root.querySelectorAll('.react-flow__edge[data-id]')){const path=el.querySelector('.react-flow__edge-path');if(!path)continue;for(const f of [.18,.3,.5,.7,.82]){const raw=path.getPointAtLength(path.getTotalLength()*f),point=new DOMPoint(raw.x,raw.y).matrixTransform(path.getScreenCTM());if(el.contains(document.elementFromPoint(point.x,point.y)))return {id:el.getAttribute('data-id'),x:point.x,y:point.y};}}return null;});
  assert(hit,'expected actual visible horizontal path stroke');if(touch)await page.touchscreen.tap(hit.x,hit.y);else await page.mouse.click(hit.x,hit.y);await selected(hit.id);
 }
 try{
 await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByPlaceholder(zh?/^描述目标/:/^Describe your goal/).waitFor();
 const expand=button(page,zh?'展开侧边栏':'Expand sidebar');if(await expand.isVisible())await activate(expand);
 const row=button(sidebar,task.title);if(!(await row.isVisible()))await activate(button(sidebar,project.name));await activate(row);
 for(const n of nodes)await page.getByTestId('rf__node-'+n.id).waitFor();
 const collapse=button(page,zh?'收起侧边栏':'Collapse sidebar');if(await collapse.isVisible())await activate(collapse);await fitView();
 await clickStroke();await activate(close);await details.waitFor({state:'hidden'});
 await fitView();await focusByTab(wrapper(edgeId));assert(await isFocused(wrapper(edgeId)));
 if(legacy){
   await page.keyboard.press('Enter');await paint(page);assert.equal(await details.isVisible(),false);await page.keyboard.press('Space');await paint(page);assert.equal(await details.isVisible(),false);
   assert.doesNotMatch(await wrapper(edgeId).getAttribute('class'),/\bselected\b/);
   console.log(locale,width,'RED trusted Tab+Enter/Space fails to activate, physical stroke works',await wrapper(edgeId).getAttribute('aria-label'));
 }else if(remap==='hold'){
   const before=await sidebar.isVisible();await page.keyboard.down('Enter');await paint(page);assert.equal(await details.count(),0);
   for(let i=0;i<50 && await sidebar.isVisible()===before;i++)await page.waitForTimeout(20);
   await page.keyboard.up('Enter');await paint(page);assert.equal(await details.count(),0);assert.notEqual(await sidebar.isVisible(),before);
   console.log(locale,width,'GREEN exact Hold:Enter owns dispatch without an edge fallback');
 }else if(remap==='phase'){
   const before=await sidebar.isVisible();await page.keyboard.down('Enter');await paint(page);
   assert.equal(await details.count(),0,'release binding lost its focused edge to the down fallback');
   await page.keyboard.up('Enter');await paint(page);assert.notEqual(await sidebar.isVisible(),before,'exact Up:Enter must dispatch');
   if(!(await isFocused(wrapper(edgeId))))await focusByTab(wrapper(edgeId));
   const beforeRepeat=await sidebar.isVisible();await page.keyboard.down('Space');await paint(page);
   assert.equal(await details.count(),0,'repeat binding lost focus to initial default activation');
   await page.keyboard.down('Space');await page.keyboard.up('Space');await paint(page);assert.notEqual(await sidebar.isVisible(),beforeRepeat,'explicit Repeat:Space must dispatch');
   assert.equal(await details.count(),0);
   console.log(locale,width,'GREEN exact Up/Repeat bindings retain their focused origin and own dispatch');
 }else if(remap){
   const before=await sidebar.isVisible();await page.keyboard.press('Enter');await paint(page);
   assert.notEqual(await sidebar.isVisible(),before,'explicit Enter shortcut must win');assert.equal(await details.count(),0);
   if(!(await isFocused(wrapper(edgeId))))await focusByTab(wrapper(edgeId));
   const beforeSequence=await sidebar.isVisible();await page.keyboard.press('Space');await paint(page);assert.equal(await details.count(),0);
   assert.equal(await sidebar.isVisible(),beforeSequence,'sequence must wait for continuation');
   await page.keyboard.press('F8');await paint(page);assert.notEqual(await sidebar.isVisible(),beforeSequence,'pending Space sequence must complete');
   assert.equal(await details.count(),0);
   console.log(locale,width,'GREEN configured Enter and Space sequence own dispatch instead of edge fallback');
 }else{
   const a=wrapper(edgeId),b=wrapper(otherEdge);
   const nameA=await a.getAttribute('aria-label'),nameB=await b.getAttribute('aria-label');assert(nameA.includes('Source node')&&nameA.includes('Target node'));assert.notEqual(nameA,nameB);
   const help=await a.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby'))?.textContent);
   assert(help.includes(zh?'按 Enter 或空格':'Press Enter or Space'));assert(!/press delete/i.test(help));if(zh)assert(!/press enter/i.test(help));
   // A protected native key cannot activate the edge.
   const cdp=await page.context().newCDPSession(page);await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Process',code:'Enter',windowsVirtualKeyCode:229});
   await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Process',code:'Enter',windowsVirtualKeyCode:229});await cdp.detach();assert.equal(await details.count(),0);
   // A genuinely trusted key can move focus during its own bubbling path.
   // The local fallback was registered by the SVG wrapper, but must no longer
   // act once a different actual control owns focus before shortcut arbitration.
   await page.evaluate(fitElement => {
     document.addEventListener('keydown', event => {
       if (event.key === 'Enter' && event.target?.matches?.('g.react-flow__edge')) fitElement.focus({preventScroll:true});
     }, { once:true });
   }, await fit.elementHandle());
   await page.keyboard.press('Enter');await paint(page);
   assert(await isFocused(fit));assert.equal(await details.count(),0,'fallback acted after focus navigated');
   await focusByTab(a);
   await page.keyboard.down('Enter');await selected(edgeId);await page.keyboard.down('Enter');await page.keyboard.up('Enter');await paint(page);assert(await details.isVisible());
   await focusByTab(close);await page.keyboard.press('Enter');await details.waitFor({state:'hidden'});await page.waitForFunction(el=>document.activeElement===el,await a.elementHandle());
   await focusByTab(b);await page.keyboard.press('Space');await selected(otherEdge);await page.keyboard.press('Escape');await details.waitFor({state:'hidden'});
   await page.waitForFunction(el=>document.activeElement===el,await b.elementHandle());
   // A subsequent deliberate user focus must not be stolen by delayed restoration.
   await fit.focus();await paint(page);assert(await isFocused(fit));
   await fitView();await clickStroke();await activate(close);await details.waitFor({state:'hidden'});
   console.log(locale,width,'GREEN named parallel edges, real Tab/Enter/Space, exact selection, keyboard close/focus return, protected/repeat/pointer controls');
 }
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 }finally{await page.close();}
}}
