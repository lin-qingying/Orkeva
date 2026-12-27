import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema, GraphSchema, NodeSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair, syntheticChatHistories } from './ordinary-send-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseOrdinarySendReceipt(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: 1280, height: 820 } });
  const project = { id: 'qa-send-project', name: 'Synthetic send project', repoPath: '/synthetic/send', description: '', instructions: '',
    pinnedFiles: [], detectedDocs: [], defaultModel: '', taskCount: 3, createdAt: 1, updatedAt: 1 };
  const task = (id, title, graph = false) => ({ id, title, projectId: project.id, model: 'fixture/bravo', status: 'idle',
    pinned: false, archived: false, nodeCount: graph ? 1 : 0, hasGraph: graph, createdAt: 3, updatedAt: 3 });
  const a=task('qa-send-a','Synthetic send A'), b=task('qa-send-b','Synthetic send B'), p=task('qa-send-plan','Synthetic planning',true);
  const welcome=task('qa-send-welcome','Synthetic Welcome send');
  const graph=GraphSchema.parse({id:'qa-send-plan-graph',taskId:p.id,title:p.title,repoPath:project.repoPath,rootGoal:'Synthetic planning goal',
    status:'idle',planningError:'Synthetic planning failure',createdAt:3,updatedAt:3,
    nodes:[NodeSchema.parse({id:'qa-send-plan-node',title:'Synthetic node',type:'code',nodeKind:'process',prompt:'Never dispatch',
      position:{x:220,y:110},userPositioned:true})],edges:[]});
  const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never-dispatch'},
    models:[{id:'bravo',displayName:'Bravo',source:'manual',picked:true}]});
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const records=[a,b,p], histories=syntheticChatHistories(), phases=[], writes=[], errors=[], reads=[], creates=[];
  const transportTurns=new Set();
  let detailFailure=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/*',socket=>socket.onMessage(()=>{})); // no chat events, deliberately
  await page.addInitScript(()=>{
    window.qaOrdinaryReceipts=[];
    const json=Response.prototype.json;
    Response.prototype.json=function(...args){
      const result=json.apply(this,args),ticket=this.headers.get('X-QA-Ordinary');
      if(ticket)void result.then(()=>setTimeout(()=>window.qaOrdinaryReceipts.push(ticket),0),()=>setTimeout(()=>window.qaOrdinaryReceipts.push(ticket),0));
      return result;
    };
  });
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
    if(method==='POST'&&path==='/api/tasks'){
      creates.push(req.postDataJSON());records.push(welcome);return route.fulfill({status:201,json:{task:welcome}});
    }
    const owner=records.find(t=>path==='/api/tasks/'+t.id+'/messages');
    if(owner&&method==='POST'){
      const body=req.postDataJSON(), phase=phases.find(x=>!x.used);
      if(!phase){writes.push(['unexpected send',path]);return route.fulfill({status:409,json:{}});}
      phase.used=true;phase.arrival.resolve({path,body});
      const mode=await phase.release.promise;
      const headers={'X-QA-Ordinary':phase.ticket};
      const pair=syntheticOrdinaryPair(owner.id,mode==='legacy'?{...body,submissionId:undefined}:body,phase.ordinal,phase.reply);
      if(mode==='weak')return route.fulfill({headers,json:{ok:true}});
      if(mode==='unreadable')return route.fulfill({headers,contentType:'text/html',body:'<html>synthetic unreadable body</html>'});
      if(mode==='wrong')return route.fulfill({headers,json:{...pair,userMessage:{...pair.userMessage,taskId:b.id}}});
      if(mode==='recorded'){
        histories.append(owner,[pair.userMessage]);return route.fulfill({headers,json:{ok:true}});
      }
      if(mode==='readback-lost'){
        histories.append(owner,[pair.userMessage]); detailFailure=true; return route.fulfill({headers,json:{ok:true}});
      }
      const existing=histories.read(owner).messages.find(m=>m.id===pair.userMessage.id);
      if(existing){writes.push(['duplicate POST after recorded',path]);return route.fulfill({status:409,headers,json:{error:'already recorded'}});}
      const history=histories.append(owner,[pair.userMessage,pair.assistantMessage]);
      return route.fulfill({headers,json:mode==='legacy'?pair:{...pair,chatRevision:history.revision}});
    }
    if(method!=='GET'){writes.push([method,path]);return route.fulfill({status:409,json:{error:'Unrelated writes prohibited'}});}
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:records}});
    if(path==='/api/providers')return route.fulfill({json:{providers:[provider]}});
    if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(path==='/api/catalog/status')return route.fulfill({json:{status:null}});
    const detail=records.find(t=>path==='/api/tasks/'+t.id);
    if(detail){
      reads.push(detail.id);
      if(detailFailure)return route.fulfill({status:503,json:{error:'Synthetic read unavailable'}});
      const history=histories.read(detail);
      return route.fulfill({json:{task:detail,project,graph:detail===p?graph:null,runs:{},messages:history.messages,chatRevision:history.revision}});
    }
    if(owner)return route.fulfill({json:histories.read(owner)});
    return route.fulfill({status:404,json:{}});
  });
  const draft=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const send=()=>button(page,zh?'发送':'Send');
  const visit=async target=>{
    const sidebar=page.locator('#workbench-sidebar'), row=button(sidebar,target.title), group=button(sidebar,project.name);
    if(await group.getAttribute('aria-expanded')==='false')await group.click();
    const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+target.id);
    void response.catch(()=>{});
    await row.click();assert((await response).ok());
    if(target!==p){await draft().waitFor();await button(page,'Bravo').waitFor();}
    else await page.getByTestId('rf__node-qa-send-plan-node').waitFor();
  };
  const phase=reply=>{
    const item={ordinal:phases.length+1,ticket:'ordinary-'+(phases.length+1),reply,arrival:Promise.withResolvers(),release:Promise.withResolvers(),used:false};
    phases.push(item);return item;
  };
  const start=async(item,text,action)=>{
    if(text!==undefined)await draft().fill(text);
    const arrival=page.waitForRequest(req=>req.method()==='POST'&&/\/api\/tasks\/[^/]+\/messages$/.test(new URL(req.url()).pathname));
    void arrival.catch(()=>{});
    await (action?action():send().click());await arrival;
    const actual=await item.arrival.promise;
    assert.match(actual.body.chatTurnId,/^[a-f0-9]{32}$/,'each actual POST needs a scoped transport turn');
    assert(!transportTurns.has(actual.body.chatTurnId),'a retry/repeated send must not reuse an old transport turn, even when submissionId is stable');
    transportTurns.add(actual.body.chatTurnId);
    return actual;
  };
  const settle=async(item,mode)=>{
    item.release.resolve(mode);
    await page.waitForFunction(ticket=>window.qaOrdinaryReceipts.includes(ticket),item.ticket);
    await paint(page);
  };
  const textGone=async()=>{await page.waitForFunction(()=>document.querySelector('textarea[placeholder]')?.value==='');};
  const transcript=value=>page.locator('[data-context-actions]').getByText(value,{exact:true});
  const sameId=(a,b)=>assert.equal(a.body.submissionId,b.body.submissionId,'explicit retry must use original submission ID');
  const differentId=(a,b)=>assert.notEqual(a.body.submissionId,b.body.submissionId,'new authoring intent needs a new submission ID');
  const attach=async name=>{
    await button(page,zh?'添加素材或工具':'Add items').click();
    const chooser=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
    await (await chooser).setFiles({name,mimeType:'text/plain',buffer:Buffer.from('synthetic bytes '+name)});
    await button(page,zh?'移除附件：'+name:'Remove attachment: '+name).waitFor();
  };
  const waitUnconfirmed=async()=>{
    await page.getByRole('status').filter({hasText:zh?'上次发送未获确认。':'Send unconfirmed.'}).waitFor();
    await send().waitFor();
  };
  try{
    await page.goto(url);await visit(a);
    const weak=phase('reply weak'), original=await start(weak,'Weak receipt draft');
    await settle(weak,'weak');
    await waitUnconfirmed();assert.equal(await draft().inputValue(),'Weak receipt draft');assert.equal(await transcript('Weak receipt draft').count(),0);
    assert.match(original.body.submissionId,/^[a-f0-9]{32}$/);
    const retry=phase('Confirmed retry reply'), same=await start(retry);
    sameId(original,same);await settle(retry,'valid');await textGone();
    await transcript('Weak receipt draft').waitFor();await transcript('Confirmed retry reply').waitFor();
    const repeated=phase('Intentional repeated reply'), independent=await start(repeated,'Weak receipt draft');
    differentId(same,independent);await settle(repeated,'valid');await textGone();
    assert.equal(await transcript('Weak receipt draft').count(),2);
    // Legitimate original-server HTTP pair, no WS, even its readback is unavailable.
    const legacy=phase('Legacy valid reply');detailFailure=true;
    const unavailable=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+a.id&&res.status()===503);
    void unavailable.catch(()=>{});
    await start(legacy,'Legacy valid pair');await settle(legacy,'legacy');
    await textGone();await transcript('Legacy valid pair').waitFor();await transcript('Legacy valid reply').waitFor();
    await unavailable;detailFailure=false;
    // Malformed read is ambiguous; keep submitted snapshot separately from newer text.
    await attach('original-unconfirmed.txt');
    const unreadable=phase('Unreadable response');const prior=await start(unreadable,'Original unresolved text');
    assert.deepEqual(prior.body.attachments.map(item=>item.label),['original-unconfirmed.txt']);
    await draft().fill('Newer independent text');await attach('newer-draft.txt');await settle(unreadable,'unreadable');
    const restore=button(page,zh?'恢复未确认草稿':'Restore unconfirmed draft');
    await restore.waitFor();assert.equal(await draft().inputValue(),'Newer independent text');
    await restore.click();const confirmation=page.getByRole('dialog',{name:zh?'切换到未确认草稿？':'Switch to unconfirmed draft?',exact:true});
    await button(confirmation,zh?'切换草稿':'Switch draft').click();await confirmation.waitFor({state:'hidden'});
    assert.equal(await draft().inputValue(),'Original unresolved text');
    const oldRetry=phase('Original retry reply'), oldBody=await start(oldRetry);sameId(prior,oldBody);
    assert.deepEqual(oldBody.body.attachments,prior.body.attachments);
    await settle(oldRetry,'valid');await textGone();
    await button(page,zh?'恢复保留草稿':'Restore retained draft').click();
    assert.equal(await draft().inputValue(),'Newer independent text');
    const newer=phase('Newer reply'), newerBody=await start(newer);differentId(oldBody,newerBody);
    assert.deepEqual(newerBody.body.attachments.map(item=>item.label),['newer-draft.txt']);
    await settle(newer,'valid');await textGone();
    // A lost receipt for an actually committed user is accepted only by its submission identity.
    const recorded=phase('Unconfirmed assistant');await start(recorded,'Recorded despite weak receipt');await settle(recorded,'recorded');
    await textGone();await transcript('Recorded despite weak receipt').waitFor();
    // If readback is unavailable, keep the draft; explicit retry checks history before sending.
    const lost=phase('Readback unavailable');await start(lost,'Already recorded but unreadable history');await settle(lost,'readback-lost');
    await waitUnconfirmed();assert.equal(await draft().inputValue(),'Already recorded but unreadable history');
    detailFailure=false;const count=phases.filter(item=>item.used).length;
    await send().click();await textGone();await transcript('Already recorded but unreadable history').waitFor();
    assert.equal(phases.filter(item=>item.used).length,count,'confirmed readback must not retry POST');
    // Same words after editing are a distinct explicit intent, not deduced from text.
    const wrong=phase('Wrong task response'), invalid=await start(wrong,'Equal spelling new intent');await settle(wrong,'wrong');await waitUnconfirmed();
    assert.equal(await draft().inputValue(),'Equal spelling new intent');
    await draft().fill('Changed');await draft().fill('Equal spelling new intent');
    const valid=phase('New intent confirmed'), distinct=await start(valid);differentId(invalid,distinct);
    await settle(valid,'valid');await textGone();await restore.waitFor();
    // A valid old task response must never redirect or touch a later draft.
    const late=phase('Late A reply');await start(late,'Late A message');await visit(b);await draft().fill('Keep draft B');
    const ownerB=await draft().elementHandle();
    await settle(late,'valid');assert(await ownerB.evaluate(el=>el.isConnected&&el.value==='Keep draft B'&&document.activeElement===el));
    assert.equal(await transcript('Late A reply').count(),0);
    await visit(a);await transcript('Late A reply').waitFor();
    // The no-draft planning retry shares the same ordinary send receipt logic.
    await visit(p);const retryPlanning=button(page,zh?'重试规划':'Retry planning');
    const plan=phase('Planning weak'), planBody=await start(plan,undefined,()=>retryPlanning.click());
    await settle(plan,'weak');await retryPlanning.waitFor();
    await page.waitForFunction(el=>!el.disabled,await retryPlanning.elementHandle());
    const planRetry=phase('Planning confirmed'), planAgain=await start(planRetry,undefined,()=>retryPlanning.click());
    sameId(planBody,planAgain);await settle(planRetry,'valid');
    // Welcome's deliberately created task also retains a weak ordinary receipt.
    await button(page,zh?'新建任务':'New task').click();await draft().waitFor();
    const selector=zh?'选择项目':'Select project';await button(page,selector).click();
    await page.getByRole('dialog',{name:selector,exact:true}).getByRole('option',{name:project.name,exact:true}).click();
    const welcomeWeak=phase('Welcome weak');
    const welcomeBody=await start(welcomeWeak,'Welcome retained draft');await settle(welcomeWeak,'weak');await waitUnconfirmed();
    assert.equal(await draft().inputValue(),'Welcome retained draft');
    const welcomeRetry=phase('Welcome confirmed'), welcomeAgain=await start(welcomeRetry);sameId(welcomeBody,welcomeAgain);
    await settle(welcomeRetry,'valid');await textGone();await transcript('Welcome confirmed').waitFor();
    assert.equal(creates.length,1);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
    assert.equal(transportTurns.size,phases.filter(item=>item.used).length);
    console.log('Ordinary chat receipts',locale,{posts:phases.filter(item=>item.used).length,reads:reads.length,created:creates.length});
  }finally{for(const item of phases)item.release.resolve('weak');await page.close();}
}
