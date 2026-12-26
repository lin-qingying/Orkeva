import assert from 'node:assert/strict';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
export async function exerciseSearchTaskProjects(browser,{url},{legacy=false,output}={}){
 for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},deviceScaleFactor:1,hasTouch:zh});
  const {settings}=await(await page.request.get(url+'/api/settings')).json();
  const now=Date.now(),project=(id,name,repoPath)=>({id,name,repoPath,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now});
  const alpha=project('search-alpha','Alpha','/synthetic/alpha'),beta=project('search-beta','Beta','/synthetic/beta'),
   east=project('search-east','Atlas','/synthetic/east/app'),west=project('search-west','Atlas','/synthetic/west/app');
  const projects=[alpha,beta,east,west];
  const task=(id,title,projectId,i)=>({id,title,projectId,status:'idle',archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now+i,updatedAt:now+100-i});
  const tasks=[task('release-alpha','Release checklist',alpha.id,1),task('release-beta','Release checklist',beta.id,2),
   task('weekly-east','Weekly note',east.id,3),task('weekly-west','Weekly note',west.id,4),
   task('loose-task','Context checklist',null,5),task('unknown-project-task','Context checklist','unconfirmed-project',6)];
  const reads=[],writes=[],errors=[],hold=Promise.withResolvers(),reached=Promise.withResolvers();let projectReads=0;page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/ws',s=>s.onMessage(()=>{}));
  await page.route('**/api/**',async route=>{const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()!=='GET'){writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'No writes in synthetic search'}});}
   if(p==='/api/projects'){projectReads++;reached.resolve();if(!legacy)await hold.promise;return route.fulfill({json:{projects}});}
   if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}});
   if(p==='/api/tasks')return route.fulfill({json:{tasks}});
   const selected=tasks.find(t=>p==='/api/tasks/'+t.id);
   if(selected){reads.push(selected.id);return route.fulfill({json:{task:selected,project:projects.find(x=>x.id===selected.projectId)??null,graph:null,messages:[],runs:{},chatRevision:0}});}
   const known=projects.find(x=>p==='/api/projects/'+x.id);
   if(known)return route.fulfill({json:{project:known}});
   if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
   if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
   return route.fulfill({json:{}});
  });
  const title=zh?'随处搜索':'Search Everywhere',palette=page.getByRole('dialog',{name:title,exact:true}),input=palette.getByRole('combobox'),list=palette.getByRole('listbox');
  const option=name=>list.getByRole('option',{name,exact:true});
  const name=(taskTitle,p)=>taskTitle+' · '+(zh?'项目：':'Project: ')+p;
  const capture=async label=>{if(output)await page.screenshot({path:output+'/'+locale+'-'+width+'-'+label+'.png'});};
  const cdp=await page.context().newCDPSession(page);await cdp.send('Accessibility.enable');
  const active=async n=>expectComboboxOption(page,cdp,{input,list,result:option(n),name:n,queryName:await input.getAttribute('aria-label')});
  const query=async text=>{await input.fill(text);await paint(page);await focused(page,input);};
  const checkOption=async(n,projectLabel)=>{const o=option(n);await o.waitFor();const context=o.locator('[data-search-task-project]');
   assert.equal(await context.textContent(),projectLabel);
   assert(await context.evaluate(el=>{
     const parent=el.parentElement.getBoundingClientRect();
     return [...el.getClientRects()].every(r=>r.left>=parent.left-1&&r.right<=parent.right+1&&r.width>0);
   }),'visible project context clipped');
   const geometry=await hitSamples(o);assert(geometry.center&&geometry.hits>=6,'actual result unreachable '+JSON.stringify(geometry));return o;};
  const click=async loc=>{const m=await hitSamples(loc);assert(m.center);const x=(m.rect.left+m.rect.right)/2,y=(m.rect.top+m.rect.bottom)/2;if(zh)await page.touchscreen.tap(x,y);else await page.mouse.click(x,y);};
  try{
   await page.goto(url,{waitUntil:'domcontentloaded'});await reached.promise;
   const expand=btn(page,zh?'展开侧边栏':'Expand sidebar');if(await expand.isVisible())await expand.click();
   const launcher=btn(page,title);await launcher.click();await query('Release checklist');
   if(legacy){
    await option('Release checklist').first().waitFor();assert.equal(await option('Release checklist').count(),2);
    const rows=await option('Release checklist').evaluateAll(els=>els.map(el=>({text:el.textContent,aria:el.getAttribute('aria-label')})));
    assert.deepEqual(rows[0],rows[1]);await capture('red-indistinguishable');const ax=await list.ariaSnapshot();
    await query('Beta Release checklist');assert.equal(await list.getByRole('option').count(),0);await capture('red-combined-no-results');
    console.log('RED task search',locale,width,JSON.stringify({rows,ax,combined:await list.ariaSnapshot()}));
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);continue;
   }
   // Tasks are confirmed before projects. Labels must not imply that an
   // assigned but unseen project is Unassigned, nor fabricate a name.
   await list.getByRole('option').first().waitFor();
   const pending=zh?'项目尚未确认':'Project not yet confirmed';
   const current=await list.getByRole('option').first().getAttribute('id');
   assert.equal(await list.getByRole('option').count(),2);
   assert((await list.getByRole('option').allTextContents()).every(text=>text.includes(pending)&&!text.includes(zh?'未归类':'Unassigned')));
   assert.notEqual(await list.getByRole('option').nth(0).getAttribute('aria-label'),await list.getByRole('option').nth(1).getAttribute('aria-label'));
   const pendingAx=await list.ariaSnapshot();await capture('green-project-pending');
   hold.resolve();const one=name('Release checklist','Alpha'),two=name('Release checklist','Beta');
   await option(two).waitFor();assert.equal(await input.getAttribute('aria-activedescendant'),current,'project receipt retargeted active task');
   await active(one);await checkOption(one,zh?'项目：Alpha':'Project: Alpha');await checkOption(two,zh?'项目：Beta':'Project: Beta');
   const knownAx=await list.ariaSnapshot();await capture('green-distinguishable');
   await page.keyboard.press('ArrowDown');await active(two);await capture('green-keyboard-Beta');
   await query('Beta Release checklist');await active(two);assert.equal(await list.getByRole('option').count(),1);
   // Real IME candidate Enter must not activate a task even when there is a
   // matching project/title query in the editable input.
   await query('Beta Release ');await input.press('End');
   await cdp.send('Input.imeSetComposition',{text:'checklist',selectionStart:9,selectionEnd:9});
   assert.equal(await input.inputValue(),'Beta Release checklist');await active(two);
   await page.keyboard.press('Enter');await paint(page);assert.deepEqual(reads,[]);assert(await palette.isVisible());await focused(page,input);
   await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
   await query('Beta Release checklist');await active(two);
   await page.keyboard.press('Enter');await palette.waitFor({state:'hidden'});await page.waitForFunction(()=>document.querySelector('[data-shortcut-scope="assistant"] textarea')!==null);
   assert.deepEqual(reads,['release-beta']);
   await page.locator('.orkeva-titlebar-project-slot').getByText('Beta',{exact:true}).waitFor();
   await launcher.click();await query('Alpha Release checklist');await active(one);await click(option(one));await palette.waitFor({state:'hidden'});
   assert.deepEqual(reads,['release-beta','release-alpha']);
   await page.locator('.orkeva-titlebar-project-slot').getByText('Alpha',{exact:true}).waitFor();
   await launcher.click();await query('Weekly note');const e=name('Weekly note','Atlas · east/app'),w=name('Weekly note','Atlas · west/app');
   await checkOption(e,zh?'项目：Atlas · east/app':'Project: Atlas · east/app');await checkOption(w,zh?'项目：Atlas · west/app':'Project: Atlas · west/app');
   const duplicateProjectAx=await list.ariaSnapshot();await capture('green-duplicate-project-paths');
   await query('Atlas west/app Weekly note');await active(w);assert.equal(await list.getByRole('option').count(),1);await click(option(w));await palette.waitFor({state:'hidden'});
   assert.deepEqual(reads,['release-beta','release-alpha','weekly-west']);
   await page.locator('.orkeva-titlebar-project-slot').getByText('Atlas',{exact:true}).waitFor();
   await launcher.click();await query('Context checklist');
   const unassigned=zh?'未归类':'Unassigned',unknown=zh?'项目不可用':'Project unavailable';
   assert.equal(await list.getByRole('option').count(),2);await checkOption('Context checklist · '+unassigned,unassigned);await checkOption('Context checklist · '+unknown,unknown);
   const contextAx=await list.ariaSnapshot();await capture('green-unassigned-unknown');await query(unassigned+' Context checklist');assert.equal(await list.getByRole('option').count(),1);
   assert.equal(await option('Context checklist · '+unassigned).count(),1);
   assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.equal(projectReads,1);
   console.log('GREEN task search',locale,width,JSON.stringify({reads,projectReads,pendingAx,knownAx,duplicateProjectAx,contextAx,options:await list.ariaSnapshot()}));
  }finally{hold.resolve();await cdp.detach();await page.close();}
 }
}
