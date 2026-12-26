import assert from 'node:assert/strict';
import { makeIsolatedPage, hitSamples, focused } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const multiline=Array.from({length:8},(_,i)=>'Synthetic draft line '+i).join('\n');
const textFiles=count=>Array.from({length:count},(_,i)=>({name:'synthetic-reference-'+i+'.txt',mimeType:'text/plain',buffer:Buffer.from('mock granted bytes '+i)}));

export async function exerciseConversationComposerFit(browser,{url,projectRoot},{legacy=false,output}={}){
 for(const [locale,width,height] of [['en-US',1280,850],['zh-CN',392,850],...(!legacy?[['zh-CN',392,560]]:[])]){
  const files=textFiles(height===560?6:2);
  const zh=locale==='zh-CN',touch=height===560,page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height},hasTouch:touch,deviceScaleFactor:1});
  const {settings}=await(await page.request.get(url+'/api/settings')).json();
  const now=Date.now(),project={id:'fit-chat-project',name:'Synthetic composer fit project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now},
   task={id:'fit-chat-task',title:'Synthetic composer fit chat',projectId:project.id,status:'idle',archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now};
  const messages=[Array.from({length:35},(_,i)=>'Synthetic reading paragraph '+(i+1)).join('\n\n'),'Final ordinary reply\n\n```txt\ntail line one\ntail line two\n```']
   .map((content,i)=>({id:'fit-chat-msg-'+i,taskId:task.id,role:'assistant',content,eventKind:'message',toolSteps:[],attachments:[],actionCards:[],createdAt:now+i}));
  const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.addInitScript(()=>{window.qaFitCopies=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(text){window.qaFitCopies.push(text);}}});});
   await page.routeWebSocket('**/ws',s=>s.onMessage(()=>{}));
   await page.route('**/api/**',route=>{const q=route.request(),p=new URL(q.url()).pathname;
    if(q.method()!=='GET'){writes.push([q.method(),p]);return route.fulfill({status:409,json:{error:'Synthetic; no mutations'}});}
    return route.fulfill({json:p==='/api/settings'?{settings:{...settings,locale,filePickerProvider:'system',appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}
      :p==='/api/projects'?{projects:[project]}:p==='/api/projects/'+project.id?{project}:p==='/api/tasks'?{tasks:[task]}
      :p==='/api/tasks/'+task.id?{task,project,graph:null,messages,runs:{},chatRevision:2}
      :p==='/api/tasks/'+task.id+'/messages'?{messages,revision:2}
      :p==='/api/providers'?{providers:[]}:p==='/api/providers/presets'?{presets:[]}:p==='/api/models'?{models:[]}:{}});
   });
   await page.goto(url,{waitUntil:'domcontentloaded'});const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title),expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
   if(await expand.isVisible())await expand.click();if(!await row.isVisible())await btn(sidebar,project.name).click();await row.click();
   const para=page.getByText('Final ordinary reply',{exact:true}),owner=para.locator('xpath=ancestor::*[@data-context-actions][1]'),
    history=owner.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]'),copy=btn(owner,zh?'复制第 2 条回复中的第 1 个代码块':'Copy code block 1 in reply 2'),code=owner.locator('pre > code'),
    editor=page.getByPlaceholder(zh?/^继续对话/:/^Reply,/),frame=editor.locator('xpath=ancestor::div[contains(@class,"rounded-[22px]")][1]'),
    jump=btn(page,zh?'回到底部':'Jump to bottom'),plus=btn(page,zh?'添加素材或工具':'Add items');
   await owner.waitFor();await editor.waitFor();assert.equal(await code.textContent(),'tail line one\ntail line two');
   const read=async()=>{
    const scroll=await history.evaluate(el=>{const r=el.getBoundingClientRect();const pts=[.035,.065,.15].flatMap(x=>[.22,.38,.5].map(y=>({x:r.left+r.width*x,y:r.top+r.height*y})));return{top:el.scrollTop,max:el.scrollHeight-el.clientHeight,rect:r.toJSON(),point:pts.find(p=>el.contains(document.elementFromPoint(p.x,p.y))&&!document.elementFromPoint(p.x,p.y)?.closest('[data-reading-scroll-region]'))};});
    return{...scroll,frame:await frame.boundingBox(),editor:await editor.boundingBox()};
   };
   const wheel=async amount=>{const before=await read();assert(before.point,'history has no exposed wheel surface');await page.mouse.move(before.point.x,before.point.y);await page.mouse.wheel(0,amount);await page.waitForTimeout(150);return read();};
   const bottom=async()=>{let state=await wheel(4000);for(let i=0;state.top<state.max-2&&i<5;i++)state=await wheel(4000);assert(state.top>=state.max-2,'wheel cannot reach natural bottom');return state;};
   const lastLine=()=>code.evaluate(el=>{
      const text=el.firstChild,raw=text.textContent,range=document.createRange();range.setStart(text,raw.lastIndexOf('\n')+1);range.setEnd(text,raw.length);
      const r=range.getBoundingClientRect(),hits=[.15,.5,.85].map(f=>{const x=r.left+f*r.width,y=(r.top+r.bottom)/2,node=document.elementFromPoint(x,y);return {x,y,hit:el.contains(node),target:node?.tagName};});
      return {rect:r.toJSON(),hits,visible:hits.every(h=>h.hit)};
   });
   const capture=async(label)=>{if(output)await page.screenshot({path:output+'/'+locale+'-'+width+'x'+height+'-'+label+'.png'});};
   const click=async control=>{const m=await hitSamples(control);assert(m.center,'control actually obscured '+JSON.stringify(m));const x=(m.rect.left+m.rect.right)/2,y=(m.rect.top+m.rect.bottom)/2;if(touch)await page.touchscreen.tap(x,y);else await page.mouse.click(x,y);};
   const inspectEnd=async(label,{pinned=true}={})=>{
    if(pinned)await page.waitForFunction(el=>Math.abs(el.scrollHeight-el.clientHeight-el.scrollTop)<=2,await history.elementHandle());
    await paint(page);const geometry=await read(),line=await lastLine(),copyHit=await hitSamples(copy),paragraph=await hitSamples(para);
    console.log('COMPOSER FIT',locale,width,height,label,JSON.stringify({geometry,line,copyHit,paragraph}));
    assert(line.visible,'last source line clipped by composer '+JSON.stringify({geometry,line}));
    assert(geometry.rect.bottom<=geometry.frame.y+1,'history viewport still overlaps composer');
    assert(geometry.frame.y-geometry.rect.bottom<=18,'unnecessary fixed space before composer');
    return{geometry,line,copyHit,paragraph};
   };
   const initial=await bottom(),extra=await wheel(600);assert.equal(extra.top,initial.top);
   if(legacy){const line=await lastLine();console.log('RED/CONTROL',locale,width,JSON.stringify({initial,extra,line}));assert.equal(line.visible,!zh);await capture('baseline');continue;}
   const first=await inspectEnd('initial');assert(first.copyHit.center&&first.paragraph.center);
   await capture('initial');await click(copy);await page.waitForFunction(()=>window.qaFitCopies.length===1);
   assert.deepEqual(await page.evaluate(()=>window.qaFitCopies),['tail line one\ntail line two']);
   // The composer actually grows from multiline input; an existing bottom
   // reader follows its smaller viewport without focusing/scrolling the editor.
   await editor.fill(multiline);await focused(page,editor);await paint(page);
   await page.waitForFunction(({el,h})=>el.getBoundingClientRect().height>h+30,{el:await editor.elementHandle(),h:first.geometry.editor.height});
   const grown=await inspectEnd('multiline');assert(grown.geometry.rect.height<first.geometry.rect.height-30);
   assert(grown.geometry.rect.height>60,'history disappeared while editing');
   assert.equal(await editor.inputValue(),multiline);await focused(page,editor);await capture('multiline');
   // Actual browser-granted in-memory text files; no upload, no provider.
   await click(plus);const picker=page.waitForEvent('filechooser');
   await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();await(await picker).setFiles(files);
   for(const file of files)await btn(page,(zh?'移除附件：':'Remove attachment: ')+file.name).waitFor();
   const chip=name=>btn(page,(zh?'移除附件：':'Remove attachment: ')+name);
   const attached=await inspectEnd('multiline-attachments');assert(attached.geometry.rect.height<grown.geometry.rect.height-10);
   assert(attached.geometry.rect.height>50,'attachment layout removed history');await capture('attachments');
   if(files.length===6){
    // The bounded shelf must be naturally keyboard-reachable, not merely
    // present in DOM under a clip. Real Shift+Tab reaches the last Remove
    // from the editor and exposes it via native focus scrolling.
    await editor.focus();const lastRemove=chip(files.at(-1).name);
    for(let i=0;i<4&&!(await lastRemove.evaluate(el=>document.activeElement===el));i++)await page.keyboard.press('Shift+Tab');
    await focused(page,lastRemove);assert((await hitSamples(lastRemove)).center,'last attachment Remove is not keyboard-visible');
    const shelf=lastRemove.locator('xpath=ancestor::div[contains(@class,"overscroll-contain")][1]');
    const metrics=await shelf.evaluate(el=>({top:el.scrollTop,client:el.clientHeight,full:el.scrollHeight,rect:el.getBoundingClientRect().toJSON()}));
    assert(metrics.full>metrics.client&&metrics.top>0,'six wrapped attachments must expose a real scrollable shelf');
    console.log('ATTACHMENT SHELF',locale,width,height,JSON.stringify(metrics));await capture('last-attachment-keyboard');
   }
   // On a short viewport the paragraph naturally scrolls above the top
   // while the last line remains visible. Prove it is reachable with a
   // real upward wheel, rather than mistaking ordinary clipping for an overlay.
   if(!attached.paragraph.center||!attached.copyHit.center){
    const offset=attached.paragraph.rect.top-attached.geometry.rect.top-8;
    await wheel(Math.min(-40,offset));
    assert((await hitSamples(para)).center,'final paragraph cannot be revealed in the actual history');
    assert((await hitSamples(copy)).center,'final Copy cannot be revealed in the actual history');
    await capture('attachments-read-earlier');
    await bottom();await inspectEnd('attachments-returned-bottom');
   }
   // While reading older history, resize from real input edits and IME. The
   // former bottom owner must not steal this scroll or editor selection.
   const up=await wheel(-700);assert(up.max-up.top>400);await jump.waitFor();
   const top=up.top;await editor.fill('Short draft');await editor.press('End');await paint(page);await page.waitForTimeout(100);
   let current=await read();assert(Math.abs(current.top-top)<=2,'shrinking composer stole reading position');
   await focused(page,editor);const cdp=await page.context().newCDPSession(page);
   await cdp.send('Input.imeSetComposition',{text:'候选输入',selectionStart:4,selectionEnd:4});await paint(page);await focused(page,editor);
   assert(Math.abs((await read()).top-top)<=2,'IME composition stole reading position');
   await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});await cdp.detach();
   await editor.fill(multiline);await paint(page);await page.waitForTimeout(100);current=await read();
   assert(Math.abs(current.top-top)<=2,'growing composer stole reading position');assert.equal(await editor.inputValue(),multiline);
   await focused(page,editor);
   const jumpHit=await hitSamples(jump);assert(jumpHit.center&&jumpHit.rect.bottom<=current.frame.y,'Jump must track actual composer top');
   await click(jump);await inspectEnd('jump-with-large-composer');await capture('jump');
   // Remove the attachments and shrink while pinned; the real history expands
   // again and no stale hard-coded reservation remains.
   for(const file of files){
    const remove=chip(file.name);
    for(let i=0;i<6&&!(await hitSamples(remove)).center;i++){
     const scroll=await remove.evaluate(el=>{
      const t=el.getBoundingClientRect();
      for(let p=el.parentElement;p;p=p.parentElement){
       if(!/auto|scroll/.test(getComputedStyle(p).overflowY)||p.scrollHeight<=p.clientHeight+1)continue;
       const r=p.getBoundingClientRect(),x=r.left+r.width*.20,y=r.top+r.height*.5;
       if(!p.contains(document.elementFromPoint(x,y)))continue;
       return{x,y,delta:(t.top+t.bottom-r.top-r.bottom)/2};
      }return null;
     });
     assert(scroll,'attachment Remove has no exposed scroll surface');
     await page.mouse.move(scroll.x,scroll.y);await page.mouse.wheel(0,scroll.delta);await page.waitForTimeout(120);
    }
    await click(remove);await remove.waitFor({state:'detached'});
   }
   await editor.fill('');await paint(page);
   const restored=await inspectEnd('restored');assert(Math.abs(restored.geometry.rect.height-first.geometry.rect.height)<=3);
   // Near the end is not the same as being pinned: a small explicit scroll
   // up within the Jump pill threshold must not be reversed by editor growth.
   const almost=await wheel(-40);assert(almost.max-almost.top>2&&almost.max-almost.top<80);
   await editor.fill(multiline);await paint(page);await page.waitForTimeout(120);
   const notPinned=await read();
   assert(Math.abs(notPinned.top-almost.top)<=2&&notPinned.max-notPinned.top>40,'near-bottom reader was incorrectly re-pinned');
   await focused(page,editor);console.log('NEAR END READER',locale,width,height,JSON.stringify({before:almost.top,after:notPinned.top,distance:notPinned.max-notPinned.top}));
   assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   console.log('GREEN composer fit',locale,width,height,'actual end and dynamic layout, attachment growth, reader and IME ownership, jump visible, no writes');
  }finally{await page.close();}
 }
}
