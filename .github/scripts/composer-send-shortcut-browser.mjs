import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn = (scope,name) => scope.getByRole('button',{name,exact:true});
const paint = page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));

export async function exerciseComposerSendShortcut(browser,{url},{legacy=false}={}){
  for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
    const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},hasTouch:zh});
    const project={id:'qa-send-key-project',name:'Synthetic shortcut project',repoPath:'/synthetic',pinnedFiles:[],detectedDocs:[],
      createdAt:1,updatedAt:1,taskCount:1};
    const task={id:'qa-send-key-task',title:'Synthetic shortcut task',projectId:project.id,model:'fixture/bravo',status:'idle',archived:false,
      pinned:false,hasGraph:false,nodeCount:0,createdAt:1,updatedAt:1};
    const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never'},models:[
      {id:'bravo',displayName:'Bravo',picked:true,source:'manual'}]});
    const base=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},
      appearance:{startupBehavior:'new_task',reduceMotion:true}});
    let settings=base,holdMessage=null,providers=[provider];
    const posts=[],creates=[],unexpected=[],errors=[],uploads=[],uploadArrive=Promise.withResolvers(),uploadRelease=Promise.withResolvers();
    page.on('pageerror',error=>errors.push(error.message));
    await page.routeWebSocket('**/*',socket=>socket.onMessage(()=>{}));
    await page.route('**/api/**',async route=>{
      const req=route.request(),path=new URL(req.url()).pathname;
      if(req.method()==='POST'&&path==='/api/tasks/'+task.id+'/messages'){
        posts.push(req.postDataJSON());const hold=holdMessage;if(hold){hold.arrive.resolve();await hold.release.promise;}
        return route.fulfill({status:503,json:{error:'Synthetic rejection; no message or provider execution'}});
      }
      if(req.method()==='POST'&&path==='/api/tasks'){creates.push(req.postDataJSON());return route.fulfill({status:503,json:{error:'Synthetic; no task created'}});}
      if(req.method()==='POST'&&path==='/api/assets/'+task.id){
        const data=req.postDataJSON();uploads.push(data.fileName);uploadArrive.resolve();await uploadRelease.promise;
        return route.fulfill({json:{asset:{fileName:data.fileName,mimeType:'image/png',assetUrl:data.dataUrl}}});
      }
      if(req.method()==='POST'&&path==='/api/workspace/picker')return route.fulfill({json:{status:'selected',kind:'file',relativePath:'fixture.txt'}});
      if(req.method()!=='GET'){unexpected.push([req.method(),path]);return route.fulfill({status:409,json:{}});}
      const data=path==='/api/settings'?{settings}:path==='/api/projects'?{projects:[project]}:path==='/api/tasks'?{tasks:[task]}
        :path==='/api/providers'?{providers}:path==='/api/projects/'+project.id+'/files'?{files:['fixture.txt']}
        :path==='/api/projects/'+project.id?{project}:path==='/api/tasks/'+task.id?{task,project,graph:null,messages:[],runs:{},chatRevision:0}
        :path==='/api/tasks/'+task.id+'/messages'?{messages:[],revision:0}:{};
      return route.fulfill({json:data});
    });
    const editor=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
    const send=()=>btn(page,zh?'发送':'Send');
    const search=page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere',exact:true});
    const ready=async()=>{await editor().waitFor();await btn(page,'Bravo').waitFor();};
    const visit=async(waitModel=true)=>{
      const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title),expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
      if(await expand.isVisible())await expand.click();if(!await row.isVisible())await btn(sidebar,project.name).click();
      const opened=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/'+task.id&&r.request().method()==='GET');
      await row.click();assert((await opened).ok());if(waitModel)await ready();else await editor().waitFor();
    };
    const hasHint=async () => {
      await page.waitForFunction(el=>el.getAttribute('aria-keyshortcuts')==='Enter',await send().elementHandle());
      assert.match(await send().getAttribute('data-tooltip-content'),/\(Enter\)/);
    };
    const noHint=async()=>{await paint(page);assert.equal(await send().getAttribute('aria-keyshortcuts'),null);
      assert.doesNotMatch(await send().getAttribute('data-tooltip-content')??'',/Enter/);assert.equal(await send().locator('kbd').count(),0);};
    const postOnce=async key=>{
      const before=posts.length,response=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');
      await editor().press(key);assert.equal((await response).status(),503);
      await page.waitForFunction(el=>!el.disabled,await send().elementHandle());assert.equal(posts.length,before+1);
    };
    try{
      await page.goto(url);await ready();
      if(!legacy){
        await editor().fill('Unsaved welcome');
        assert(await send().isDisabled());await noHint();await editor().press('Enter');assert.equal(await editor().inputValue(),'Unsaved welcome');assert.deepEqual(creates,[]);
        const select=zh?'选择项目':'Select project';await btn(page,select).click();
        await page.getByRole('dialog',{name:select,exact:true}).getByRole('option',{name:project.name,exact:true}).click();
        await editor().focus();await hasHint();
        // A real Welcome submit uses exact plain Enter, but its attempted create is rejected in the mock.
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks'&&r.request().method()==='POST');
        await editor().press('Enter');assert.equal((await response).status(),503);assert.equal(creates.length,1);
        await page.waitForFunction(el=>!el.disabled,await send().elementHandle());assert.equal(await editor().inputValue(),'Unsaved welcome');
      }
      await visit();
      await editor().fill('Synthetic shortcut test');
      if(legacy){
        assert.equal(await send().getAttribute('aria-keyshortcuts'),null);
        for(const keys of ['Alt+Enter','Control+Enter','Enter']){
          await editor().fill('Synthetic '+keys); await postOnce(keys);
        }
        await editor().fill('Line one');await editor().press('End');await editor().press('Shift+Enter');
        assert.equal(await editor().inputValue(),'Line one\n');assert.equal(posts.length,3);
        console.log('RED',locale,width,'three real intercepted sends for Alt/Ctrl/Enter, tooltip absent');continue;
      }
      await editor().fill('');assert(await send().isDisabled());await noHint();
      await editor().fill('Synthetic shortcut test');await hasHint();
      await send().hover();
      await page.getByRole('tooltip',{includeHidden:true}).filter({hasText:/Enter/}).waitFor();
      // The button's tooltip stays truthful for exact active editor focus, not a global held modifier.
      await page.keyboard.down('Shift');await paint(page);assert.equal(await send().locator('kbd').count(),0);
      await page.keyboard.up('Shift');
      for(const keys of ['Alt+Enter','Control+Enter','Meta+Enter','Control+Alt+Enter','Control+Meta+Enter','Control+Shift+Enter']){
        await editor().fill('Synthetic '+keys);await editor().press(keys);await paint(page);assert.equal(posts.length,0,keys);
      }
      await editor().fill('Line one');await editor().press('End');await editor().press('Shift+Enter');assert.equal(await editor().inputValue(),'Line one\n');
      assert.equal(posts.length,0);
      // IME uses actual Chromium composition; AltGr, Dead, Process and legacy keyCode
      // protections additionally exercise the delivered DOM key shapes without typing secrets.
      await editor().fill('Synthetic IME ');await editor().press('End');
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition',{text:'候选',selectionStart:2,selectionEnd:2});
      await noHint();await editor().press('Enter');await paint(page);assert.equal(posts.length,0);
      await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});await cdp.detach();
      for(const payload of [{key:'Enter',altGraph:true},{key:'Dead'},{key:'Process'},{key:'Enter',keyCode:229},{key:'Enter',isComposing:true}]){
        await editor().evaluate((el,payload)=>{
          const ev=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...payload});
          if(payload.altGraph)Object.defineProperty(ev,'getModifierState',{value:k=>k==='AltGraph'});
          el.dispatchEvent(ev);
        },payload);
        await paint(page);assert.equal(posts.length,0);
      }
      // Slash selection and @ file selection own Enter instead of the send action.
      await editor().fill('/explore');await page.getByRole('listbox',{name:zh?'快捷指令':'Slash commands',exact:true}).waitFor();
      await noHint();await editor().press('Enter');assert.equal(posts.length,0);
      await editor().fill('Reference ');await editor().press('End');await editor().press('@');
      const fileList=page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true});
      await fileList.getByRole('option',{name:'fixture.txt',exact:true}).waitFor();await noHint();
      await fileList.getByRole('option',{name:'fixture.txt',exact:true}).click();
      await btn(page,zh?'移除附件：fixture.txt':'Remove attachment: fixture.txt').waitFor();assert.equal(posts.length,0);
      // A granted attachment reservation keeps Send unavailable during the held upload.
      await editor().evaluate(el=>{
        const data=new DataTransfer();const png=atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=');data.items.add(new File([Uint8Array.from(png,c=>c.charCodeAt(0))],'held.png',{type:'image/png'}));
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
      });
      await uploadArrive.promise;assert(await send().isDisabled());await noHint();
      const pendingDraft=await editor().inputValue();await editor().press('Enter');assert.equal(await editor().inputValue(),pendingDraft);assert.equal(posts.length,0);
      uploadRelease.resolve();await btn(page,zh?'移除附件：held.png':'Remove attachment: held.png').waitFor();
      await editor().fill('one deliberate send');await hasHint();
      holdMessage={arrive:Promise.withResolvers(),release:Promise.withResolvers()};
      const response=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');
      await page.keyboard.down('Enter');await holdMessage.arrive.promise;
      await page.keyboard.down('Enter');await paint(page);assert.equal(posts.length,1);
      assert.equal(posts[0].content,'one deliberate send');holdMessage.release.resolve();assert.equal((await response).status(),503);holdMessage=null;
      await page.waitForFunction(el=>!el.disabled,await send().elementHandle());
      await page.keyboard.down('Enter');await paint(page);assert.equal(posts.length,1,'held Enter repeated across the failed receipt');
      await page.keyboard.up('Enter');
      await editor().focus();await hasHint();
      await btn(page,'Bravo').focus();await noHint();
      await editor().evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})));
      await paint(page);assert.equal(posts.length,1,'background non-owning textarea submitted');
      await page.keyboard.press('Shift');await page.keyboard.press('Shift');await search.waitFor();
      await page.keyboard.press('Escape');await search.waitFor({state:'hidden'});
      assert.equal(posts.length,1);
      // Explicit non-editing Ctrl+Enter must still reach the registered command,
      // not dispatch a duplicate send. Reload exact user keymap and start a fresh view.
      settings={...base,keymap:{...base.keymap,user:[{op:'bind',binding:{id:'qa.ctrl-enter',commandId:'searchEverywhere',
        scope:'global',combo:'Ctrl+Enter',allowWhileTyping:true,priority:900}}]}};
      await page.reload();await ready();await visit();
      await editor().fill('Custom chord must not send');await hasHint();await editor().press('Control+Enter');await search.waitFor();
      assert.equal(posts.length,1);await page.keyboard.press('Escape');await search.waitFor({state:'hidden'});
      await editor().focus();await postOnce('Enter');assert.equal(posts.length,2);
      providers=[];settings=base;
      await page.reload();await editor().waitFor();await visit(false);
      await page.getByText(zh?'没有可用模型，暂不能发送':'No enabled model. Sending unavailable.',{exact:true}).waitFor();
      await editor().fill('No model cannot submit');assert(await send().isDisabled());await noHint();
      await editor().press('Enter');assert.equal(await editor().inputValue(),'No model cannot submit');assert.equal(posts.length,2);
      assert.equal(uploads.length,1);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('GREEN',locale,width,'exact plain send, blocked modifiers/IME/attachments, popup ownership and explicit command preserved');
    }finally{uploadRelease.resolve();holdMessage?.release.resolve();await page.close();}
  }
}
