import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const error='Synthetic creation rejected before any resource is created';
const labels={
  'en-US':{add:'Add local project',name:'Display name',desc:'Description',create:'Create',choose:'Choose folder…',cancel:'Cancel',close:'Close',newNode:'Add node',nodeDialog:'Create canvas node',title:'Title',prompt:'Node prompt',type:'Node type',decision:'Decision',code:'Code',nodeSubmit:'Create node',switch:'Run immediately after creating',append:'Append',child:'Append downstream node (from Synthetic root)',decisionPrompt:'Decision question',options:'Options (one per line)',edge:'Edge kind',payload:'Payload mode',produces:'Produces',context:'Context',status:'Creating…'},
  'zh-CN':{add:'添加本地项目',name:'项目名称',desc:'备注',create:'创建',choose:'选择文件夹…',cancel:'取消',close:'关闭',newNode:'新建节点',nodeDialog:'新建画布节点',title:'节点标题',prompt:'节点执行指令 (Prompt)',type:'节点类型',decision:'交互决策',code:'代码实现',nodeSubmit:'创建节点',switch:'创建后立即开始执行',append:'追加下游',child:'追加下游节点（上游：Synthetic root）',decisionPrompt:'需要决策的问题描述',options:'候选方案（每行一个）',edge:'连线语义类型',payload:'上下文载荷模式',produces:'产出物化',context:'上下文输入',status:'正在创建…'},
};
const node=(id,title,type='decision',position={x:100,y:100})=>({id,title,type,nodeKind:type==='decision'?'decision':'process',prompt:'Synthetic no execution',status:'pending',position,userPositioned:true,
  config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000},activeTools:[],completedTools:[],tokensUsed:0,
  ...(type==='decision'?{decisionState:{question:'Synthetic only',options:[],allowCustom:true}}:{})});

