import assert from 'node:assert/strict';
import { ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const nodeConfig={model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000};

export async function exerciseDirectToolReturnSurface(browser,{url,projectRoot},locale){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:810},hasTouch:zh});
  const {settings}=await(await page.request.get(url+'/api/settings')).json();
  const provider=ProviderConfigSchema.parse({id:'qa-tool-return-provider',name:'Synthetic provider',enabled:true,
    endpoints:{chat:url+'/never-dispatch'},models:[{id:'fixture',displayName:'Synthetic model',picked:true,source:'manual'}]});
  const now=Date.now(),project={id:'qa-tool-return-project',name:'Synthetic return project',repoPath:projectRoot,
    description:'',instructions:'',pinnedFiles:[],detectedDocs:[],defaultModel:'',taskCount:2,createdAt:now,updatedAt:now};
  const task=(id,title)=>({id,projectId:project.id,title,status:'idle',model:'',nodeCount:0,hasGraph:false,archived:false,pinned:false,createdAt:now,updatedAt:now});
  const a=task('qa-tool-return-a','Synthetic return A'),b=task('qa-tool-return-b','Synthetic return B');
  const tasks=[a,b],graphs=new Map(),sockets=new Map(),writes=[],unexpected=[],errors=[];
  const pending=[];
  let generation=0;
  page.on('pageerror',err=>errors.push(err.message));
  await page.routeWebSocket('**/ws',socket=>{
    sockets.set(socket,null);socket.onMessage(raw=>{const event=JSON.parse(String(raw));if(event.type==='subscribe')sockets.set(socket,event.taskId);});
    socket.onClose(()=>sockets.delete(socket));
  });
  const graphFor=target=>({id:target.id+'-graph',taskId:target.id,title:target.title,repoPath:projectRoot,
    rootGoal:'Never execute',status:'idle',nodes:[],edges:[],createdAt:target.createdAt,updatedAt:now});
  const arm=(target,tag)=>{
    const item={target,tag,arrive:Promise.withResolvers(),release:Promise.withResolvers()};
    pending.push(item);return item;
  };
  await page.route('**/api/**',async route=>{
    const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
    if(method==='GET'){
      if(path==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',
        roleModels:{...settings.roleModels,assistant:'qa-tool-return-provider/fixture'},
        appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
      if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
      if(path==='/api/projects/'+project.id)return route.fulfill({json:{project}});
      if(path==='/api/providers')return route.fulfill({json:{providers:[provider]}});
      if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      if(path==='/api/tasks')return route.fulfill({json:{tasks}});
      const target=tasks.find(item=>path==='/api/tasks/'+item.id);
      if(target)return route.fulfill({json:{task:target,project,graph:graphs.get(target.id)??null,messages:[],runs:{},chatRevision:0}});
      if(tasks.some(item=>path.startsWith('/api/tasks/'+item.id+'/')))return route.fulfill({json:{messages:[],revision:0}});
      return route.continue();
    }
    const item=pending.find(item=>!item.started&&path==='/api/tasks/'+item.target.id+'/nodes');
    const raw=req.postDataJSON();writes.push({method,path,body:raw});
    if(method!=='POST'||!item){unexpected.push([method,path]);return route.fulfill({status:409,json:{error:'Never execute synthetic tool'}});}
    item.started=true;item.arrive.resolve(raw);await item.release.promise;
    let graph=graphs.get(item.target.id);
    if(!graph){graph=graphFor(item.target);graphs.set(item.target.id,graph);}
    const node={...raw,id:item.tag,title:raw.title,type:raw.type,nodeKind:raw.nodeKind,status:'pending',position:{x:40+generation*370,y:80+generation++*95},
      userPositioned:true,config:nodeConfig,activeTools:[],completedTools:[],tokensUsed:0};
    graph.nodes.push(node);item.target.hasGraph=true;item.target.nodeCount=graph.nodes.length;
    for(const [socket,active] of sockets)if(active===item.target.id)socket.send(JSON.stringify({
      type:'graph.patched',taskId:item.target.id,graphId:graph.id,timestamp:now,upsertNodes:[node]}));
    item.node=node;
    return route.fulfill({status:201,json:{node}});
  });
  const sidebar=page.locator('#workbench-sidebar');
  const inspector=page.getByRole('region',{name:zh?'节点详情':'Node details',exact:true});
  const close=async dialog=>{
    await button(dialog,zh?'关闭':'Close').click();await dialog.waitFor({state:'hidden'});await paint(page);
  };
  const visit=async target=>{
    if(!await sidebar.isVisible())await button(page,zh?'展开侧边栏':'Expand sidebar').click();
    const projectRow=button(sidebar,project.name),row=button(sidebar,target.title);
    if(!await row.isVisible())await projectRow.click();
    await row.scrollIntoViewIfNeeded();await paint(page);
    assert(await row.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),'task row center covered');
    const detail=page.waitForResponse(r=>r.url().endsWith('/api/tasks/'+target.id)&&r.request().method()==='GET');
    await row.click();assert((await detail).ok());
    await page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/).or(page.getByRole('region',{name:zh?'画布':'Canvas',exact:true})).first().waitFor();
  };
  const requestTool=async(item,invoke)=>{
    const observed=page.waitForRequest(r=>r.url().endsWith('/api/tasks/'+item.target.id+'/nodes')&&r.method()==='POST');
    void observed.catch(()=>{});await invoke();await observed;const body=await item.arrive.promise;
    assert.equal(body.type,'tool');assert.equal(body.autoRun,false);return body;
  };
  const accept=async item=>{
    item.release.resolve();await page.getByTestId('rf__node-'+item.tag).waitFor();await paint(page);
  };
  const draft=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const slash=async name=>{await draft().fill(name);await draft().press('Enter');};
  const selectNode=async id=>{
    await button(page,zh?'适应视图':'Fit view').click();await page.waitForTimeout(350);await paint(page);
    const card=page.getByTestId('rf__node-'+id);
    const point=await card.evaluate(el=>{
      const r=el.getBoundingClientRect();
      for(const dy of [.4,.5,.7])for(const dx of [.5,.25,.75]){
        const x=r.x+r.width*dx,y=r.y+r.height*dy;
        const hit=document.elementFromPoint(x,y);
        if(el.contains(hit)&&!hit.closest('button'))return{x,y};
      }
      return null;
    });
    assert(point,'actual canvas card needs visible pointer area');
    if(zh)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
    await inspector.waitFor();
  };
  const inspectorClose=()=>button(inspector,zh?'关闭节点详情':'Close node details');
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await visit(a);
    // Chat-only task: slash creation must not select a new Inspector behind the editor.
    const chat=arm(a,'direct-chat-terminal');
    await requestTool(chat,()=>slash('/terminal'));await accept(chat);
    const terminal=page.getByRole('dialog',{name:zh?'实时终端':'Live Terminal',exact:true});
    await terminal.waitFor();await close(terminal);
    assert.equal(await inspector.count(),0,'Chat direct tool revealed an unrequested inspector');

    // Explicit card selection and Inspector-owned opening still return to the
    // SAME Inspector, not an unrequested collapse or a replacement selection.
    await selectNode(chat.tag);
    const config=inspector.getByRole('tab',{name:zh?'设置':'Config',exact:true});
    await config.click();
    const opener=button(inspector,zh?'打开交互工作台':'Open interactive workbench');
    const before=await inspector.elementHandle();
    await opener.click();await terminal.waitFor();await close(terminal);
    assert(await inspector.evaluate((el,old)=>el===old,before),'Inspector-origin editor replaced the original surface');
    await focused(page,opener);
    // The full-width fallback is an intentional, visible non-modal inspector;
    // dismiss it using its own actual close action before navigating.
    await inspectorClose().click();await inspector.waitFor({state:'hidden'});

    // Canvas node form: Create & Open sees the same independent tool handoff.
    await button(page,zh?'新建节点':'Add node').click();
    const form=page.getByRole('dialog',{name:zh?'新建画布节点':'Create canvas node',exact:true});
    await button(form.getByRole('group',{name:zh?'节点类型':'Node type',exact:true}),zh?'活体软件工具':'Live Tool').click();
    const title=form.getByRole('textbox',{name:zh?'节点标题':'Title',exact:true});
    await title.fill('Synthetic direct canvas tool');
    const canvas=arm(a,'direct-canvas-tool');
    await requestTool(canvas,()=>button(form,zh?'创建并打开工作台':'Create & Open').click());await accept(canvas);
    const created=page.getByRole('dialog',{name:'Synthetic direct canvas tool',exact:true});
    await created.waitFor();await close(created);
    assert.equal(await inspector.count(),0,'NodeComposer direct tool revealed an unrequested inspector');

    // A genuine selected edge is an independent return surface too. The
    // user can open Create & Open without replacing the connection inspector.
    const graph=graphs.get(a.id);
    const edge={id:'qa-tool-return-edge',source:chat.tag,target:canvas.tag,edgeKind:'context',payloadMode:'summary',enabled:true,tokenEstimate:0};
    graph.edges.push(edge);
    for(const [socket,active] of sockets)if(active===a.id)socket.send(JSON.stringify({
      type:'graph.patched',taskId:a.id,graphId:graph.id,timestamp:Date.now(),upsertEdges:[edge]}));
    const edgeWrapper=page.getByTestId('rf__edge-'+edge.id);
    await edgeWrapper.waitFor({state:'attached'});
    await button(page,zh?'适应视图':'Fit view').click();await page.waitForTimeout(350);await paint(page);
    await edgeWrapper.focus();await focused(page,edgeWrapper);await page.keyboard.press('Enter');
    const edgeInspector=page.getByRole('region',{name:zh?'连线详情':'Connection details',exact:true});
    await edgeInspector.waitFor();const edgeBefore=await edgeInspector.elementHandle();
    await button(page,zh?'新建节点':'Add node').click();await form.waitFor();
    await button(form.getByRole('group',{name:zh?'节点类型':'Node type',exact:true}),zh?'活体软件工具':'Live Tool').click();
    await title.fill('Synthetic edge return tool');
    const fromEdge=arm(a,'direct-edge-return-tool');
    await requestTool(fromEdge,()=>button(form,zh?'创建并打开工作台':'Create & Open').click());await accept(fromEdge);
    const edgeTool=page.getByRole('dialog',{name:'Synthetic edge return tool',exact:true});
    await edgeTool.waitFor();await close(edgeTool);
    assert(await edgeInspector.evaluate((el,old)=>el===old,edgeBefore),'tool creation displaced the independent edge inspector');
    assert.equal(await inspector.count(),0);
    await button(edgeInspector,zh?'关闭连线详情':'Close connection details').click();await edgeInspector.waitFor({state:'hidden'});

    // Chat callback from the current task must retire even if the selection
    // changes away and back while its create is in flight.
    const assistant=page.locator('[data-assistant-titlebar-toggle]');
    await assistant.click();await draft().waitFor();
    const changed=arm(a,'retired-selection-tool');
    await requestTool(changed,()=>slash('/terminal'));
    await assistant.click();await draft().waitFor({state:'hidden'});
    await selectNode(chat.tag);await inspectorClose().click();await inspector.waitFor({state:'hidden'});
    await accept(changed);
    assert.equal(await terminal.count(),0,'stale Chat create opened after user selection ABA');

    await visit(b);
    // Retired asynchronous Chat open cannot navigate back over another task.
    const delayed=arm(b,'retired-chat-tool');
    await requestTool(delayed,()=>slash('/terminal'));await visit(a);
    const retiredReceipt=page.waitForResponse(r=>r.url().endsWith('/api/tasks/'+b.id+'/nodes')&&r.request().method()==='POST');
    delayed.release.resolve();await retiredReceipt;
    await paint(page);
    assert.equal(await terminal.count(),0);
    assert.equal(await inspector.count(),0);
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    assert.equal(writes.length,5);
    console.log('Direct tool return surface',locale,'Chat and Canvas Create & Open no implicit selection; explicit node/edge exact return+close; stale selection ABA/task no reopen; all writes intercepted');
  }finally{pending.forEach(item=>item.release.resolve());await page.close();}
}
