import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const errorText='任务实例已变更，请重新打开任务后再重试。';

async function exercise(browser,{url,projectRoot,locale,action,legacy}){
 const zh=locale==='zh-CN';
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:840},...(zh?{hasTouch:true,isMobile:true}:{})});
 const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never'},models:[{id:'bravo',displayName:'Bravo',source:'manual',picked:true}]});
 const project={id:'conflict-project',name:'Synthetic conflict project',repoPath:projectRoot,pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:1};
 const old={id:'conflict-task',title:'Synthetic original task',projectId:project.id,model:'fixture/bravo',status:'idle',archived:false,pinned:false,nodeCount:0,hasGraph:false,createdAt:10,updatedAt:11};
 const replacement={...old,title:'Synthetic replacement task',createdAt:20,updatedAt:21};
 const msg=(id,role,content,createdAt)=>({id,taskId:old.id,role,content,eventKind:'message',toolSteps:[],attachments:[],actionCards:[],createdAt});
 const oldMessages=[msg('old-prompt','user','Original archived user message',12),msg('old-reply','assistant','Original archived assistant reply',13)];
 const newMessages=[msg('new-prompt','user','New record private synthetic text',22),msg('new-reply','assistant','New record synthetic reply',23)];
 const writes=[],errors=[],details=[],histories=[];
 let replaced=false;
 page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket('**/*',()=>{}); // Replacement deliberately sends no task.updated socket.
 await page.addInitScript(()=>{
   window.qaInstanceReceipts=[];
   const json=Response.prototype.json;
   Response.prototype.json=function(...args){
     const promise=json.apply(this,args),ticket=this.headers.get('X-QA-Instance');
     if(ticket)void promise.then(()=>setTimeout(()=>window.qaInstanceReceipts.push(ticket),0));
     return promise;
   };
 });
 const path='/api/tasks/'+old.id+'/messages';
 await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()!=='GET'){
     writes.push({path:p,method:req.method(),body:req.postDataJSON()});
     if(p===path || p===path+'/old-reply/regenerate'){
       replaced=true;
       return route.fulfill({status:409,headers:{'X-QA-Instance':String(writes.length)},json:{error:errorText,...(!legacy&&{code:'task_instance_changed'})}});
     }
     return route.fulfill({status:409,json:{error:'Synthetic fixture blocks all writes'}});
   }
   if(p==='/api/settings')return route.fulfill({json:{settings}});
   if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
   if(p==='/api/tasks')return route.fulfill({json:{tasks:[old]}}); // No fresh list observation yet.
   if(p==='/api/tasks/'+old.id){details.push(replaced?20:10);return route.fulfill({json:{task:replaced?replacement:old,project,graph:null,messages:replaced?newMessages:oldMessages,chatRevision:replaced?8:3,runs:{}}});}
   if(p===path){histories.push(replaced?20:10);return route.fulfill({json:{messages:replaced?newMessages:oldMessages,revision:replaced?8:3}});}
   if(p==='/api/providers')return route.fulfill({json:{providers:[provider]}});
   if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
   if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
   return route.fulfill({status:404,json:{}});
 });
 const draft=()=>page.getByPlaceholder(zh?/继续对话/:/Reply,/);
 const editor=()=>page.getByRole('textbox',{name:zh?'编辑草稿':'Edit draft',exact:true});
 const send=()=>btn(page,zh?'发送':'Send');
 const regen=()=>btn(page,zh?'重新生成第 1 条回复':'Regenerate reply 1');
 const edit=()=>btn(page,zh?'编辑并重发第 1 条消息':'Edit & resend message 1');
 const save=()=>btn(page,zh?'保存并重发':'Save & resend');
 const notice=page.getByRole('alert').filter({hasText:zh?'任务实例已变更':'This task was replaced'});
 const settle=async n=>{await page.waitForFunction(ticket=>window.qaInstanceReceipts.includes(ticket),String(n));await paint(page);};
 try{
   await page.goto(url);
   const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,old.title);
   if(!await row.isVisible())await btn(sidebar,project.name).click();
   await row.click();await btn(page,'Bravo').waitFor();
   await page.getByText(oldMessages[0].content,{exact:true}).waitFor();
   await draft().fill('Retain the previous task composer draft');
   if(action==='send')await send().click();
   if(action==='edit'){await edit().focus();await page.keyboard.press('Enter');await editor().fill('Retain old historical edit draft');await save().click();}
   if(action==='regenerate')await regen().click();
   await settle(1);
   assert.equal(writes.length,1);assert.equal(writes[0].body.expectedTaskCreatedAt,10);
   assert.equal(await draft().inputValue(),'Retain the previous task composer draft');
   if(legacy){
     if(action==='send'){
       const raw=await page.getByText(errorText,{exact:true}).isVisible();
       const enabled=await send().isEnabled();
       if(enabled){await send().click();await settle(2);}
       console.log('LEGACY conflict',locale,action,JSON.stringify({raw,enabled,writes:writes.length,details,histories}));
     }else{
       await page.getByText(newMessages[0].content,{exact:true}).waitFor();
       console.log('LEGACY conflict',locale,action,JSON.stringify({mixedNewHistory:true,oldTitle:await page.getByText(old.title,{exact:true}).count(),writes:writes.length,details,histories}));
     }
     return;
   }
   await notice.waitFor();
   assert.equal(await page.getByText(errorText,{exact:true}).count(),0,'raw server message leaked');
   assert.equal(await page.getByText(newMessages[0].content,{exact:true}).count(),0,'replacement transcript adopted before reopening');
   assert.deepEqual(histories,[]);assert.deepEqual(details,[10]);
   assert(await send().isDisabled());assert(await regen().isDisabled());
   if(action==='edit'){assert.equal(await editor().inputValue(),'Retain old historical edit draft');assert(await save().isDisabled());}
   else assert(await edit().isDisabled());
   await draft().press('Enter');await paint(page);assert.equal(writes.length,1,'old text was silently retried');
   if(action==='send'){
     await btn(page,zh?'添加素材或工具':'Add items').click();
     const choose=page.waitForEvent('filechooser');
     await page.getByText(zh?'添加图片':'Add image',{exact:true}).click();
     await (await choose).setFiles({name:'blocked-local-image.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=','base64')});
     await page.getByAltText('blocked-local-image.png',{exact:true}).waitFor();
     assert.equal(writes.length,1,'old draft image uploaded to a replacement ID');
   }
   await btn(page,zh?'重新打开任务':'Reopen task').click();
   await page.getByText(newMessages[0].content,{exact:true}).waitFor();await btn(page,'Bravo').waitFor();
   assert.deepEqual(details,[10,20]);assert.equal(await draft().inputValue(),'');assert(await send().isDisabled());
   assert.equal(await editor().count(),0);assert.equal(await notice.count(),0);assert.equal(writes.length,1);
   assert.equal(await page.getByAltText('blocked-local-image.png',{exact:true}).count(),0);
   assert.deepEqual(errors,[]);
   console.log('Task instance conflict',locale,action,'localized persistent notice, previous draft held, no history read/retry, explicit authoritative reopen with separate blank draft');
 }catch(err){console.error(locale,action,await page.locator('body').innerText().catch(()=>''));throw err;}
 finally{await page.close();}
}
export async function exerciseChatInstanceConflict(browser,{url,projectRoot},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN'])for(const action of ['send','edit','regenerate'])await exercise(browser,{url,projectRoot,locale,action,legacy});
}
