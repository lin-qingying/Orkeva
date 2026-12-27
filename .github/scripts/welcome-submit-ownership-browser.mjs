import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair, syntheticChatHistories } from './ordinary-send-fixture.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

async function exercise(browser,{url,locale}){
  const zh=locale==='zh-CN', page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:810},...(zh?{hasTouch:true,isMobile:true}:{})});
  const issues=[], errors=[], writes=[], detailGets=[], created=[], sends=[];
  page.on('pageerror',err=>errors.push(err.message));
  const project={id:'welcome-submit-project',name:'Synthetic welcome project',repoPath:'/synthetic/welcome',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:1};
  const make=(id,title,createdAt)=>({id,title,model:'fixture/bravo',projectId:project.id,status:'idle',archived:false,pinned:false,hasGraph:false,nodeCount:0,createdAt,updatedAt:createdAt});
  const existing=make('existing','Later existing task',1),stale=make('stale','Created stale task',2),live=make('live','Created live task',3);
  const known=[existing], byId=[existing,stale,live];
  const histories=syntheticChatHistories();
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never'},models:[{id:'bravo',displayName:'Bravo',picked:true,source:'manual'}]});
  const holdCreate=new Map(),holdSend=new Map(), pending=[];
  let createOrdinal=0, seq=0;
  function hold(map,key){
    const phase={arrive:Promise.withResolvers(),release:Promise.withResolvers(),ticket:String(++seq)};
    map.set(key,phase);pending.push(phase);return phase;
  }
  await page.routeWebSocket('**/*',()=>{});
  await page.addInitScript(()=>{
    window.qaWelcomeReceipts=[];
    const json=Response.prototype.json;
    Response.prototype.json=function(...args){const result=json.apply(this,args), ticket=this.headers.get('X-QA-Welcome');
      if(ticket)void result.then(()=>setTimeout(()=>window.qaWelcomeReceipts.push(ticket),0));return result;};
  });
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
    if(method==='POST'&&path==='/api/tasks'){
      const task=[stale,live][createOrdinal++]; const body=req.postDataJSON();created.push(body);
      const phase=holdCreate.get(task?.id);
      if(!phase)return route.fulfill({status:409,json:{error:'Unexpected synthetic create'}});
      phase.arrive.resolve(body);const status=await phase.release.promise;
      if(status===201)known.push(task);
      return route.fulfill({status,headers:{'X-QA-Welcome':phase.ticket},json:status===201?{task}:{error:'Synthetic create failure'}});
    }
    if(method==='POST'&&/^\/api\/tasks\/(existing|stale|live)\/messages$/.test(path)){
      const id=path.split('/')[3],body=req.postDataJSON();sends.push({id,body});
      const phase=holdSend.get(id);if(phase)holdSend.delete(id);
      if(phase)phase.arrive.resolve(body);
      const status=phase?await phase.release.promise:200;
      const owner=byId.find(task=>task.id===id);
      const pair=syntheticOrdinaryPair(id,body,sends.length);
      const history=status===200?histories.append(owner,[pair.userMessage,pair.assistantMessage]):histories.read(owner);
      return route.fulfill({status,headers:phase?{'X-QA-Welcome':phase.ticket}:{},json:status===200
        ?{...pair,chatRevision:history.revision}
        :{error:'Synthetic possible unknown receipt'}});
    }
    if(method!=='GET'){writes.push(method+' '+path);return route.fulfill({status:409,json:{}});}
    switch(path){
      case '/api/settings':return route.fulfill({json:{settings}});
      case '/api/projects':return route.fulfill({json:{projects:[project]}});
      case '/api/tasks':return route.fulfill({json:{tasks:known}});
      case '/api/providers':return route.fulfill({json:{providers:[provider]}});
      case '/api/providers/presets':return route.fulfill({json:{presets:[]}});
      case '/api/catalog/status':return route.fulfill({json:{status:null}});
      default:{const task=byId.find(d=>path==='/api/tasks/'+d.id);if(task){detailGets.push(task.id);const history=histories.read(task);return route.fulfill({json:{task,project,graph:null,runs:{},messages:history.messages,chatRevision:history.revision}})}return route.fulfill({status:404,json:{}});}
    }
  });
  const draft=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const send=()=>btn(page,zh?'发送':'Send');
  const waitEditable=async()=>{await draft().waitFor();await btn(page,'Bravo').waitFor();};
  const openProject=async()=>{
    const pName=zh?'选择项目':'Select project';
    await btn(page,pName).click();await page.getByRole('dialog',{name:pName,exact:true}).getByRole('option',{name:project.name,exact:true}).click();
  };
  const visit=async task=>{
    const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title);
    if(!await row.isVisible())await btn(sidebar,project.name).click();
    const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+task.id);
    await row.click();assert((await response).ok());await waitEditable();
  };
  const welcome=async()=>{
    await btn(page,zh?'新建任务':'New task').click();
    await waitEditable();await openProject();
  };
  const attach=async name=>{
    await btn(page,zh?'添加素材或工具':'Add items').click();const promise=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();await(await promise).setFiles({name,mimeType:'text/plain',buffer:Buffer.from(name+' synthetic')});
    await btn(page,zh?'移除附件：'+name:'Remove attachment: '+name).waitFor();
  };
  const settle=async(phase,status)=>{
    phase.release.resolve(status);
    await page.waitForFunction(ticket=>window.qaWelcomeReceipts.includes(ticket),phase.ticket);await paint(page);
  };
  try{
    await page.goto(url);await waitEditable();await openProject();
    await draft().fill('Original stale welcome');await attach('original-stale.txt');
    const stalePhase=hold(holdCreate,'stale');
    await send().click();await stalePhase.arrive.promise;
    await visit(existing);await draft().fill('Newer independent task draft');await draft().focus();
    const independent=await draft().elementHandle();
    await settle(stalePhase,201);
    if(await independent.evaluate(el=>!(el.isConnected&&el.value==='Newer independent task draft'&&document.activeElement===el)))issues.push('late create stole later task or its draft/focus');
    if(detailGets.includes('stale'))issues.push('late create caused implicit visit to stale task');
    if(sends.some(x=>x.id==='stale'))issues.push('late create started original message after leaving welcome');
    if(!detailGets.includes('stale')){
      await visit(stale);
      assert.equal(await draft().inputValue(),'Original stale welcome');
      await btn(page,zh?'移除附件：original-stale.txt':'Remove attachment: original-stale.txt').waitFor();
      await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      assert(sends.some(x=>x.id==='stale'&&x.body.content==='Original stale welcome'&&x.body.expectedTaskCreatedAt===stale.createdAt&&x.body.attachments[0]?.label==='original-stale.txt'));
    }
    await welcome();
    await draft().fill('Original live welcome');await attach('original-live.txt');
    const create=hold(holdCreate,'live'), message=hold(holdSend,'live');
    await send().click();await create.arrive.promise;
    // More authored material while creation is pending must stay distinct from the submitted snapshot.
    await draft().fill('Newer text during create');await attach('newer-live.txt');
    await settle(create,201);
    const originalRequest=await message.arrive.promise;
    assert.equal(originalRequest.content,'Original live welcome');
    assert.equal(originalRequest.expectedTaskCreatedAt,live.createdAt);
    assert.deepEqual(originalRequest.attachments.map(x=>x.label),['original-live.txt']);
    await waitEditable();
    if(await draft().inputValue()!=='Newer text during create')issues.push('newer welcome edits lost at deliberate task transition');
    // While the first message is pending, the exact target draft remains single-flight.
    if(await send().count() && !await send().isDisabled())issues.push('initial pending send allowed another message');
    await settle(message,503);
    if(await draft().inputValue()!=='Newer text during create')issues.push('rejected first message erased newer draft');
    const recovery=btn(page,zh?'恢复未确认草稿':'Restore unconfirmed draft');
    if(!await recovery.isVisible())issues.push('rejected first message original draft unavailable');
    else{
      await recovery.click();
      const confirm=page.getByRole('dialog',{name:zh?'切换到未确认草稿？':'Switch to unconfirmed draft?',exact:true});
      await confirm.waitFor();
      await btn(confirm,zh?'切换草稿':'Switch draft').click();await confirm.waitFor({state:'hidden'});
      assert.equal(await draft().inputValue(),'Original live welcome');
      await btn(page,zh?'移除附件：original-live.txt':'Remove attachment: original-live.txt').waitFor();
      await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      const last=sends.at(-1);assert.equal(last.id,'live');assert.equal(last.body.content,'Original live welcome');assert.equal(last.body.expectedTaskCreatedAt,live.createdAt);
      assert.deepEqual(last.body.attachments.map(x=>x.label),['original-live.txt']);
      // The other unsent draft is still available after retrying the original.
      const saved=btn(page,zh?'恢复保留草稿':'Restore retained draft');await saved.waitFor();await saved.click();
      await page.waitForFunction(()=>document.querySelector('textarea[placeholder]')?.value==='Newer text during create');
      await btn(page,zh?'移除附件：newer-live.txt':'Remove attachment: newer-live.txt').waitFor();
    }
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log('Welcome receipt ownership',locale,JSON.stringify({issues,created:created.length,sends:sends.map(x=>({id:x.id,content:x.body.content}))}));
    return issues;
  }catch(error){console.error('observed',locale,issues,await page.locator('body').innerText().catch(()=>''));throw error;}
  finally{for(const phase of pending)phase.release.resolve(503);await page.close();}
}
export async function exerciseWelcomeSubmitOwnership(browser,{url}){
  const issues=[];for(const locale of ['en-US','zh-CN'])issues.push(...(await exercise(browser,{url,locale})).map(x=>locale+': '+x));
  assert.deepEqual(issues,[],'welcome submit ownership violations');
}
