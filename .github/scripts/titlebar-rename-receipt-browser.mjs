import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact:true });
const deferred = () => { let resolve; const promise=new Promise(done=>{resolve=done;});return{promise,resolve}; };
const focused=async(page,target)=>page.waitForFunction(el=>el===document.activeElement,await target.elementHandle());

export async function exerciseTitleBarRenameReceipt(browser,{url,projectRoot},{locale='en-US',legacy=false}={}) {
  const zh=locale==='zh-CN', labels={
    rename:zh?'重命名':'Rename', retry:zh?'重试重命名':'Retry rename', cancel:zh?'取消':'Cancel',
    newTask:zh?'新建任务':'New task', settings:zh?'设置':'Settings', expand:zh?'展开侧边栏':'Expand sidebar',
  };
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh});
  const writes=[],errors=[],unexpected=[],sockets=new Set();
  page.on('pageerror',error=>errors.push(error.message));
  const {settings}=await (await page.request.get(url+'/api/settings')).json();
  const now=Date.now();
  let stamp=now+2;
  const project={id:'title-receipt-project',name:'Fixture title project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now};
  let a={id:'title-receipt-a',projectId:project.id,title:'Fixture task A',status:'idle',archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now};
  const b={...a,id:'title-receipt-b',title:'Fixture task B',createdAt:now+1,updatedAt:now+1};
  const taskPath='/api/tasks/'+a.id;
  const sidebar=page.locator('#workbench-sidebar'), header=page.locator('header'), slot=header.locator('.orkeva-titlebar-task-slot');
  const trigger=title=>button(slot,labels.rename+': '+title);
  const field=()=>slot.getByRole('textbox');
  const activate=async control=>zh?control.tap():control.click();
  const open=async task=>{
    const row=button(sidebar,task.title);
    if(!await row.isVisible()){
      const expand=button(page,labels.expand);
      if(await expand.isVisible())await activate(expand);
      if(!await row.isVisible())await activate(button(sidebar,project.name));
    }
    await activate(row);
    await slot.waitFor();
  };
  const waitWrites=async n=>{for(let i=0;i<200&&writes.length<n;i++)await page.waitForTimeout(15);assert.equal(writes.length,n);};
  const transmit=(task)=>{ for(const socket of sockets)socket.send(JSON.stringify({type:'task.updated',timestamp:task.updatedAt,task})); };
  const accept=(index,task)=>writes[index].resolve({json:{task}});
  const commitCanonical=(index,title)=>{
    a={...a,title,updatedAt:++stamp};accept(index,a);
  };
  const reject=index=>writes[index].resolve({status:503,json:{error:'Synthetic transport rejection'}});
  const assertFailed=async raw=>{
    await page.waitForFunction(el=>el?.getAttribute('aria-invalid')==='true',await field().elementHandle());
    assert.equal(await field().inputValue(),raw,'the exact pending/rejected rename draft was lost');
    const alert=slot.getByRole('alert');
    assert(await alert.count()===1,'unconfirmed title needs a single accessible failure');
    assert.equal(await alert.textContent(),zh?'未能保存名称。可重试或取消。':'Could not save name. Retry or cancel.');
    await button(slot,labels.retry).waitFor();
  };
  let cdp;
  try {
    await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>{
      sockets.add(socket);socket.onClose(()=>sockets.delete(socket));socket.onMessage(()=>{});
    });
    await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
      const req=route.request(),path=new URL(req.url()).pathname;
      if(req.method()==='GET'){
        if(path==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
        if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
        if(path==='/api/tasks')return route.fulfill({json:{tasks:[a,b]}});
        if(path==='/api/providers')return route.fulfill({json:{providers:[]}});
        if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
        if(path==='/api/catalog/status')return route.fulfill({json:{status:{modelCount:0,lastSyncAt:0}}});
        const task=[a,b].find(t=>path==='/api/tasks/'+t.id);
        if(task)return route.fulfill({json:{task,project,graph:null,messages:[],chatRevision:0,runs:{}}});
        return route.fulfill({status:404,json:{error:'Isolated fixture read unavailable'}});
      }
      if(req.method()==='PATCH'&&path===taskPath){
        const latch=deferred();writes.push({body:req.postDataJSON(),resolve:latch.resolve});return route.fulfill(await latch.promise);
      }
      unexpected.push([req.method(),path]);return route.fulfill({status:409,json:{error:'No real operation allowed'}});
    });
    await page.goto(url);await open(a);
    const firstTitle=a.title;
    await activate(trigger(firstTitle));await focused(page,field());
    const raw='My requested title  ', canonical=raw.trim();
    await field().fill(raw);await field().evaluate(el=>el.setSelectionRange(2,8));
    await field().press('Enter');await waitWrites(1);
    if(!legacy)assert.equal(await field().getAttribute('aria-busy'),'true');
    const oldReceipt={...a,title:canonical,updatedAt:++stamp};
    a={...a,title:'Unrelated latest title',updatedAt:++stamp};
    assert(sockets.size>0,'fixture did not capture a real task websocket');
    transmit(a);await button(sidebar,a.title).waitFor();
    accept(0,oldReceipt);
    if(legacy){
      await trigger(a.title).waitFor();await activate(trigger(a.title));
      assert.equal(await field().inputValue(),a.title,'expected original TitleBar to lose superseded draft');
      assert.deepEqual(writes.map(w=>w.body),[{title:canonical}]);
      assert.equal(await slot.getByRole('alert').count(),0);
      console.log(locale,'RED superseded title draft silently replaced by newest unrelated authority');
      return;
    }
    await assertFailed(raw);
    assert.equal(await slot.getByRole('alert').count(),1);
    await focused(page,field());
    assert.deepEqual(await field().evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,8],'failed receipt disturbed the active caret/selection');
    const retry=button(slot,labels.retry);
    for(const target of [field(),retry,button(slot,labels.cancel)]) {
      const hit=await target.evaluate(el=>{const r=el.getBoundingClientRect();return r.width>0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});
      assert(hit,'failed editor/retry/cancel clipped by title bar or adjacent controls');
    }
    await activate(retry);await waitWrites(2);assert.deepEqual(writes[1].body,{title:canonical});
    commitCanonical(1,canonical);
    await trigger(canonical).waitFor();await focused(page,trigger(canonical));await button(sidebar,canonical).waitFor();

    // A real composition candidate uses native IME event delivery; Enter and
    // Escape must not save/cancel while the candidate is active.
    await activate(trigger(canonical));await focused(page,field());
    cdp=await page.context().newCDPSession(page);
    for(const key of ['Enter','Escape']){
      const count=writes.length;
      await field().fill('IME candidate');
      await field().press('End');
      await cdp.send('Input.imeSetComposition',{text:'中',selectionStart:1,selectionEnd:1});
      await page.keyboard.press(key);
      assert(await field().isVisible());
      assert.equal(writes.length,count);
      await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
    }
    const failedRaw='Retain transport rejection  ';
    await field().fill(failedRaw);await field().press('Enter');await waitWrites(3);reject(2);await assertFailed(failedRaw);
    await activate(button(sidebar,labels.newTask));
    await slot.waitFor({state:'detached'});
    assert.equal(writes.length,3,'blur/route departure retried rejected rename');
    await open(b);await trigger(b.title).waitFor();
    await open(a);await assertFailed(failedRaw);
    assert.equal(await field().evaluate(el=>el===document.activeElement),false,'reopening a failed draft stole focus from navigation');
    assert.equal(writes.length,3);
    // Weak HTTP success with a mismatched canonical title cannot clear draft.
    await activate(button(slot,labels.retry));await waitWrites(4);
    accept(3,{...a,title:'Mismatched receipt',updatedAt:++stamp});
    await assertFailed(failedRaw);
    assert.equal(writes.length,4);
    await activate(button(slot,labels.retry));await waitWrites(5);commitCanonical(4,failedRaw.trim());
    await trigger(a.title).waitFor();

    // Later typing while an earlier rename is pending must not be discarded
    // by that older successful receipt or implicitly submitted.
    await activate(trigger(a.title));await field().fill('Earlier name');await field().press('Enter');await waitWrites(6);
    const later='Later name  ';await field().fill(later);
    commitCanonical(5,'Earlier name');await button(sidebar,a.title).waitFor();
    assert.equal(await field().inputValue(),later);
    assert.equal(writes.length,6);
    await field().press('Enter');await waitWrites(7);
    // An acknowledgement while a settings overlay has focus must not pull
    // focus back to the retiring title editor.
    await activate(button(sidebar,labels.settings));
    const dialog=page.getByRole('dialog',{name:labels.settings});
    await dialog.waitFor();
    commitCanonical(6,later.trim());
    await slot.locator('input').waitFor({state:'detached'});
    await page.waitForFunction(el=>el.contains(document.activeElement),await dialog.elementHandle());
    await page.keyboard.press('Escape');await trigger(a.title).waitFor();

    // A previous record with the same ID cannot transfer its editor/draft
    // into the new record. The old PATCH receipt remains isolated.
    await activate(trigger(a.title));await field().fill('Old incarnation draft');await field().press('Enter');await waitWrites(8);
    const old={...a,title:'Old incarnation draft',updatedAt:++stamp};
    a={...a,title:'Replacement record',createdAt:++stamp,updatedAt:stamp};
    transmit(a);await button(sidebar,a.title).waitFor();await trigger(a.title).waitFor();
    accept(7,old);await page.waitForTimeout(150);
    assert.equal(await field().count(),0);
    await activate(trigger(a.title));assert.equal(await field().inputValue(),a.title);
    await page.keyboard.press('Escape');await trigger(a.title).waitFor();await focused(page,trigger(a.title));
    assert.equal(writes.length,8);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log(locale,'TitleBar rename: superseded, 503, weak receipt, explicit retry, raw draft across visits, later typing, composition, overlay focus and recreated task; no real mutations.');
  }finally{
    for(const item of writes)item.resolve({status:503,json:{error:'Fixture teardown'}});
    await cdp?.detach().catch(()=>{});await page.close();
  }
}
