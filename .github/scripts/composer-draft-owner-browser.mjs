import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema, GraphSchema, NodeSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair, syntheticChatHistories } from './ordinary-send-fixture.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

async function exercise(browser,{url,locale,welcomeOnly=false}){
  const zh=locale==='zh-CN';
  // The canvas and dock need usable desktop widths in both languages.
  const page=await makeIsolatedPage(browser,url,{locale,viewport:welcomeOnly?{width:392,height:810}:{width:1370,height:900},...(welcomeOnly?{hasTouch:true,isMobile:true}:{})});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},
    appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const project={id:'composer-owner-proj',name:'Composer owner project',repoPath:'/synthetic/project',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:3};
  const otherProject={...project,id:'composer-owner-other',name:'Composer other project',repoPath:'/synthetic/other',taskCount:0};
  const canvasNode=NodeSchema.parse({id:'draft-owner-node',type:'goal',nodeKind:'process',title:'Draft owner Goal',prompt:'Fixture',userPositioned:true,position:{x:230,y:180}});
  const make=(id,title,graph=null)=>{
    const task={id,projectId:project.id,title,model:'fixture/bravo',status:'idle',archived:false,pinned:false,hasGraph:!!graph,
      nodeCount:graph?.nodes.length??0,createdAt:id==='a'?1:id==='b'?2:3,updatedAt:4};
    return {task,project,graph,runs:{},messages:[],chatRevision:0};
  };
  const a=make('a','Graphless draft A'),b=make('b','Graphless draft B'),c=make('c','Canvas draft C',GraphSchema.parse({
    id:'draft-owner-graph',taskId:'c',title:'Canvas draft C',repoPath:project.repoPath,rootGoal:'Fixture only',nodes:[canvasNode],edges:[],createdAt:3,updatedAt:4}));
  const welcomeCreated=make('welcome-created','Synthetic created draft task');
  const tasks=[a,b,c], writes=[],sends=[],created=[],pickerCalls=[];
  const histories=syntheticChatHistories();
  const retiredArrived=Promise.withResolvers(), retiredReceipt=Promise.withResolvers();
  const replacementArrived=Promise.withResolvers(), replacementReceipt=Promise.withResolvers();
  let holdReplacement=false;
  const sockets=new Set();
  const uploadArrived=Promise.withResolvers(), releaseUpload=Promise.withResolvers();
  const publishTask=async d=>{
    assert(sockets.size>0,'synthetic WebSocket not opened');
    for(const socket of sockets)socket.send(JSON.stringify({type:'task.updated',timestamp:Date.now(),task:d.task}));
    await paint(page);
  };
  const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/unused'},models:[
    {id:'bravo',displayName:'Bravo',source:'manual',picked:true,capabilities:{reasoning:true},reasoningConfig:{supportedEfforts:['low','medium','high'],defaultEffort:'medium'}},
    {id:'delta',displayName:'Delta',source:'manual',picked:true,capabilities:{reasoning:true},reasoningConfig:{supportedEfforts:['low','medium','high'],defaultEffort:'medium'}}]});
  await page.routeWebSocket('**/*',socket=>{sockets.add(socket);socket.onClose(()=>sockets.delete(socket));});
  await page.addInitScript(()=>{
    window.qaRetiredReceipt=false;
    const actualRead=FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL=function(file){
      if(file.name==='retired-delayed.png'){
        window.qaReleaseRetiredImage=()=>{
          this.addEventListener('loadend',()=>{window.qaRetiredImageDone=true;},{once:true});
          actualRead.call(this,file);
        };
        return;
      }
      actualRead.call(this,file);
    };
    const nativeJson=Response.prototype.json;
    Response.prototype.json=function(...args){
      const result=nativeJson.apply(this,args);
      if(this.headers.get('X-QA-Retired'))void result.then(()=>setTimeout(()=>{window.qaRetiredReceipt=true;},0));
      return result;
    };
  });
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==='POST'&&path==='/api/tasks'){
      const input=req.postDataJSON();created.push(input);
      if(input.projectId===otherProject.id){welcomeCreated.task={...welcomeCreated.task,projectId:otherProject.id};welcomeCreated.project=otherProject;}
      return route.fulfill({json:{task:welcomeCreated.task}});
    }
    if(req.method()==='POST'&&path==='/api/workspace/picker'){
      pickerCalls.push(req.postDataJSON());return route.fulfill({json:{status:'selected',kind:'file',relativePath:'old-relative.txt'}});
    }
    if(req.method()==='POST'&&path==='/api/assets/c'){
      const {fileName,dataUrl}=req.postDataJSON();uploadArrived.resolve(fileName);await releaseUpload.promise;
      return route.fulfill({json:{asset:{fileName,mimeType:'image/png',assetUrl:dataUrl}}});
    }
    if(req.method()==='POST'&&/^\/api\/tasks\/(?:[abc]|welcome-created)\/messages$/.test(path)){
      const data=req.postDataJSON();sends.push({path,data});
      const detail=[...tasks,welcomeCreated].find(d=>path==='/api/tasks/'+d.task.id+'/messages');
      const owner={...detail.task};
      const retired=data.content==='Retired in-flight send';
      const pair=syntheticOrdinaryPair(owner.id,data,sends.length,retired?'Retired instance acknowledgement':'Synthetic acknowledgement');
      histories.append(owner,[pair.userMessage]);
      // Never contact the provider; held old-instance reply commits only to its original synthetic history.
      if(retired){retiredArrived.resolve(data);await retiredReceipt.promise;}
      const history=histories.append(owner,[pair.assistantMessage]);
      return route.fulfill({headers:retired?{'X-QA-Retired':'1'}:{},json:{...pair,chatRevision:history.revision}});
    }
    if(req.method()!=='GET'){writes.push(req.method()+' '+path);return route.fulfill({status:409,json:{error:'Synthetic test blocks real task writes'}});}
    switch(path){
      case '/api/settings':return route.fulfill({json:{settings}});
      case '/api/projects':return route.fulfill({json:{projects:[project,otherProject]}});
      case '/api/projects/'+project.id+'/files':return route.fulfill({json:{files:['old-relative.txt']}});
      case '/api/tasks':return route.fulfill({json:{tasks:tasks.map(d=>d.task)}});
      case '/api/providers':return route.fulfill({json:{providers:[provider]}});
      case '/api/providers/presets':return route.fulfill({json:{presets:[]}});
      case '/api/catalog/status':return route.fulfill({json:{status:null}});
      default:{const entry=[...tasks,welcomeCreated].find(d=>path==='/api/tasks/'+d.task.id);
        if(entry){
          if(entry===a && holdReplacement){
            const expected=entry.task.createdAt;
            holdReplacement=false;replacementArrived.resolve(expected);
            await replacementReceipt.promise;
          }
          const history=histories.read(entry.task);
          return route.fulfill({json:{...entry,messages:history.messages,chatRevision:history.revision}});
        }
        const historyOwner=[...tasks,welcomeCreated].find(d=>path==='/api/tasks/'+d.task.id+'/messages');
        if(historyOwner)return route.fulfill({json:histories.read(historyOwner.task)});
        return route.fulfill({status:404,json:{}});
      }
    }
  });
  const issues=[];
  const draft=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const send=()=>btn(page,zh?'发送':'Send');
  const visit=async d=>{
    const side=page.locator('#workbench-sidebar'),row=btn(side,d.task.title);
    if(!await row.isVisible())await btn(side,project.name).click();
    const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+d.task.id);
    await row.click();assert((await response).ok());
    if(!d.graph){await draft().waitFor();await btn(page,'Bravo').waitFor();}
    else await page.getByTestId('rf__node-'+canvasNode.id).getByText(canvasNode.prompt,{exact:true}).waitFor();
    await paint(page);
  };
  try{
    await page.goto(url);
    await btn(page,'Bravo').waitFor();
    const starter=btn(page,zh?'梳理项目架构':'Explore codebase');
    await starter[welcomeOnly?'tap':'click']();
    await page.waitForFunction(el=>!!el.value&&document.activeElement===el,await draft().elementHandle());
    const starterText=await draft().inputValue();
    assert(starterText.length>10, 'blank draft starter did not fill');
    await page.waitForFunction(el=>document.activeElement===el,await draft().elementHandle());
    await draft().fill('Unsubmitted welcome text');
    // Deliberate file grant and precise caret must survive default cancel.
    await btn(page,zh?'添加素材或工具':'Add items').click();
    const welcomeChoose=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
    await (await welcomeChoose).setFiles({name:'welcome-owned.txt',mimeType:'text/plain',buffer:Buffer.from('welcome bytes')});
    const welcomeFile=btn(page,zh?'移除附件：welcome-owned.txt':'Remove attachment: welcome-owned.txt');
    await welcomeFile.waitFor();
    await draft().focus();const originalElement=await draft().elementHandle();
    await originalElement.evaluate(el=>el.setSelectionRange(3,11,'backward'));
    await starter[welcomeOnly?'tap':'click']();
    const confirm=page.getByRole('dialog',{name:zh?'替换当前草稿？':'Replace current draft?',exact:true});
    if(!await confirm.waitFor({timeout:1500}).then(()=>true,()=>false))issues.push('starter silently overwrote nonempty text');
    else{
      const cancel=btn(confirm,zh?'取消':'Cancel');
      await cancel.waitFor();
      assert(await cancel.evaluate(el=>el===document.activeElement));
      await cancel.press('Enter');await confirm.waitFor({state:'hidden'});
      await page.waitForFunction(el=>document.activeElement===el,originalElement);
      assert.deepEqual(await originalElement.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['Unsubmitted welcome text',3,11,'backward']);
      assert(await welcomeFile.isVisible());
      await starter[welcomeOnly?'tap':'click']();await confirm.waitFor();
      await btn(confirm,zh?'替换文本':'Replace text').click();await confirm.waitFor({state:'hidden'});
      await page.waitForFunction(el=>document.activeElement===el,originalElement);
      assert.equal(await originalElement.inputValue(),starterText);
      assert(await welcomeFile.isVisible());assert(await btn(page,'Bravo').isVisible());
      await draft().fill('Unsubmitted welcome text');
    }
    await draft().press('Enter');
    await paint(page);
    if(await draft().inputValue()!=='Unsubmitted welcome text')issues.push('missing project submission erased draft');
    else{
      const projectName=zh?'选择项目':'Select project';
      await btn(page,projectName).click();
      await page.getByRole('dialog',{name:projectName,exact:true}).getByRole('option',{name:project.name,exact:true}).click();
      assert.equal(await draft().inputValue(),'Unsubmitted welcome text');
      await draft().fill('Unsubmitted welcome text ');await draft().press('End');await draft().press('@');
      await page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true}).getByRole('option',{name:'old-relative.txt',exact:true}).click();
      const welcomeRelative=btn(page,zh?'移除附件：old-relative.txt':'Remove attachment: old-relative.txt');
      await welcomeRelative.waitFor();assert.equal(pickerCalls.at(-1).projectId,project.id);
      await btn(page,projectName).click();
      await page.getByRole('dialog',{name:projectName,exact:true}).getByRole('option',{name:otherProject.name,exact:true}).click();
      await welcomeRelative.waitFor({state:'hidden'});
      assert.equal((await draft().inputValue()).trim(),'Unsubmitted welcome text');
      assert(await welcomeFile.isVisible());
      await send().click();
      const request=await page.waitForFunction(()=>document.querySelector('textarea[placeholder*="Reply"]')||document.querySelector('textarea[placeholder*="继续对话"]'));
      await request.dispose();
      await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      await paint(page);
      assert.equal(created.length,1);assert.equal(created[0].projectId,otherProject.id);
      assert(sends.some(x=>x.path==='/api/tasks/welcome-created/messages'&&x.data.content==='Unsubmitted welcome text'&&x.data.expectedTaskCreatedAt===welcomeCreated.task.createdAt&&x.data.attachments.length===1&&x.data.attachments.some(att=>att.label==='welcome-owned.txt'&&att.content==='welcome bytes')));
    }
    assert.deepEqual(writes,[]);
    if(welcomeOnly){assert.deepEqual(errors,[]);console.log('Narrow welcome draft owner',locale,JSON.stringify({issues,created:created.length,sends:sends.length}));return issues;}
    await visit(a);
    // The new conversation cannot inherit welcome content.
    if(await draft().inputValue()!=='')issues.push('welcome draft leaked into task');
    await draft().fill('Only task A text');
    await visit(b);
    if(await draft().inputValue()!=='')issues.push('A text shown in graphless task B');
    if(await send().isEnabled()){
      const prior=sends.length;
      await send().click();
      await paint(page);
      if(sends.length>prior)issues.push('A text dispatched using B task identity');
    }
    await draft().fill('Only task B text');
    await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
    assert(sends.some(x=>x.path==='/api/tasks/b/messages'&&x.data.content==='Only task B text'&&x.data.expectedTaskCreatedAt===b.task.createdAt));
    await visit(a);
    if(await draft().inputValue()!=='Only task A text')issues.push('return A did not restore its independent draft');
    // A deliberate successful send may clear its own draft.
    if(await draft().inputValue()==='Only task A text'){
      await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      assert(sends.some(x=>x.path==='/api/tasks/a/messages'&&x.data.content==='Only task A text'&&x.data.expectedTaskCreatedAt===a.task.createdAt));
      // Retain text/model/effort and browser-granted bytes when the actual task update moves project.
      await btn(page,'Bravo').click();await page.getByRole('dialog',{name:zh?'选择模型':'Select model',exact:true}).getByRole('option',{name:'Delta',exact:true}).click();
      await btn(page,'Delta').waitFor();
      await btn(page,zh?'思考强度：中':'Reasoning effort: Med').click();
      await page.getByRole('slider',{name:zh?'思考强度':'Reasoning effort',exact:true}).press('End');
      await page.keyboard.press('Escape');
      await draft().fill('Keep moved task draft ');
      await draft().press('End');await draft().press('@');
      await page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true}).getByRole('option',{name:'old-relative.txt',exact:true}).click();
      const oldRelative=btn(page,zh?'移除附件：old-relative.txt':'Remove attachment: old-relative.txt');
      await oldRelative.waitFor();
      assert.equal(pickerCalls.at(-1).projectId,project.id);
      await btn(page,zh?'添加素材或工具':'Add items').click();
      const localChoose=page.waitForEvent('filechooser');
      await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
      await (await localChoose).setFiles({name:'local-moved.txt',mimeType:'text/plain',buffer:Buffer.from('local body')});
      const localAttachment=btn(page,zh?'移除附件：local-moved.txt':'Remove attachment: local-moved.txt');
      await localAttachment.waitFor();
      const ownerDraft=await draft().inputValue();
      a.task={...a.task,projectId:otherProject.id,updatedAt:10};a.project=otherProject;
      await publishTask(a);
      await oldRelative.waitFor({state:'hidden'});
      assert.equal(await draft().inputValue(),ownerDraft);
      assert(await btn(page,'Delta').isVisible());assert(await btn(page,zh?'思考强度：高':'Reasoning effort: High').isVisible());
      assert(await localAttachment.isVisible());
      await send().click();
      await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      assert(sends.some(x=>x.path==='/api/tasks/a/messages'&&x.data.content.trim()==='Keep moved task draft'&&x.data.expectedTaskCreatedAt===a.task.createdAt&&x.data.model==='fixture/delta'
        &&x.data.reasoningEffort==='high'&&x.data.attachments.length===1&&x.data.attachments[0].label==='local-moved.txt'));
      // Start a legitimate A receipt against its old incarnation, then type
      // newer, unsent A content. Neither may be adopted by the replacement A.
      await btn(page,zh?'添加素材或工具':'Add items').click();
      const retiredChoice=page.waitForEvent('filechooser');
      await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
      await (await retiredChoice).setFiles({name:'retired-owned.txt',mimeType:'text/plain',buffer:Buffer.from('old instance bytes')});
      const retiredAttachment=btn(page,zh?'移除附件：retired-owned.txt':'Remove attachment: retired-owned.txt');
      await retiredAttachment.waitFor();
      const oldTask={...a.task};
      await draft().fill('Retired in-flight send');
      const retiredRequest=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/tasks/a/messages'&&r.method()==='POST');
      await send().click();await retiredRequest;
      const submitted=await retiredArrived.promise;
      assert.equal(submitted.expectedTaskCreatedAt,oldTask.createdAt);
      assert.equal(submitted.model,'fixture/delta');assert.equal(submitted.reasoningEffort,'high');
      assert.deepEqual(submitted.attachments.map(item=>item.label),['retired-owned.txt']);
      await draft().fill('Retired task instance draft');
      await btn(page,zh?'添加素材或工具':'Add items').click();
      const retiredImageChoice=page.waitForEvent('filechooser');
      await page.getByText(zh?'添加图片':'Add image',{exact:true}).click();
      await (await retiredImageChoice).setFiles({name:'retired-delayed.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=','base64')});
      await page.waitForFunction(()=>typeof window.qaReleaseRetiredImage==='function');
      const retiredEditor=await draft().elementHandle();
      const stop=btn(page,zh?'停止生成':'Stop generating');
      const retiredStop=await stop.elementHandle();
      holdReplacement=true;
      a.task={...a.task,createdAt:99,updatedAt:100};
      const oldSends=sends.length;
      const replacementRequest=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/tasks/a'&&r.method()==='GET');
      await publishTask(a);await replacementRequest;
      assert.equal(await replacementArrived.promise,99,'new summary must fetch the exact task detail');
      // A cold read for a replacement incarnation deliberately does not mount
      // ConversationFeed. A disabled but mounted retired editor is NOT the contract.
      const main=page.locator('main');
      const loadingLabel=zh?'正在加载任务…':'Loading task…';
      const loading=main.getByRole('status').filter({hasText:loadingLabel});
      await loading.waitFor();await paint(page);
      assert.equal(await loading.count(),1);
      assert.equal(await loading.textContent(),loadingLabel);
      assert((await main.ariaSnapshot()).includes('status: '+loadingLabel),'loading must be exposed as the localized AX status');
      assert.equal(await main.locator('textarea,[contenteditable="true"]').count(),0);
      assert.equal(await draft().count(),0,'no composer may mount before authoritative detail hydration');
      assert.equal(await send().count(),0,'no Send control may mount before authoritative detail hydration');
      assert.equal(await retiredEditor.evaluate(el=>el.isConnected),false,'retired composer must actually unmount');
      assert.equal(await retiredStop.evaluate(el=>el.isConnected),false,'retired in-flight Stop must actually unmount');
      assert.equal(await stop.count(),0,'the retired request cannot retain an abort control in replacement hydration');
      // Do not manufacture focus in a nonexistent editor or arbitrary control.
      // Exercise Enter from the genuine current loading focus and then use a
      // real Tab to reach a persistent, visible shell control.
      const initialFocus=await page.evaluate(()=>({
        surface:document.activeElement===document.body?'body':document.activeElement?.tagName,
        safe:document.activeElement===document.body||document.activeElement===document.querySelector('main')||
          !!document.activeElement?.closest('main [role=status]'),
      }));
      assert(initialFocus.safe,'replacement hydration moved focus to an unrelated editor or action');
      const beforeLoading={sends:sends.length,created:created.length,pickers:pickerCalls.length,writes:writes.length};
      await page.keyboard.press('Enter');await paint(page);
      assert.deepEqual({sends:sends.length,created:created.length,pickers:pickerCalls.length,writes:writes.length},beforeLoading,
        'Enter at the actual loading focus must not submit, create, pick files or mutate');
      assert.equal(sends.length,oldSends);
      assert(await loading.isVisible(),'Enter must not leave the exact pending task');
      assert.equal(await draft().count(),0);assert.equal(await send().count(),0);
      // The first native Tab can reach a transient notification's Close button.
      // Continue the actual keyboard traversal until a persistent sidebar or
      // titlebar control owns focus; do not depend on the toast lifetime.
      let focusTarget=null;
      for(let step=0;step<30;step++){
        await page.keyboard.press('Tab');
        focusTarget=await page.evaluate(()=>{
          const el=document.activeElement;
          return {
            label:el?.getAttribute('aria-label')||el?.textContent?.trim()||el?.tagName,
            valid:el instanceof HTMLElement&&el!==document.body&&el.isConnected&&el.tabIndex>=0&&
              !!el.closest('#workbench-sidebar,header.orkeva-titlebar')&&el.getClientRects().length>0&&
              !el.closest('[hidden],[inert]')&&
              !el.matches('textarea,input,[contenteditable="true"],[role=textbox],:disabled,[aria-disabled=true]'),
          };
        });
        if(focusTarget.valid)break;
      }
      assert(focusTarget?.valid,'Tab from loading must reach a persistent visible shell control, never an unavailable editor');
      const loadingFocus=await page.evaluateHandle(()=>document.activeElement);
      assert.deepEqual({sends:sends.length,created:created.length,pickers:pickerCalls.length,writes:writes.length},beforeLoading);
      assert(await loading.isVisible());
      const replacementDetail=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/a'&&r.request().method()==='GET');
      replacementReceipt.resolve();assert((await replacementDetail).ok());
      await btn(page,'Bravo').waitFor();await draft().waitFor();
      await loading.waitFor({state:'hidden'});
      assert(await loadingFocus.evaluate(el=>el.isConnected&&document.activeElement===el),
        'authoritative hydration must not steal focus from a persistent shell control');
      await loadingFocus.dispose();
      console.log('Cold replacement hydration',locale,{initialFocus:initialFocus.surface,tabFocus:focusTarget.label,retained:true,status:loadingLabel});
      assert.equal(await draft().inputValue(),'');assert(await send().isDisabled());
      assert.equal(await retiredAttachment.count(),0);
      await draft().fill('New instance independent draft');
      // Complete the actual browser-granted old image read after the new
      // incarnation is active. It must not upload bytes to the reused ID.
      await page.evaluate(()=>window.qaReleaseRetiredImage());
      await page.waitForFunction(()=>window.qaRetiredImageDone===true);
      await paint(page);
      assert.equal(await page.getByAltText('retired-delayed.png',{exact:true}).count(),0);
      assert.deepEqual(writes,[],'retired attachment must not upload into the replacement task');
      // An old summary and old-socket message cannot resurrect the replaced
      // record or invalidate the new draft/model/visit.
      for(const socket of sockets){
        socket.send(JSON.stringify({type:'task.updated',timestamp:Date.now(),task:oldTask}));
        socket.send(JSON.stringify({type:'chat.delta',taskId:'a',messageId:'old-delta',delta:'Retired socket draft',timestamp:oldTask.createdAt}));
      }
      const oldResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/a/messages'&&r.request().method()==='POST'&&r.request().postDataJSON().content==='Retired in-flight send');
      retiredReceipt.resolve();await oldResponse;await page.waitForFunction(()=>window.qaRetiredReceipt===true);await paint(page);
      assert.equal(await draft().inputValue(),'New instance independent draft');
      assert(await btn(page,'Bravo').isVisible());
      assert.equal(await retiredAttachment.count(),0);
      assert.equal(await page.getByText('Retired instance acknowledgement',{exact:true}).count(),0);
      assert.equal(await page.getByText('Retired socket draft',{exact:true}).count(),0);
      assert.equal(sends.length,oldSends,'late receipt or socket must not cause another send');
      await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      assert(sends.some(x=>x.path==='/api/tasks/a/messages'&&x.data.content==='New instance independent draft'
        &&x.data.expectedTaskCreatedAt===99&&x.data.model==='fixture/bravo'&&x.data.attachments.length===0));
    }
    await visit(c);
    const chat=btn(page,zh?'对话':'Chat'); if(await chat.getAttribute('aria-pressed')!=='true')await chat.click();
    await draft().waitFor();await btn(page,'Bravo').waitFor();
    // Bind actual node reference, choose independent model and effort, attach a browser-granted synthetic file.
    await page.getByTestId('rf__node-'+canvasNode.id).click();
    const offer=page.getByRole('button').filter({hasText:zh?'引用到本条消息：':'Reference in this message:'});
    await offer.click();
    const reference=btn(page,zh?'移除节点引用':'Remove node reference');
    await reference.waitFor();
    await btn(page,'Bravo').click();
    await page.getByRole('dialog',{name:zh?'选择模型':'Select model',exact:true}).getByRole('option',{name:'Delta',exact:true}).click();
    await btn(page,'Delta').waitFor();
    const effort=()=>btn(page,zh?'思考强度：高':'Reasoning effort: High');
    await btn(page,zh?'思考强度：中':'Reasoning effort: Med').click();
    await page.getByRole('slider',{name:zh?'思考强度':'Reasoning effort',exact:true}).press('End');
    await page.keyboard.press('Escape'); await effort().waitFor();
    await btn(page,zh?'添加素材或工具':'Add items').click();
    const choose=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
    const chooser=await choose;
    await chooser.setFiles({name:'synthetic-draft.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic file body')});
    const attachment=btn(page,zh?'移除附件：synthetic-draft.txt':'Remove attachment: synthetic-draft.txt');
    await attachment.waitFor();await draft().fill('Canvas draft must survive');
    await btn(page,zh?'添加素材或工具':'Add items').click();
    const imageChoose=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加图片':'Add image',{exact:true}).click();
    await (await imageChoose).setFiles({name:'pending-draft.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=','base64')});
    assert.equal(await uploadArrived.promise,'pending-draft.png');
    const pendingImage=page.getByAltText('pending-draft.png',{exact:true});
    // Scope only to editor state: dock/float/hide must not discard task draft.
    const isReady=async phase=>{
      const expected=await draft().inputValue()==='Canvas draft must survive'&&await btn(page,'Delta').count()===1
        &&await effort().count()===1&&await attachment.count()===1&&await reference.count()===1;
      if(!expected)issues.push(phase+' lost text/model/effort/file/node draft');
      return expected;
    };
    await btn(page,zh?'固定停靠在右侧':'Dock on right').click();await draft().waitFor();await paint(page);
    const dockReady=await isReady('Dock');
    releaseUpload.resolve();
    if(dockReady)await pendingImage.waitFor();
    else await paint(page);
    await btn(page,zh?'切换为浮层抽屉':'Switch to floating drawer').click();await draft().waitFor();await paint(page);
    await isReady('Float');
    await chat.click();await draft().waitFor({state:'hidden'});
    await chat.click();await draft().waitFor();await paint(page);
    if(await isReady('Hide/reopen')){
      await pendingImage.waitFor();
      await send().click();await page.waitForFunction(()=>!document.querySelector('textarea[placeholder]')?.value);
      assert(sends.some(x=>x.path==='/api/tasks/c/messages'&&x.data.content==='Canvas draft must survive'
        &&x.data.expectedTaskCreatedAt===c.task.createdAt&&x.data.model==='fixture/delta'&&x.data.reasoningEffort==='high'&&x.data.selectedNodeId===canvasNode.id
        &&x.data.attachments.some(att=>att.label==='synthetic-draft.txt'&&att.content==='synthetic file body')
        &&x.data.attachments.some(att=>att.label==='pending-draft.png')));
      assert.equal(await attachment.count(),0);assert.equal(await reference.count(),0);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log('Composer draft owner',locale,JSON.stringify({issues,sends:sends.map(x=>({path:x.path,content:x.data.content}))}));
    return issues;
  }catch(error){console.error('observed',locale,issues,await page.locator('body').innerText().catch(()=>''));throw error;}finally{releaseUpload.resolve();retiredReceipt.resolve();replacementReceipt.resolve();await page.close();}
}
export async function exerciseComposerDraftOwner(browser,{url}){
  const issues=[];
  for(const locale of ['en-US','zh-CN'])issues.push(...(await exercise(browser,{url,locale})).map(x=>locale+': '+x));
  issues.push(...(await exercise(browser,{url,locale:'zh-CN',welcomeOnly:true})).map(x=>'zh-CN narrow: '+x));
  assert.deepEqual(issues,[],'composer ownership violations');
}
