import assert from 'node:assert/strict';
import { KeymapSettingsSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const longContent=Array.from({length:250},(_,i)=>'Synthetic README line '+String(i+1).padStart(3,'0')+': keyboard reading fixture').join('\n');
const shortContent='Short synthetic document.\nNo overflow.';
const adaptiveContent=Array.from({length:260},()=> 'preview').join(' ');
const wideContent='W'.repeat(440);
const inlineContent=longContent.replaceAll('README','message attachment');
const files={'README.md':longContent,'short.txt':shortContent,'adaptive.md':adaptiveContent,'wide.txt':wideContent};
const deferred=()=>Promise.withResolvers();
const metrics=region=>region.evaluate(el=>({clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,clientWidth:el.clientWidth,
  scrollWidth:el.scrollWidth,scrollTop:el.scrollTop,scrollLeft:el.scrollLeft,tabIndex:el.tabIndex,role:el.getAttribute('role'),
  focused:el.ownerDocument.activeElement===el}));

export async function exerciseFilePreviewReading(browser,{url,projectRoot},locale='en-US'){
  const zh=locale==='zh-CN';
  const page=await makeIsolatedPage(browser,url,{locale, viewport:zh?{width:392,height:760}:{width:1180,height:780},
    hasTouch:zh,isMobile:zh,deviceScaleFactor:1});
  const click=target=>zh?target.tap():target.click();
  const {settings}=await (await page.request.get(url+'/api/settings')).json();
  const readingKeymap=KeymapSettingsSchema.parse({version:1,user:['PageDown','End','ArrowDown'].map((combo,index)=>({op:'bind',
    binding:{id:'qa.reader.native.'+index,commandId:'openSettings',scope:'global',combo,allowWithModal:true,priority:100}}))});
  const now=Date.now();
  const project={id:'qa-preview-project',name:'Synthetic preview project',repoPath:projectRoot,description:'',instructions:'',
    defaultModel:'',pinnedFiles:[],detectedDocs:Object.keys(files),taskCount:1,createdAt:now,updatedAt:now};
  const task={id:'qa-preview-task',projectId:project.id,title:'Synthetic preview chat',status:'idle',archived:false,pinned:false,
    model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now};
  const messages=[{id:'qa-msg',taskId:task.id,role:'user',content:'Synthetic inline file',eventKind:'message',toolSteps:[],actionCards:[],
    attachments:[{kind:'file',label:'inline.txt',value:'inline.txt',content:inlineContent}],createdAt:now}];
  const reads=[],writes=[],errors=[];
  let held;
  const waits=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  await page.route(candidate=>new URL(candidate).origin===url && new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(),target=new URL(req.url()),path=target.pathname;
    if(req.method()!=='GET'){
      writes.push([req.method(),path]);
      return route.fulfill({status:409,json:{error:'Synthetic preview blocks every mutation'}});
    }
    if(path==='/api/settings') return route.fulfill({json:{settings:{...settings,locale,keybindings:{},keymap:readingKeymap,
      appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
    if(path==='/api/projects') return route.fulfill({json:{projects:[project]}});
    if(path==='/api/projects/'+project.id) return route.fulfill({json:{project}});
    if(path==='/api/tasks') return route.fulfill({json:{tasks:[task]}});
    if(path==='/api/tasks/'+task.id) return route.fulfill({json:{task,project,graph:null,messages,runs:{},chatRevision:1}});
    if(path==='/api/projects/'+project.id+'/file-content'){
      const file=target.searchParams.get('path');
      reads.push(file);
      if(!Object.hasOwn(files,file)) return route.fulfill({status:404,json:{error:'Unknown synthetic fixture'}});
      if(held?.file===file){const opening=held;held=undefined;opening.arrived.resolve();await opening.release.promise;}
      return route.fulfill({json:{path:file,content:files[file]}});
    }
    return route.continue();
  });
  const sidebar=page.locator('#workbench-sidebar');
  const settingsName=zh?'项目设置':'Project settings';
  const settingsDialog=page.getByRole('dialog',{name:settingsName,exact:true});
  const closeLabel=zh?'关闭':'Close';
  const preview=name=>page.getByRole('dialog',{name,exact:true});
  const regionLabel=name=>zh?'文件内容：'+name:'File content: '+name;
  const reader=name=>preview(name).getByRole('region',{name:regionLabel(name),exact:true});
  const opener=name=>button(settingsDialog,name);
  const openDoc=async name=>{
    await click(opener(name));
    await preview(name).waitFor();
    await preview(name).locator('pre').waitFor();
    assert.equal(await preview(name).locator('pre').textContent(),files[name]);
    await focused(page,button(preview(name),closeLabel));
  };
  const closeDoc=async(name,viaKeyboard=true,parent=opener(name))=>{
    if(viaKeyboard) await page.keyboard.press('Escape');
    else await click(button(preview(name),closeLabel));
    await preview(name).waitFor({state:'hidden'});
    await focused(page,parent);
  };
  let scrollNumber=0;
  const scroll=async(region,key,predicate)=>{
    // Native keyboard scrolling may animate even with reduced application
    // motion. Wait for its actual scrollend before sending the next key,
    // especially when reversing direction. Do not replay a failed key.
    const ticket=++scrollNumber;
    await region.evaluate((el,ticket)=>{
      el.addEventListener('scrollend',()=>{el.dataset.qaScrollEnd=String(ticket);},{once:true});
    },ticket);
    await page.keyboard.press(key);
    await page.waitForFunction(({element,predicate,ticket})=>{
      if(document.activeElement!==element||element.dataset.qaScrollEnd!==String(ticket))return false;
      return predicate==='down'?element.scrollTop>0:
        predicate==='end'?element.scrollTop+element.clientHeight>=element.scrollHeight-2:
        predicate==='home'?element.scrollTop<=1:
        predicate==='right'?element.scrollLeft>0:element.scrollLeft<=1;
    },{element:await region.elementHandle(),predicate,ticket},{timeout:4000});
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const row=button(sidebar,project.name);
    await row.waitFor();
    if(!zh) await row.hover();
    const settingsOpener=button(row.locator('xpath=ancestor::*[@data-context-actions][1]'),(zh?'项目操作：':'Project actions: ')+project.name);
    await click(settingsOpener);
    await click(page.getByRole('menuitem',{name:settingsName,exact:true}));
    await settingsDialog.waitFor();
    await openDoc('README.md');
    const long=reader('README.md');
    await long.waitFor();
    assert((await metrics(long)).scrollHeight>(await metrics(long)).clientHeight*3);
    await page.keyboard.press('Tab');await focused(page,long);
    await scroll(long,'PageDown','down');
    await scroll(long,'End','end');
    await scroll(long,'Home','home');
    await scroll(long,'ArrowDown','down');
    assert.equal(await preview('README.md').locator('pre').textContent(),longContent);
    await page.keyboard.press('Tab');await focused(page,button(preview('README.md'),closeLabel));
    await page.keyboard.press('Shift+Tab');await focused(page,long);
    await closeDoc('README.md');
    assert(await settingsDialog.isVisible());
    await openDoc('short.txt');
    const short=reader('short.txt');
    assert.equal((await metrics(short)).tabIndex,-1);
    assert.equal((await metrics(short)).scrollTop,0);
    await page.keyboard.press('Tab');await focused(page,button(preview('short.txt'),closeLabel));
    await page.keyboard.press('Shift+Tab');await focused(page,button(preview('short.txt'),closeLabel));
    await closeDoc('short.txt',false);

    await openDoc('wide.txt');
    const wide=reader('wide.txt');
    const wideM=await metrics(wide);
    assert(wideM.scrollWidth>wideM.clientWidth);
    await page.keyboard.press('Tab');await focused(page,wide);
    await scroll(wide,'ArrowRight','right');
    await scroll(wide,'ArrowLeft','left');
    await closeDoc('wide.txt');

    // The same, unchanged content is not a tab stop on a wide window but
    // becomes an actual scroll surface on a narrow one, then returns.
    await page.setViewportSize({width:1180,height:780});
    await openDoc('adaptive.md');
    const adaptive=reader('adaptive.md');
    await page.waitForFunction(el=>el.scrollHeight<=el.clientHeight&&el.tabIndex<0,await adaptive.elementHandle());
    await page.keyboard.press('Tab');await focused(page,button(preview('adaptive.md'),closeLabel));
    await page.setViewportSize({width:392,height:760});
    await page.waitForFunction(el=>el.scrollHeight>el.clientHeight&&el.tabIndex===0,await adaptive.elementHandle());
    await page.keyboard.press('Tab');await focused(page,adaptive);
    await scroll(adaptive,'PageDown','down');
    await page.setViewportSize({width:1180,height:780});
    await page.waitForFunction(el=>el.scrollHeight<=el.clientHeight&&el.tabIndex<0,await adaptive.elementHandle());
    await page.keyboard.press('Tab');await focused(page,button(preview('adaptive.md'),closeLabel));
    await closeDoc('adaptive.md');

    // A held old file reply cannot replace a new opening's short content.
    const delayed={file:'README.md',arrived:deferred(),release:deferred()};
    held=delayed;waits.push(delayed);
    await click(opener('README.md'));await delayed.arrived.promise;
    await preview('README.md').waitFor();
    await closeDoc('README.md');
    await openDoc('short.txt');
    const oldResponse=page.waitForResponse(res=>new URL(res.url()).searchParams.get('path')==='README.md');
    delayed.release.resolve();await oldResponse;await paint(page);
    assert.equal(await preview('short.txt').locator('pre').textContent(),shortContent);
    assert.equal((await metrics(reader('short.txt'))).tabIndex,-1);
    await closeDoc('short.txt');
    await click(button(settingsDialog,closeLabel));await settingsDialog.waitFor({state:'hidden'});
    await focused(page,settingsOpener);

    // A separate real inline-attachment caller uses the very same region.
    const taskRow=button(sidebar,task.title);
    if(!await taskRow.isVisible())await click(row);
    await click(taskRow);
    const attachment=button(page,'inline.txt');
    await attachment.waitFor();
    await click(attachment);
    const inline=reader('inline.txt');
    await inline.waitFor();
    assert.equal(await preview('inline.txt').locator('pre').textContent(),inlineContent);
    await page.keyboard.press('Tab');await focused(page,inline);
    await scroll(inline,'End','end');
    await closeDoc('inline.txt',true,attachment);
    assert.deepEqual(reads,['README.md','short.txt','wide.txt','adaptive.md','README.md','short.txt']);
    assert.deepEqual({writes,errors},{writes:[],errors:[]});
    console.log(locale+' file preview: long/short/horizontal and responsive actual Tab/PageDown/End/Arrow, stale file isolation, inline caller and exact opener focus; zero writes');
  }finally{
    for(const wait of waits)wait.release.resolve();
    await page.close();
  }
}
