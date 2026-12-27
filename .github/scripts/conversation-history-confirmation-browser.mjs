import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const deferred=()=>Promise.withResolvers();
const chatRequest = record => { const { chatTurnId, ...body } = record.body; assert.match(chatTurnId, /^[0-9a-f]{32}$/); return { ...record, body }; };

async function exercise(browser,{url,locale,projectRoot}){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
  const errors=[],writes=[],issues=[],sockets=new Set();
  page.on('pageerror',e=>errors.push(e.message));
  const get=await page.request.get(url+'/api/settings');assert(get.ok());const{settings}=await get.json();
  const now=Date.now(), project={id:'history-confirm-project',name:'Synthetic history project',repoPath:projectRoot,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now,taskCount:2};
  const task=(id,title)=>({id,title,projectId:project.id,status:'idle',archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now});
  const a=task('history-a','Synthetic history task A'),b=task('history-b','Synthetic history task B');
  const message=(task,role,n,content)=>({id:task.id+'-'+role+n,taskId:task.id,role,content,eventKind:'message',toolSteps:[],attachments:[],actionCards:[],createdAt:now+n});
  let messages=[message(a,'user',1,'First prompt synthetic'),message(a,'assistant',1,'First reply synthetic'),
    message(a,'user',2,'Later prompt synthetic'),message(a,'assistant',2,'Later reply synthetic')];
  const bMessages=[message(b,'user',1,'Other task prompt'),message(b,'assistant',1,'Other task reply')];
  let revision=3,hold=null;
  const aPath='/api/tasks/'+a.id+'/messages';
  const olderPath=aPath+'/'+messages[1].id+'/regenerate',latestPath=aPath+'/'+messages[3].id+'/regenerate';
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>{sockets.add(socket);socket.onClose(()=>sockets.delete(socket));});
  await page.addInitScript(()=>{
    window.qaHistoryReceipts=[];
    const json=Response.prototype.json;
    Response.prototype.json=function(...args){const result=json.apply(this,args), ticket=this.headers.get('X-QA-History');
      if(ticket)void result.then(()=>setTimeout(()=>window.qaHistoryReceipts.push(ticket),0));return result;};
  });
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=='GET'){
      const record={path,method:req.method(),body:req.postDataJSON()};writes.push(record);
      if(hold){
        const pending=hold;hold=null;pending.arrive.resolve(record);
        const result=await pending.release.promise;
        return route.fulfill({status:result.status,headers:{'X-QA-History':pending.ticket},json:result.body});
      }
      return route.fulfill({status:503,json:{error:'Synthetic history refusal'}});
    }
    if(path==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[a,b]}});
    if(path==='/api/tasks/'+a.id)return route.fulfill({json:{task:a,project,graph:null,messages,chatRevision:revision,runs:{}}});
    if(path==='/api/tasks/'+b.id)return route.fulfill({json:{task:b,project,graph:null,messages:bMessages,chatRevision:1,runs:{}}});
    if(path===aPath)return route.fulfill({json:{messages,revision}});
    if(path==='/api/tasks/'+b.id+'/messages')return route.fulfill({json:{messages:bMessages,revision:1}});
    if(path==='/api/providers')return route.fulfill({json:{providers:[]}});
    if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(path==='/api/catalog/status')return route.fulfill({json:{status:null}});
    return route.fulfill({status:404,json:{}});
  });
  const visit=async task=>{
    const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title);
    if(!await row.isVisible())await btn(sidebar,project.name).click();
    await row.click();
    await page.getByText(task===a?'Later reply synthetic':'Other task reply',{exact:true}).waitFor();
  };
  const regen=n=>btn(page,zh?'重新生成第 '+n+' 条回复':'Regenerate reply '+n);
  const edit=n=>btn(page,zh?'编辑并重发第 '+n+' 条消息':'Edit & resend message '+n);
  const save=()=>btn(page,zh?'保存并重发':'Save & resend');
  const editor=()=>page.getByRole('textbox',{name:zh?'编辑草稿':'Edit draft',exact:true});
  const cancel=zh?'取消':'Cancel';
  const firstDialog=page.getByRole('dialog',{name:zh?'重新生成较早的回复？':'Regenerate earlier reply?',exact:true});
  const editDialog=page.getByRole('dialog',{name:zh?'重发较早的消息？':'Resend earlier message?',exact:true});
  const confirmRegen=zh?'重新生成并替换后续':'Regenerate and replace later messages';
  const confirmEdit=zh?'重发并替换后续':'Resend and replace later messages';
  const invoke=async(action,dialog,path)=>{
    const request=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname===path).then(()=> 'posted',()=> 'timeout');
    const shown=dialog.waitFor().then(()=> 'dialog',()=> 'timeout');
    await action();return Promise.race([request,shown]);
  };
  const active=async trigger=>{await page.waitForFunction(el=>el===document.activeElement,await trigger.elementHandle());};
  const waitEnabled=async trigger=>{await page.waitForFunction(el=>!el.disabled,await trigger.elementHandle());};
  const settle=async(p,status=503,body={error:'Synthetic private history failure'})=>{
    p.release.resolve({status,body});await page.waitForFunction(ticket=>window.qaHistoryReceipts.includes(ticket),p.ticket);
    await paint(page);
  };
  let seq=0; const take=()=>{const p={ticket:String(++seq),arrive:deferred(),release:deferred()};hold=p;return p;};
  const releaseAfterFailure=async p=>{await settle(p);await regen(1).waitFor();await waitEnabled(regen(1));};
  try{
    await page.goto(url);await visit(a);
    // Historical regeneration needs authorization before the exact revision POST.
    const first=regen(1);await first.focus();const before=writes.length;
    const outcome=await invoke(()=>page.keyboard.press('Enter'),firstDialog,olderPath);
    if(outcome==='posted'){
      issues.push('historical regeneration posted without confirmation');
      await waitEnabled(first);
    }else{
      assert.equal(outcome,'dialog');assert.equal(writes.length,before);
      assert.match(await firstDialog.innerText(),zh?/2 条后续/:/2 later messages/i);
      await active(btn(firstDialog,cancel));
      await page.keyboard.press('Enter');await firstDialog.waitFor({state:'hidden'});await active(first);
      assert.equal(writes.length,before);assert(await page.getByText('Later reply synthetic',{exact:true}).isVisible());
      await first.focus();await page.keyboard.press('Enter');await firstDialog.waitFor();
      const request=take();await btn(firstDialog,confirmRegen).click();await firstDialog.waitFor({state:'hidden'});
      assert.deepEqual(chatRequest(await request.arrive.promise),{path:olderPath,method:'POST',body:{expectedChatRevision:3,expectedTaskCreatedAt:a.createdAt}});
      await releaseAfterFailure(request);
      await page.getByRole('alert').filter({hasText:zh?'重新生成失败':'Could not regenerate'}).waitFor();
      assert.equal(writes.length,before+1);assert(await page.getByText('Later reply synthetic',{exact:true}).isVisible());
    }
    // Editing an earlier user turn is reversible until Save & resend confirms.
    await edit(1).focus();await page.keyboard.press('Enter');await editor().fill('Explicit older edit draft');
    const editStart=writes.length;
    const editOutcome=await invoke(()=>save().click(),editDialog,aPath);
    if(editOutcome==='posted'){
      issues.push('historical edit/resend posted without confirmation');
      await waitEnabled(save());
    }else{
      assert.equal(editOutcome,'dialog');assert.equal(writes.length,editStart);
      await active(btn(editDialog,cancel));await page.keyboard.press('Escape');await editDialog.waitFor({state:'hidden'});
      await active(save());assert.equal(await editor().inputValue(),'Explicit older edit draft');
      await save().click();await editDialog.waitFor();const request=take();
      await btn(editDialog,confirmEdit).click();await editDialog.waitFor({state:'hidden'});
      const record=await request.arrive.promise;
      assert.equal(record.path,aPath);assert.deepEqual(chatRequest(record).body,{content:'Explicit older edit draft',attachments:[],replaceFromMessageId:messages[0].id,expectedChatRevision:3,expectedTaskCreatedAt:a.createdAt});
      await releaseAfterFailure(request);
      await page.getByRole('alert').filter({hasText:zh?'重发失败':'Could not resend'}).waitFor();
      assert.equal(await editor().inputValue(),'Explicit older edit draft');assert.equal(writes.length,editStart+1);
    }
    await btn(page,cancel).click();await editor().waitFor({state:'hidden'});
    // New revision while confirmation is visible expires the original authorization.
    if(outcome==='dialog'){
      await first.focus();await page.keyboard.press('Enter');await firstDialog.waitFor();const oldWrites=writes.length;
      revision=4;messages=[...messages,message(a,'system',3,'Synthetic history revision update')];
      assert(sockets.size>0);for(const socket of sockets)socket.send(JSON.stringify({type:'chat.history.changed',taskId:a.id,revision,timestamp:Date.now()}));
      await firstDialog.waitFor({state:'hidden'});
      await page.getByRole('status').filter({hasText:zh?'对话已更改':'The conversation changed'}).waitFor();
      assert.equal(writes.length,oldWrites);
    }
    // Latest turn needs no extra confirmation; still uses the exact live revision.
    const newReq=take();await regen(2).click();const latest=await newReq.arrive.promise;
    assert.deepEqual(chatRequest(latest),{path:latestPath,method:'POST',body:{expectedChatRevision:revision,expectedTaskCreatedAt:a.createdAt}});
    assert.equal(await firstDialog.count(),0);await settle(newReq);
    await waitEnabled(regen(2));
    await edit(2).focus();await page.keyboard.press('Enter');await editor().fill('Latest edit synthetic draft');
    const lastEdit=take();await save().click();
    assert.deepEqual(chatRequest(await lastEdit.arrive.promise),{path:aPath,method:'POST',body:{content:'Latest edit synthetic draft',attachments:[],replaceFromMessageId:messages[2].id,expectedChatRevision:revision,expectedTaskCreatedAt:a.createdAt}});
    assert.equal(await editDialog.count(),0);await settle(lastEdit);await waitEnabled(save());
    assert.equal(await editor().inputValue(),'Latest edit synthetic draft');await btn(page,cancel).click();
    // Scope confirmation/receipt to A. A real later A response cannot mutate B or steal focus.
    if(outcome==='dialog'){
      await first.focus();await page.keyboard.press('Enter');await firstDialog.waitFor();const pending=take();await btn(firstDialog,confirmRegen).click();
      await pending.arrive.promise;await firstDialog.waitFor({state:'hidden'});
      assert(await first.isDisabled());
      await visit(b);
      await visit(a);
      assert(await first.isDisabled(),'same task revisit bypassed pending history lease');
      await visit(b);
      const draft=page.getByPlaceholder(zh?/继续对话/:/Reply,/);await draft.fill('Later independent task draft');await draft.focus();
      const element=await draft.elementHandle();
      await settle(pending,200,{messages:[messages[0],message(a,'assistant',9,'Replacement A synthetic')],chatRevision:revision+1});
      assert(await page.getByText('Other task reply',{exact:true}).isVisible());
      assert(await element.evaluate(el=>el.isConnected&&el.value==='Later independent task draft'&&el===document.activeElement));
      assert.equal(await page.getByText('Replacement A synthetic',{exact:true}).count(),0);
    }
    assert.deepEqual(errors,[]);
    console.log('Conversation history confirmation',locale,JSON.stringify({issues,writes:writes.map(x=>({path:x.path,revision:x.body.expectedChatRevision}))}));
    return issues;
  }catch(error){console.error('observed',locale,issues,await page.locator('body').innerText().catch(()=>''));throw error;}
  finally{await page.close();}
}
export async function exerciseConversationHistoryConfirmation(browser,{url,projectRoot}){
  const issues=[];for(const locale of ['en-US','zh-CN'])issues.push(...(await exercise(browser,{url,projectRoot,locale})).map(x=>locale+': '+x));
  assert.deepEqual(issues,[],'conversation history confirmation violations');
}
