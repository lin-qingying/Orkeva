import assert from 'node:assert/strict';
import {makeIsolatedPage} from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const graphConfig={model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000};

async function exercise(browser,{url,projectRoot,zh}) {
  const page=await makeIsolatedPage(browser,url,{locale:zh?'zh-CN':'en-US',viewport:{width:1370,height:900}});
  const errors=[]; page.on('pageerror',err=>errors.push(err.message));
  const GET=await page.request.get(url+'/api/settings'); assert(GET.ok()); const {settings}=await GET.json();
  const now=Date.now(), project={id:'synthetic-run-owner-project',name:'Synthetic run owner project',repoPath:projectRoot,
    description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:2,createdAt:now,updatedAt:now};
  const node=(id,title,x,session)=>({id,title,type:'tool',nodeKind:'tool',status:'running',prompt:'Inert fixture; never execute',
    position:{x,y:120},config:graphConfig,userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,
    toolConfig:{toolKind:'terminal',command:'synthetic-inert-no-command'},
    toolSnapshot:{status:'running',sessionId:session,ports:[],logTail:[title+' inert output'],consoleErrors:[],networkErrors:[],updatedAt:now}});
  const mainNodes=[node('synthetic-run-a','Run owner Alpine',100,'term-fixture-a'),node('synthetic-run-b','Run owner Beach',500,'term-fixture-b')];
  const shadowNodes=[node('synthetic-run-a','Run owner Harbor',100,'term-fixture-shadow')];
  const task=(id,title,nodes)=> {
    const task={id,title,projectId:project.id,status:'idle',hasGraph:true,model:'',nodeCount:nodes.length,archived:false,pinned:false,createdAt:now,updatedAt:now};
    return {task,project,messages:[],chatRevision:0,runs:{},graph:{id:id+'-graph',taskId:id,title,repoPath:projectRoot,rootGoal:'Inert fixture',
      status:'idle',nodes,edges:[],createdAt:now,updatedAt:now}};
  };
  const main=task('synthetic-run-main','Synthetic run originals',mainNodes), shadow=task('synthetic-run-shadow','Synthetic run replacement',shadowNodes);
  const details=[main,shadow], records=[], pending=[];
  const sockets=new Map();
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>{
    sockets.set(socket,null);
    socket.onMessage(raw=>{const e=JSON.parse(String(raw));if(e.type==='subscribe')sockets.set(socket,e.taskId);});
    socket.onClose(()=>sockets.delete(socket));
  });
  await page.addInitScript(()=>{
    window.syntheticRunReceipts=[];
    const json=Response.prototype.json;
    Response.prototype.json=function(...args){
      const receipt=this.headers.get('X-QA-Run-Receipt'), data=json.apply(this,args);
      if(receipt) void data.then(()=>setTimeout(()=>window.syntheticRunReceipts.push(receipt),0));
      return data;
    };
  });
  const holds=new Map();
  let seq=0;
  const take=(method,path)=>{
    const key=method+' '+path;
    const h={ticket:String(++seq),arrive:Promise.withResolvers(),release:Promise.withResolvers()};
    assert(!holds.has(key)); holds.set(key,h); pending.push(h);
    return h;
  };
  const nodePath=(d,n)=>'/api/tasks/'+d.task.id+'/nodes/'+n.id;
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const r=route.request(), method=r.method(), path=new URL(r.url()).pathname;
    if(method==='GET'){
      if(path==='/api/settings') return route.fulfill({json:{settings:{...settings,locale:zh?'zh-CN':'en-US',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
      if(path==='/api/projects'||path==='/api/projects/'+project.id)return route.fulfill({json:{projects:[project],project}});
      if(path==='/api/tasks')return route.fulfill({json:{tasks:details.map(d=>d.task)}});
      const detail=details.find(d=>path==='/api/tasks/'+d.task.id);
      if(detail)return route.fulfill({json:detail});
      if(details.some(d=>path.startsWith('/api/tasks/'+d.task.id+'/')))return route.fulfill({json:{messages:[],revision:0}});
      return route.continue();
    }
    const record={method,path,body:r.postDataJSON()}; records.push(record);
    const h=holds.get(method+' '+path);
    const target=details.flatMap(d=>d.graph.nodes.map(n=>({d,n}))).find(({d,n})=>path===nodePath(d,n)||path===nodePath(d,n)+'/tool/run');
    if(!target) return route.fulfill({status:409,json:{error:'Synthetic harness blocks all mutations'}});
    if(method!=='PATCH'&&!(method==='POST'&&path.endsWith('/tool/run'))) return route.fulfill({status:409,json:{error:'Synthetic harness blocks all mutations'}});
    const status=h?(holds.delete(method+' '+path),h.arrive.resolve(record),await h.release.promise):200;
    const headers=h?{'X-QA-Run-Receipt':h.ticket}:{};
    if(status!==200)return route.fulfill({status,headers,json:{error:'Synthetic private failure'}});
    return route.fulfill({headers,json:method==='PATCH'?{node:{...target.n,toolConfig:record.body.toolConfig}}:{snapshot:target.n.toolSnapshot}});
  });
  const settle=async(h,status=200)=>{
    h.release.resolve(status);
    await page.waitForFunction(ticket=>window.syntheticRunReceipts.includes(ticket),h.ticket);
    await paint(page);
  };
  const visit=async d=>{
    const entry=btn(page.locator('#workbench-sidebar'),d.task.title);
    if(!await entry.isVisible())await btn(page.locator('#workbench-sidebar'),project.name).click();
    await entry.click();
    await page.getByTestId('rf__node-'+d.graph.nodes[0].id).getByText(d.graph.nodes[0].title,{exact:true}).waitFor();
    await page.waitForFunction(()=>!!document.querySelector('[data-testid^="rf__node-"]'));
  };
  const open=async n=>{
    const card=page.getByTestId('rf__node-'+n.id);
    const opener=btn(card,(zh?'打开交互工作台：':'Open workbench: ')+n.title).filter({hasText:zh?'打开交互工作台':'Open workbench'});
    await opener.click();
    const dialog=page.getByRole('dialog',{name:n.title,exact:true});
    const command=dialog.getByRole('textbox',{name:zh?'终端命令':'Terminal command',exact:true});
    const run=btn(dialog,zh?'重启':'Restart');
    await command.waitFor();
    return {dialog,command,run};
  };
  const close=async ui=>{await page.keyboard.press('Escape');await ui.dialog.waitFor({state:'hidden'});};
  const a=mainNodes[0],b=mainNodes[1],aPath=nodePath(main,a),bPath=nodePath(main,b);
  const start=async(ui,d,n,tag)=>{
    const h=take('PATCH',nodePath(d,n));
    await ui.command.fill(tag);
    await ui.run.click();
    const got=await h.arrive.promise;
    assert.equal(got.body.toolConfig.command,tag);
    return h;
  };
  const runs=path=>records.filter(r=>r.method==='POST'&&r.path===path+'/tool/run');
  const patches=path=>records.filter(r=>r.method==='PATCH'&&r.path===path);
  const issues=[];
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await visit(main);
    // Old PATCH must not authorize a run after a different tool is opened.
    let ui=await open(a);let held=await start(ui,main,a,'stale-a-to-b');
    await close(ui);let next=await open(b);await next.command.fill('later-b-draft');
    await settle(held);
    if(runs(aPath).length!==0)issues.push('late PATCH ran A while B active');
    assert.equal(await next.command.inputValue(),'later-b-draft');
    assert(await next.dialog.isVisible());
    await close(next);
    // Reopening the same graph/node cannot start a second request while old PATCH is pending.
    ui=await open(a);const beforePatch=patches(aPath).length,beforeRun=runs(aPath).length;
    held=await start(ui,main,a,'same-target-original');
    await close(ui);next=await open(a);await next.command.fill('same-target-new-draft');
    if(!await next.run.isDisabled())issues.push('reopened same target Run enabled during outstanding PATCH');
    await next.command.press('Enter');await paint(page);
    if(patches(aPath).length!==beforePatch+1)issues.push('reopened same target duplicated pending PATCH');
    await settle(held);await paint(page);
    if(runs(aPath).length!==beforeRun)issues.push('old opening ran after reopening same target');
    assert.equal(await next.command.inputValue(),'same-target-new-draft');
    await next.run.waitFor();await page.waitForFunction(label=>[...document.querySelectorAll('[role="dialog"] button')].some(b=>b.textContent.trim()===label&&!b.disabled),zh?'重启':'Restart');
    await close(next);
    // A same-opening normal action retains once-only PATCH->POST and explicit failure.
    ui=await open(b);const oldP=patches(bPath).length,oldR=runs(bPath).length;
    held=await start(ui,main,b,'same-opening-control');
    await ui.command.press('Enter');
    const heldRun=take('POST',bPath+'/tool/run');
    await settle(held);
    const runRecord=await heldRun.arrive.promise;
    assert.deepEqual(runRecord.body,{command:'same-opening-control'});
    assert.equal(patches(bPath).length,oldP+1);assert.equal(runs(bPath).length,oldR+1);
    await settle(heldRun,503);
    const failure=ui.dialog.getByRole('alert').filter({hasText:zh?'执行失败':'Execution failed'});
    if(!await failure.count())issues.push('active run failure has no accessible dialog feedback');
    assert.equal(await ui.command.inputValue(),'same-opening-control');
    await close(ui);
    // Same node ID in a later task must not inherit the outstanding run action.
    ui=await open(a);held=await start(ui,main,a,'prior-task');
    const priorRuns=runs(aPath).length;
    await close(ui);await visit(shadow);next=await open(shadowNodes[0]);await next.command.fill('shadow-draft');
    await settle(held);
    if(runs(aPath).length!==priorRuns)issues.push('late PATCH ran earlier task after task switch');
    assert.equal(await next.command.inputValue(),'shadow-draft');
    assert(await next.dialog.isVisible());
    assert.deepEqual(errors,[]);
    console.log('Run ownership',zh?'ZH':'EN',JSON.stringify({issues,patches:records.filter(r=>r.method==='PATCH').length,runs:records.filter(r=>r.method==='POST').length}));
    return issues;
  }finally{
    for(const h of pending)h.release.resolve(503);
    await page.close();
  }
}

export async function exerciseToolWorkbenchRunOwnership(browser, options){
  const failures=[];
  for(const zh of [false,true]) failures.push(...(await exercise(browser,{...options,zh})).map(x=>(zh?'ZH':'EN')+': '+x));
  assert.deepEqual(failures,[],'synthetic workbench ownership violations');
}
