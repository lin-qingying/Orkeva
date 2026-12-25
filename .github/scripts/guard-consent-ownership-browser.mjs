import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Every consent request is intercepted before transport, and every other mutation is rejected. */
export async function exerciseGuardConsentOwnership(browser, { url, projectRoot }, locale) {
  const zh = locale === 'zh-CN', width = zh ? 392 : 1280;
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width, height: 820 } });
  const settings = (await (await page.request.get(url + '/api/settings')).json()).settings;
  const stamp = Date.now(), project = { id: 'qa.guard.project', name: 'Synthetic consent project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 2, pinnedFiles: [], detectedDocs: [], createdAt: stamp, updatedAt: stamp };
  const tasks = ['A','B'].map((letter,i) => ({ id: 'qa.guard.'+letter, projectId: project.id,
    title: 'Synthetic consent task '+letter, status:'idle', archived:false,pinned:false,model:'',nodeCount:1,hasGraph:true,
    createdAt:stamp+i,updatedAt:stamp+i }));
  const details = tasks.map((task,i) => {
    const node = { id:'shared-node', type:'code', nodeKind:'process', title:'Consent '+i,
      prompt:'No model or external command', position:{x:25,y:30}, status:'waiting_guard', userPositioned:true,
      guardRequest:{requestId:'req-'+i,action:'Synthetic choice '+i,reason:'Fixture only; no real operation',requestedAt:stamp+i},
      activeTools:[],completedTools:[],tokensUsed:0,config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000} };
    return { task, project, graph:{id:'graph-'+i,taskId:task.id,title:task.title,rootGoal:'Do not execute',status:'idle',
      repoPath:projectRoot,nodes:[node],edges:[],createdAt:stamp+i,updatedAt:stamp+i},messages:[],runs:{},chatRevision:0 };
  });
  const writes=[], denied=[], errors=[], sockets=new Map();
  let respond;
  page.on('pageerror', e=>errors.push(e.message));
  const path = i=>'/api/tasks/'+tasks[i].id+'/nodes/shared-node/guard';
  try {
    await page.addInitScript(() => {
      window.qaDecodedGuardResponses = 0;
      const json = Response.prototype.json;
      Response.prototype.json = async function (...args) {
        const value = await json.apply(this, args);
        if (new URL(this.url, location.href).pathname.endsWith('/guard')) window.qaDecodedGuardResponses++;
        return value;
      };
    });
    await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws', socket=>{
      sockets.set(socket,null);socket.onMessage(raw=>{const msg=JSON.parse(String(raw));if(msg.type==='subscribe')sockets.set(socket,msg.taskId);});
      socket.onClose(()=>sockets.delete(socket));
    });
    await page.route(u=>u.origin===url&&u.pathname.startsWith('/api/'),async route=>{
      const req=route.request(), p=new URL(req.url()).pathname;
      if(req.method()==='GET'){
        if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,startupBehavior:'new_task'}}}});
        if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
        if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
        if(p==='/api/tasks')return route.fulfill({json:{tasks}});
        const detail=details.find(d=>p==='/api/tasks/'+d.task.id);if(detail)return route.fulfill({json:detail});
        return route.continue();
      }
      if(req.method()==='POST'&&[path(0),path(1)].includes(p)&&respond){
        const receipt = respond; writes.push([p,req.postDataJSON()]);receipt.arrived.resolve();const data=await receipt.promise;return route.fulfill(data);
      }
      denied.push([req.method(),p]);return route.fulfill({status:409,json:{error:'Fixture blocks all real writes'}});
    });
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const side=page.locator('#workbench-sidebar');
    const open=async i=>{
      const target=btn(side,tasks[i].title);
      if(!await target.isVisible())await btn(side,project.name).click();
      await target.click(); await page.getByText('Synthetic choice '+i,{exact:false}).first().waitFor();
    };
    const card=page.getByTestId('rf__node-shared-node'), allow=btn(card,zh?'允许':'Allow'),deny=btn(card,zh?'拒绝':'Deny');
    const hold=async (i,choice,control)=>{
      respond={ ...Promise.withResolvers(), arrived:Promise.withResolvers() };
      const current=respond, decoded=await page.evaluate(()=>window.qaDecodedGuardResponses);
      const seen=page.waitForRequest(r=>new URL(r.url()).pathname===path(i));
      await control.focus();await page.keyboard.press('Enter');await seen;await current.arrived.promise;
      assert.deepEqual(writes.at(-1),[path(i),{requestId:details[i].graph.nodes[0].guardRequest.requestId,approved:choice}]);
      return async(status,json)=>{
        const completed=page.waitForResponse(r=>new URL(r.url()).pathname===path(i));current.resolve({status,json});
        await completed;await page.waitForFunction(n=>window.qaDecodedGuardResponses>n,decoded);await paint(page);respond=null;
      };
    };
    await open(0);
    const stale=await hold(0,true,allow);
    const busy=[await allow.getAttribute('aria-disabled'),await deny.getAttribute('aria-disabled')];
    await deny.focus();await page.keyboard.press('Enter');await paint(page);await open(1);await stale(503,{error:'private synthetic old rejection'});
    assert.deepEqual(writes,[[path(0),{requestId:'req-0',approved:true}]],'opposite decisions were both sent for the same guard request');
    assert.deepEqual(busy,['true','true']);assert.equal(await page.getByText('private synthetic old rejection').count(),0);
    assert.equal(await card.getByRole('alert').count(),0);
    const failed=await hold(1,false,deny);await failed(200,{ok:false});
    await card.getByRole('alert').waitFor(); assert.equal(await deny.getAttribute('aria-disabled'),null);
    const accepted=await hold(1,true,allow);await accepted(200,{ok:true});await card.getByRole('status').waitFor();
    assert.equal(await allow.getAttribute('aria-disabled'),'true');await deny.focus();await page.keyboard.press('Space');await paint(page);
    assert.equal(writes.length,3);
    // A replacement request on the same node re-enables both deliberate choices.
    const node=details[1].graph.nodes[0];node.guardRequest={...node.guardRequest,requestId:'new',action:'Replacement synthetic request',requestedAt:stamp+5};
    const subscribed=[...sockets].filter(([,task])=>task===tasks[1].id);assert(subscribed.length>0);
    for(const [socket] of subscribed)socket.send(JSON.stringify({type:'graph.patched',taskId:tasks[1].id,graphId:details[1].graph.id,timestamp:stamp+5,upsertNodes:[node]}));
    await card.getByText('Replacement synthetic request',{exact:false}).first().waitFor();
    assert.equal(await deny.getAttribute('aria-disabled'),null);
    const explicit=await hold(1,false,deny);await explicit(200,{ok:true});assert.equal(writes.length,4);
    assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    console.log('Guard consent '+locale+': opposite choices deduplicated, stale failure isolated, explicit retry and replacement request handled; all four decisions simulated');
  } finally { respond?.resolve({status:409,json:{error:'Fixture closed'}});await page.close(); }
}
