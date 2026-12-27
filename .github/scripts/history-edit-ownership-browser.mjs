import assert from 'node:assert/strict';
import { AppSettingsSchema, GraphSchema, NodeSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
export async function exerciseHistoryEditOwnership(browser,{url,projectRoot}){
 for(const locale of ['en-US','zh-CN']){
 const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width:1370,height:900}});
 const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const project={id:'chat-audit-project',name:'Synthetic Chat Audit Project',repoPath:projectRoot,pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:2};
 const nodes=[NodeSchema.parse({id:'audit-source',type:'goal',nodeKind:'process',title:'Audit source',prompt:'Synthetic read-only source',userPositioned:true,position:{x:100,y:100}}),
 NodeSchema.parse({id:'audit-destination',type:'code',nodeKind:'process',title:'Audit destination',prompt:'Synthetic read-only destination',userPositioned:true,position:{x:460,y:100}})];
 const graph=GraphSchema.parse({id:'audit-graph',taskId:'audit-task',title:'Synthetic Chat Audit Task',repoPath:projectRoot,rootGoal:'Never run',nodes,edges:[{id:'audit-edge',source:'audit-source',target:'audit-destination',edgeKind:'context',payloadMode:'summary'}],createdAt:1,updatedAt:1});
 const task={id:graph.taskId,title:graph.title,projectId:project.id,model:'',status:'idle',archived:false,pinned:false,nodeCount:nodes.length,hasGraph:true,createdAt:1,updatedAt:1};
 const bTask={...task,id:'audit-other',title:'Synthetic other task',hasGraph:false,nodeCount:0,createdAt:2};
 const msg=(id,role,content,actionCards=[])=>({id,taskId:task.id,role,content,eventKind:'message',toolSteps:[],attachments:[],actionCards,createdAt:1});
 let revision=3;
 const messages=[msg('u1','user','Original historical user content'),msg('a1','assistant','Synthetic historical assistant reply'),
 msg('u2','user','Later historical user content'),msg('a2','assistant','Synthetic later assistant reply',[{id:'edge-card',kind:'edge_updated',title:'Synthetic edge_updated card',detail:'audit-source → audit-destination',targetNodeIds:['audit-destination'],targetEdgeIds:['audit-edge'],payloadMode:'summary'}])];
 const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 const sockets=new Set();
 await page.routeWebSocket('**/*',socket=>{sockets.add(socket);socket.onClose(()=>sockets.delete(socket));});
 await page.route('**/api/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  if(req.method()!=='GET'){writes.push({method:req.method(),path:p,body:req.postDataJSON()});return route.fulfill({status:409,json:{error:'Read-only synthetic audit intercepted write'}});}
  switch(p){
   case '/api/settings':return route.fulfill({json:{settings}});
   case '/api/projects':return route.fulfill({json:{projects:[project]}});
   case '/api/tasks':return route.fulfill({json:{tasks:[task,bTask]}});
   case '/api/tasks/'+task.id:return route.fulfill({json:{task,project,graph,messages,chatRevision:revision,runs:{}}});
   case '/api/tasks/'+task.id+'/messages':return route.fulfill({json:{messages,revision}});
   case '/api/tasks/'+bTask.id:return route.fulfill({json:{task:bTask,project,graph:null,messages:[{...msg('other','user','Other synthetic task history'),taskId:bTask.id}],chatRevision:1,runs:{}}});
   case '/api/providers':return route.fulfill({json:{providers:[]}});
   case '/api/providers/presets':return route.fulfill({json:{presets:[]}});
   case '/api/catalog/status':return route.fulfill({json:{status:null}});
   default:return route.fulfill({status:404,json:{}});
  }
 });
 try{
  await page.goto(url);
  const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title);
  if(!await row.isVisible())await btn(sidebar,project.name).click();
  await row.click();const target=page.getByTestId('rf__node-audit-destination'),edge=page.getByTestId('rf__edge-audit-edge');await target.waitFor();
  const chat=btn(page,zh?'对话':'Chat');if(await chat.getAttribute('aria-pressed')!=='true')await chat.click();
  const edit=btn(page,zh?'编辑并重发第 1 条消息':'Edit & resend message 1');
  const editor=page.getByRole('textbox',{name:zh?'编辑草稿':'Edit draft',exact:true});
  const dock=btn(page,zh?'固定停靠在右侧':'Dock on right'),floating=btn(page,zh?'切换为浮层抽屉':'Switch to floating drawer');
  const editText='Synthetic unsent historical edit — important';
  await edit.focus();await page.keyboard.press('Enter');await editor.waitFor();await editor.fill(editText);
  await editor.press('Control+Home');
  for(let i=0;i<15;i++)await editor.press('ArrowRight');
  for(let i=0;i<9;i++)await editor.press('Shift+ArrowLeft');
  await paint(page);
  const expected=[editText,6,15,'backward'];
  const read=()=>editor.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]);
  assert.deepEqual(await read(),expected);
  const keep=async (phase)=>{
   await editor.waitFor();await paint(page);
   assert.deepEqual(await read(),expected,locale+' '+phase+' lost historical edit or selection');
  };
  await dock.click();await floating.waitFor();await keep('Dock');
  await floating.click();await dock.waitFor();await keep('Float');
  await chat.click();await editor.waitFor({state:'hidden'});
  await chat.click();await dock.waitFor();await keep('Hide/reopen');
  const other=btn(sidebar,bTask.title);
  await other.click();
  await page.getByText('Other synthetic task history',{exact:true}).waitFor();
  assert.equal(await editor.count(),0,'Another task inherited the historical edit');
  await row.click();await target.waitFor();
  if(await chat.getAttribute('aria-pressed')!=='true')await chat.click();
  await keep('Task revisit');
  const save=btn(page,zh?'保存并重发':'Save & resend');
  assert(await save.isEnabled(),'Unchanged revision must still permit explicit resend');
  revision=4;
  assert(sockets.size>0);
  for(const socket of sockets)socket.send(JSON.stringify({type:'chat.history.changed',taskId:task.id,revision,timestamp:Date.now()}));
  await page.getByRole('status').filter({hasText:zh?'聊天记录已更新':'The conversation changed'}).waitFor();
  await keep('Changed revision');
  assert(await save.isDisabled(),'Stale revision authorized unsafe retry');
  await btn(page,zh?'取消':'Cancel').click();await editor.waitFor({state:'hidden'});
  await page.getByRole('button').filter({hasText:'Synthetic edge_updated card'}).click();await paint(page);
  const selection=await page.evaluate(()=>({
    selectedNodes:[...document.querySelectorAll('.react-flow__node.selected')].map(el=>el.dataset.id),
    selectedEdges:[...document.querySelectorAll('.react-flow__edge.selected')].map(el=>el.dataset.id),
  }));
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  assert.equal(await edge.count(),1);assert.deepEqual(selection,{selectedNodes:[],selectedEdges:['audit-edge']});
  console.log('History edit ownership and edge action card',locale,'Dock/Float/Hide/task revisit preserve exact text and selection; changed revision read-only; selects actual edge with zero writes');
 }catch(e){console.error(locale,await page.locator('body').innerText().catch(()=>''));throw e;}
 finally{await page.close();}
 }
}
