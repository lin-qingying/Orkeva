import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope,name) => scope.getByRole('button',{name,exact:true});
const paint = page => page.evaluate(() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const defer = () => Promise.withResolvers();
const longContent = Array.from({length:100},(_,i)=>'Recovered synthetic README line '+i).join('\n');

export async function exerciseFilePreviewRetry(browser,{url,projectRoot='/tmp'},{legacy=false,output}={}){
 if(output)await mkdir(output,{recursive:true});
 for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:760},hasTouch:zh,reducedMotion:'reduce'});
  const {settings}=await(await page.request.get(url+'/api/settings')).json();
  const now=Date.now();
  const project=(id,name)=>({id,name,repoPath:projectRoot+'/'+id,description:'Confirmed description',instructions:'Confirmed instructions',defaultModel:'',pinnedFiles:[],detectedDocs:['README.md','empty.txt','malformed.md'],taskCount:0,createdAt:now,updatedAt:now});
  const a=project('preview-a','Synthetic Preview A'),b=project('preview-b','Synthetic Preview B');
  const reads=[],writes=[],errors=[],holds=[];
  page.on('pageerror',error=>errors.push(error.message));
  const reply=(status,json)=>({status,json});
  const ok=(path,content)=>reply(200,{path,content});
  const error=()=>reply(503,{error:'Synthetic file server unavailable'});
  function hold(expectedProject,expectedPath,response){
   const h={expectedProject,expectedPath,response,arrived:defer(),release:defer()};holds.push(h);return h;
  }
  const failAgain=hold(a.id,'README.md',error()),recover=hold(a.id,'README.md',ok('README.md',longContent));
  const reopenedOld=hold(a.id,'README.md',ok('README.md','STALE SAME PROJECT CONTENT'));
  const crossOld=hold(a.id,'README.md',error());
  const queues=new Map([
   [a.id+' README.md',[error(),failAgain,recover,reopenedOld,ok('README.md','CURRENT SAME PROJECT CONTENT'),error(),crossOld]],
   [a.id+' empty.txt',[ok('empty.txt','')]],
   [a.id+' malformed.md',[ok('other.md','WRONG PATH CONTENT'),ok('malformed.md','')]],
   [b.id+' README.md',[ok('README.md','CURRENT OTHER PROJECT CONTENT')]]
  ]);
  await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),target=new URL(req.url()),path=target.pathname;
   if(req.method()!=='GET'){writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Every mutation blocked in fixture'}});}
   if(path==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}});
   if(path==='/api/projects')return route.fulfill({json:{projects:[a,b]}});
   if(path==='/api/projects/'+a.id||path==='/api/projects/'+b.id)return route.fulfill({json:{project:path.endsWith(a.id)?a:b}});
   if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
   if(path==='/api/providers')return route.fulfill({json:{providers:[]}});
   if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
   const match=/^\/api\/projects\/([^/]+)\/file-content$/.exec(path);
   if(match){
    const key=match[1]+' '+target.searchParams.get('path');reads.push(key);
    let next=queues.get(key)?.shift();
    if(next?.arrived){
      assert.equal(next.expectedProject,match[1]);assert.equal(next.expectedPath,target.searchParams.get('path'));
      next.arrived.resolve();await next.release.promise;next=next.response;
    }
    return route.fulfill(next??reply(500,{error:'Unexpected fixture read'}));
   }
   return route.fulfill({status:404,json:{}});
  });
  const sidebar=page.locator('#workbench-sidebar'),settingsName=zh?'项目设置':'Project settings';
  const settingsDialog=page.getByRole('dialog',{name:settingsName,exact:true});
  const preview=name=>page.getByRole('dialog',{name,exact:true});
  const dialog=preview('README.md'),retryLabel=zh?'重试文件预览':'Retry file preview',closeLabel=zh?'关闭':'Close';
  const retry=button(dialog,retryLabel),close=button(dialog,closeLabel),openDoc=name=>button(settingsDialog,name);
  const draftName=settingsDialog.getByLabel(zh?'项目名称':'Display name',{exact:true});
  const draftInstructions=settingsDialog.getByLabel(zh?'项目指令':'Instructions',{exact:true});
  const draftText='Synthetic unsaved project instructions';
  const capture=async(name)=>{if(output)await page.screenshot({path:output+'/'+locale+'-'+name+'.png'});};
  const press=async(control)=>{
   await control.waitFor();await paint(page);
   const sample=await control.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,width:r.width,height:r.height,hit:el.contains(document.elementFromPoint(x,y)),onScreen:x>=0&&x<innerWidth&&y>=0&&y<innerHeight};});
   assert(sample.hit&&sample.onScreen,'Real pointer must reach control '+JSON.stringify(sample));
   if(zh)await page.touchscreen.tap(sample.x,sample.y);else await page.mouse.click(sample.x,sample.y);
   return sample;
  };
  const retryVisual=async(stage,expectKeyboardOutline=false)=>{
   const style=await retry.evaluate(el=>{
    const c=getComputedStyle(el),r=el.getBoundingClientRect();
    return {active:el===document.activeElement,focusVisible:el.matches(':focus-visible'),border:c.borderTopColor,
      borderWidth:c.borderTopWidth,borderStyle:c.borderTopStyle,background:c.backgroundColor,color:c.color,
      outline:c.outlineColor,outlineWidth:c.outlineWidth,outlineStyle:c.outlineStyle,opacity:c.opacity,
      width:r.width,height:r.height,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
   });
   assert(style.hit&&style.active&&style.borderStyle==='solid'&&parseFloat(style.borderWidth)>=1);
   assert.notEqual(style.border,style.background,'Retry button border is visually indistinguishable from its fill');
   if(expectKeyboardOutline)assert(style.focusVisible&&style.outlineStyle==='solid'&&parseFloat(style.outlineWidth)>=2);
   console.log(locale,width,'Retry visual',stage,JSON.stringify(style));
   return style;
  };
  const openSettings=async(project)=>{
   const row=button(sidebar,project.name);await row.waitFor();
   if(!zh)await row.hover();
   const actions=button(row.locator('xpath=ancestor::*[@data-context-actions][1]'),(zh?'项目操作：':'Project actions: ')+project.name);
   await press(actions);await press(page.getByRole('menuitem',{name:settingsName,exact:true}));await settingsDialog.waitFor();
  };
  const closePreview=async(name)=>{
   await page.keyboard.press('Escape');await preview(name).waitFor({state:'hidden'});await focused(page,openDoc(name));
  };
  const open=async name=>{await press(openDoc(name));await preview(name).waitFor();};
  const waitFailure=async d=>{await d.getByRole('alert').waitFor();assert.equal(await d.locator('pre').count(),0);};
  const awaitContent=async(d,content)=>{await d.locator('pre').waitFor();assert.equal(await d.locator('pre').textContent(),content);};
  const waitReceipt=()=>page.waitForResponse(res=>new URL(res.url()).pathname.includes('/file-content'));
  const release=async h=>{const receipt=waitReceipt();h.release.resolve();await receipt;await paint(page);};
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});
   await openSettings(a);await draftName.fill('Synthetic unsaved name');await draftInstructions.fill(draftText);
   await open('README.md');await waitFailure(dialog);await capture('initial-503');
   if(legacy){
    assert.equal(await retry.count(),0);assert.equal(await dialog.getByRole('button').count(),1);
    console.log(locale,width,'RED only Close, no retry after GET 503',await dialog.ariaSnapshot());continue;
   }
   assert.match(await dialog.getByRole('alert').textContent(),zh?/无法读取文件内容/:/Failed to load file content/);
   await focused(page,close);await page.keyboard.press('Tab');await focused(page,retry);
   await retryVisual('keyboard-focused',true);await capture('retry-focused');
   const original=await dialog.elementHandle();
   await page.keyboard.press('Enter');await failAgain.arrived.promise;
   await page.waitForFunction(el=>el.getAttribute('aria-disabled')==='true'&&el.getAttribute('aria-busy')==='true',await retry.elementHandle());
   assert(await retry.evaluate(el=>el===document.activeElement),'Retry lost keyboard focus during GET');
   await retryVisual('pending',true);await capture('retry-pending');
   await page.keyboard.down('Enter');await page.keyboard.down('Enter');await page.keyboard.up('Enter');
   await press(retry);await paint(page);assert.deepEqual(reads,[a.id+' README.md',a.id+' README.md']);
   assert(await dialog.evaluate((el,old)=>el===old,original),'Retry remounted the preview');
   await release(failAgain);await waitFailure(dialog);assert.equal(await retry.getAttribute('aria-disabled'),null);
   await focused(page,retry);await retryVisual('failed-after-pointer');await capture('retry-failed');
   await page.keyboard.press('Enter');await recover.arrived.promise;
   assert.equal(await reads.length,3);await release(recover);
   await awaitContent(dialog,longContent);
   assert.equal(await retry.count(),0);assert.equal(await dialog.getByRole('alert').count(),0);
   assert(await dialog.evaluate((el,old)=>el===old,original),'successful GET replaced the dialog');
   await focused(page,close);
   const reader=dialog.getByRole('region',{name:zh?'文件内容：README.md':'File content: README.md',exact:true});
   await page.keyboard.press('Tab');await focused(page,reader);await page.keyboard.press('PageDown');
   await page.waitForFunction(el=>el.scrollTop>0,await reader.elementHandle());await capture('recovered-scroll');
   await closePreview('README.md');
   assert.equal(await draftName.inputValue(),'Synthetic unsaved name');assert.equal(await draftInstructions.inputValue(),draftText);
   await open('empty.txt');const empty=preview('empty.txt');await awaitContent(empty,zh?'（空文件）':'(empty file)');
   assert.equal(await empty.getByRole('alert').count(),0);assert.equal(await button(empty,retryLabel).count(),0);await closePreview('empty.txt');
   await open('malformed.md');const malformed=preview('malformed.md');await waitFailure(malformed);
   await press(button(malformed,retryLabel));await awaitContent(malformed,zh?'（空文件）':'(empty file)');await closePreview('malformed.md');

   await open('README.md');await reopenedOld.arrived.promise;await closePreview('README.md');
   await open('README.md');await awaitContent(dialog,'CURRENT SAME PROJECT CONTENT');
   await release(reopenedOld);await awaitContent(dialog,'CURRENT SAME PROJECT CONTENT');await closePreview('README.md');

   // A failed retry from a closed project cannot publish to the identically
   // named document in the next project's settings preview.
   await open('README.md');await waitFailure(dialog);await press(retry);await crossOld.arrived.promise;
   await closePreview('README.md');assert.equal(await draftInstructions.inputValue(),draftText);
   await press(button(settingsDialog,closeLabel));await settingsDialog.waitFor({state:'hidden'});
   await openSettings(b);await open('README.md');await awaitContent(dialog,'CURRENT OTHER PROJECT CONTENT');
   await release(crossOld);await awaitContent(dialog,'CURRENT OTHER PROJECT CONTENT');
   assert.equal(await dialog.getByRole('alert').count(),0);assert.equal(await retry.count(),0);
   await capture('project-b');await closePreview('README.md');
   assert.deepEqual(reads,[a.id+' README.md',a.id+' README.md',a.id+' README.md',a.id+' empty.txt',
    a.id+' malformed.md',a.id+' malformed.md',a.id+' README.md',a.id+' README.md',a.id+' README.md',a.id+' README.md',b.id+' README.md']);
   assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   console.log(locale,width,'GREEN 503→single-flight retry→503→same modal success; real keyboard/coordinate input; true empty/malformed; same path and cross-project late receipts; exact draft/opener, zero writes',JSON.stringify(reads));
  }finally{for(const h of holds)h.release.resolve();await page.close();}
 }
}