export async function exerciseCreateFormPending(browser,{url},locale='en-US',{diagnose=false}={}){
  const zh=locale==='zh-CN',l=labels[locale];
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:1280,height:820},hasTouch:zh});
  const settings=(await (await page.request.get(url+'/api/settings')).json()).settings;
  const project={id:'qa-create-project',name:'Synthetic fixture project',repoPath:'/synthetic/existing',description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:1,updatedAt:1};
  const task={id:'qa-create-task',title:'Synthetic fixture task',projectId:project.id,status:'idle',archived:false,pinned:false,model:'',nodeCount:1,hasGraph:true,createdAt:1,updatedAt:1};
  const root=node('qa-create-root','Synthetic root');
  const graph={id:'qa-create-graph',taskId:task.id,title:task.title,repoPath:project.repoPath,rootGoal:'Synthetic only',status:'idle',nodes:[root],edges:[],createdAt:1,updatedAt:1};
  const projects=[project],writes=[],unexpected=[],errors=[],queue=[],sockets=new Map();
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>{
    sockets.set(socket,null);socket.onMessage(raw=>{const msg=JSON.parse(String(raw));if(msg.type==='subscribe')sockets.set(socket,msg.taskId);});socket.onClose(()=>sockets.delete(socket));
  });
  await page.route(u=>u.origin===url&&u.pathname.startsWith('/api/'),async route=>{
    const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
    if(m==='GET'){
      if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'system',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true},
        // This gate covers form ownership, not the separately tested camera follower.
        canvas:{...settings.canvas,autoFollowActive:false}}}});
      if(p==='/api/projects')return route.fulfill({json:{projects}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
      if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],chatRevision:0,runs:{}}});
      if(p==='/api/tasks/'+task.id+'/messages')return route.fulfill({json:{messages:[],revision:0}});
      if(p.startsWith('/api/projects/'))return route.fulfill({json:{project:projects.find(x=>p==='/api/projects/'+x.id),changes:[],entries:[]}});
      return route.continue();
    }
    if(m==='POST'&&p==='/api/workspace/native-picker'){
      const body=req.postDataJSON();if(body.action==='capability')return route.fulfill({json:{status:'capability',available:true}});
      if(body.action==='pick')return route.fulfill({json:{status:'selected',kind:'directory',path:'/synthetic/selected'}});
    }
    const entry={method:m,path:p,body:req.postDataJSON()};writes.push(entry);
    const request=queue.find(x=>!x.started&&x.path===p);
    if(m!=='POST'||!request){unexpected.push(entry);return route.fulfill({status:409,json:{error:'Unplanned synthetic write prohibited'}});}
    request.started=true;request.arrival.resolve(entry.body);
    const ok=await request.release.promise;
    if(!ok)return route.fulfill({status:409,json:{error}});
    if(p==='/api/projects'){
      const created={...project,id:'qa-create-new',name:entry.body.name,repoPath:entry.body.repoPath,description:entry.body.description,taskCount:0,createdAt:2,updatedAt:2};
      projects.push(created);return route.fulfill({status:201,json:{disposition:'created',requestedPath:entry.body.repoPath,resolvedPath:entry.body.repoPath,project:created}});
    }
    const created=node('qa-create-'+request.number,entry.body.title,entry.body.type,{x:430+request.number*120,y:150});
    graph.nodes.push(created);task.nodeCount=graph.nodes.length;
    for(const [socket,active] of sockets)if(active===task.id)socket.send(JSON.stringify({type:'graph.patched',taskId:task.id,graphId:graph.id,timestamp:Date.now(),upsertNodes:[created]}));
    return route.fulfill({status:201,json:{node:created}});
  });
  const hold=path=>{const h={path,number:queue.length+1,started:false,arrival:Promise.withResolvers(),release:Promise.withResolvers()};queue.push(h);return h;};
  const submit=async(h,field)=>{
    const request=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname===h.path);
    void request.catch(()=>{});await field.press('Enter');await request;return h.arrival.promise;
  };
  const settle=async(h,ok)=>{
    const receipt=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===h.path);
    h.release.resolve(ok);assert.equal((await receipt).status(),ok?201:409);await paint(page);
  };
  const state=field=>field.evaluate(el=>({value:el.value,readOnly:el.readOnly,focused:el===document.activeElement,selection:[el.selectionStart,el.selectionEnd]}));
  // User-level key, not programmatic fill, against the actual pending input.
  const edit=async field=>{await field.press('End');await page.keyboard.insertText(' LATE');return state(field);};
  const tap=async target=>{await target.scrollIntoViewIfNeeded();const b=await target.boundingBox();assert(b);if(zh)await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);else await page.mouse.click(b.x+b.width/2,b.y+b.height/2);};
  const pending=async(dialog,field,submitButton,controls,initial,h)=>{
    const before=await state(field);const after=await edit(field);
    const observed={before,after,disabled:await Promise.all(controls.map(control=>control.isDisabled())),busy:await dialog.locator('form').getAttribute('aria-busy')};
    if(diagnose){console.log('BASELINE',locale,h.path,JSON.stringify(observed));return;}
    assert.deepEqual(before,{value:initial,readOnly:true,focused:true,selection:[initial.length,initial.length]});
    assert.deepEqual(after,before);
    await dialog.getByRole('status').filter({hasText:l.status}).waitFor();
    assert.equal(observed.busy,'true');assert(observed.disabled.every(Boolean),JSON.stringify(observed));
    assert(await submitButton.isDisabled());const count=writes.length;
    await field.press('Enter');await tap(submitButton);
    await paint(page);assert.equal(writes.length,count,'pending request duplicated by keyboard/pointer');
  };
  const visit=async()=>{
    const sidebar=page.locator('#workbench-sidebar'),projectRow=btn(sidebar,project.name);
    await projectRow.waitFor();if(await projectRow.getAttribute('aria-expanded')==='false')await projectRow.click();
    await btn(sidebar,task.title).click();await page.getByTestId('rf__node-'+root.id).waitFor();
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await btn(page.locator('#workbench-sidebar'),l.add).click();
    const form=page.getByRole('dialog',{name:l.add,exact:true});
    const name=form.getByRole('textbox',{name:l.name,exact:true}),desc=form.getByRole('textbox',{name:l.desc,exact:true});
    await desc.fill('Synthetic project memo');await name.fill('Synthetic submitted project');await name.press('End');
    let h=hold('/api/projects');assert.deepEqual(await submit(h,name),{repoPath:'/synthetic/selected',name:'Synthetic submitted project',description:'Synthetic project memo'});
    await pending(form,name,btn(form,l.create),[btn(form,l.choose),btn(form,l.cancel),btn(form,l.close)],'Synthetic submitted project',h);
    if(diagnose){await edit(desc);console.log('BASELINE project desc',locale,await state(desc));await settle(h,true);await form.waitFor({state:'hidden'});}
    else{
      assert((await edit(desc)).readOnly);assert.equal(await desc.inputValue(),'Synthetic project memo');
      await page.keyboard.press('Escape');assert(await form.isVisible());await settle(h,false);await form.getByRole('alert').filter({hasText:error}).waitFor();
      assert.equal(await name.inputValue(),'Synthetic submitted project');assert.equal(await desc.inputValue(),'Synthetic project memo');await focused(page,desc);
      await name.fill('Synthetic retry project');h=hold('/api/projects');assert.equal((await submit(h,name)).name,'Synthetic retry project');await settle(h,true);await form.waitFor({state:'hidden'});
      await btn(page.locator('#workbench-sidebar'),'Synthetic retry project').waitFor();
    }
    await visit();
    await btn(page,l.newNode).click();
    const editor=page.getByRole('dialog',{name:l.nodeDialog,exact:true});
    const title=editor.getByRole('textbox',{name:l.title,exact:true}),prompt=editor.getByRole('textbox',{name:l.prompt,exact:true});
    const decision=btn(editor.getByRole('group',{name:l.type,exact:true}),l.decision);
    const run=editor.getByRole('switch',{name:l.switch,exact:true});
    await prompt.fill('Synthetic initial prompt');await title.fill('Synthetic submitted node');await title.press('End');
    h=hold('/api/tasks/'+task.id+'/nodes');const body=await submit(h,title);assert.deepEqual([body.title,body.prompt,body.type,body.autoRun],['Synthetic submitted node','Synthetic initial prompt','code',false]);
    await pending(editor,title,btn(editor,l.nodeSubmit),[decision,run],'Synthetic submitted node',h);
    if(diagnose){await tap(decision);console.log('BASELINE standalone changed type',locale,await decision.getAttribute('aria-pressed'));await settle(h,true);await editor.waitFor({state:'hidden'});}
    else{
      await edit(prompt);assert.equal(await prompt.inputValue(),'Synthetic initial prompt');
      await tap(decision);assert.equal(await decision.getAttribute('aria-pressed'),'false');
      await tap(run);assert.equal(await run.getAttribute('aria-checked'),'false');
      await settle(h,false);await editor.getByRole('alert').filter({hasText:error}).waitFor();
      assert.equal(await title.inputValue(),'Synthetic submitted node');assert.equal(await prompt.inputValue(),'Synthetic initial prompt');
      await title.fill('Synthetic retry node');h=hold('/api/tasks/'+task.id+'/nodes');assert.equal((await submit(h,title)).title,'Synthetic retry node');await settle(h,true);await editor.waitFor({state:'hidden'});
    }
    const createdNodeId='qa-create-'+h.number;
    await btn(page,zh?'适应视图':'Fit view').click();
    if(!diagnose){
      // A software-tool selection is a portaled shared Select, not a plain input.
      // Intercept its create before any tool could start, and check the same
      // disabled trigger and reopening after a definitive rejection.
      await btn(page,l.newNode).click();
      await btn(editor.getByRole('group',{name:l.type,exact:true}),zh?'活体软件工具':'Live Tool').click();
      const kind=editor.getByRole('combobox',{name:zh?'软件工具类型':'Software tool',exact:true});
      const command=editor.getByRole('textbox',{name:zh?'启动命令（可选）':'Command (optional)',exact:true});
      const toolSubmit=btn(editor,zh?'创建并打开工作台':'Create & Open');
      await command.fill('synthetic never execute');await title.fill('Synthetic tool draft');await title.press('End');
      h=hold('/api/tasks/'+task.id+'/nodes');assert.equal((await submit(h,title)).toolConfig.command,'synthetic never execute');
      await pending(editor,title,toolSubmit,[kind], 'Synthetic tool draft',h);
      await edit(command);assert.equal(await command.inputValue(),'synthetic never execute');
      await tap(kind);assert.equal(await kind.getAttribute('aria-expanded'),'false');
      assert.equal(await page.getByRole('listbox').count(),0);
      await settle(h,false);await editor.getByRole('alert').filter({hasText:error}).waitFor();
      assert.equal(await kind.isEnabled(),true);assert.equal(await command.inputValue(),'synthetic never execute');
      await kind.click();const choices=page.getByRole('listbox');await choices.waitFor();
      await choices.getByRole('option',{name:zh?'接口调试 (HTTP Client)':'HTTP Client',exact:true}).click();
      assert.equal(await kind.getAttribute('aria-expanded'),'false');
      assert.equal(await title.inputValue(),'Synthetic tool draft');await btn(editor,l.cancel).click();
    }
    // A delayed graph patch may have changed the nodes/bounds since the prior
    // fit. Exercise the real user's Fit control on the now-arrived graph.
    await page.getByTestId('rf__node-'+createdNodeId).waitFor();
    await btn(page,zh?'适应视图':'Fit view').click();
    await paint(page);
    const parent=page.getByTestId('rf__node-'+root.id),parentTitle=parent.getByText(root.title,{exact:true});
    const hit=await parentTitle.evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      const target=document.elementFromPoint(x,y);
      return {x,y,hit:target===el||el.contains(target),target:target?.tagName,sidebar:Boolean(target?.closest('#workbench-sidebar'))};
    });
    assert(hit.hit,'Fit did not expose the real parent title: '+JSON.stringify(hit));
    await parentTitle.click();
    // Inspector Append menu opens the actual typed downstream editor.
    await btn(page,l.append).click();
    await page.getByRole('menu',{name:l.append,exact:true}).getByRole('menuitem',{name:l.decision,exact:true}).click();
    const child=page.getByRole('dialog',{name:l.child,exact:true});
    const childTitle=child.getByRole('textbox',{name:l.title,exact:true});
    const question=child.getByRole('textbox',{name:l.decisionPrompt,exact:true}),options=child.getByRole('textbox',{name:l.options,exact:true});
    const produced=btn(child.getByRole('group',{name:l.edge,exact:true}),l.produces);
    const full=btn(child.getByRole('group',{name:l.payload,exact:true}),'full');
    await question.fill('Synthetic question');await options.fill('A\nB');await childTitle.fill('Synthetic downstream node');await childTitle.press('End');
    h=hold('/api/tasks/'+task.id+'/nodes/'+root.id+'/append');const append=await submit(h,childTitle);assert.equal(append.title,'Synthetic downstream node');assert.equal(append.edgeKind,'context');
    await pending(child,childTitle,btn(child,l.nodeSubmit),[produced,full], 'Synthetic downstream node',h);
    if(diagnose){await tap(produced);console.log('BASELINE append edge changed',locale,await produced.getAttribute('aria-pressed'));await settle(h,true);await child.waitFor({state:'hidden'});}
    else{
      await edit(question);await edit(options);assert.equal(await question.inputValue(),'Synthetic question');assert.equal(await options.inputValue(),'A\nB');
      await tap(produced);assert.equal(await produced.getAttribute('aria-pressed'),'false');
      // The pending dialog may be dismissed, but it must not call the request a cancellation.
      await child.getByRole('status').filter({hasText:zh?'仍会':'continues'}).waitFor();
      await page.keyboard.press('Escape');await child.waitFor({state:'hidden'});
      await btn(page,l.newNode).click();await editor.waitFor();await title.fill('New independent unsent draft');
      await settle(h,true);assert(await editor.isVisible());assert.equal(await title.inputValue(),'New independent unsent draft');await focused(page,title);
      await btn(editor,l.cancel).click();
    }
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.equal(writes.length,diagnose?3:6);
    console.log('CREATE FORM',locale,diagnose?'baseline':'pass',JSON.stringify(writes.map(w=>[w.path,w.body.title??w.body.name])));
  }finally{for(const h of queue)h.release.resolve(false);await page.close();}
}
