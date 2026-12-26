import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn=(scope,name)=>scope.getByRole('button',{name,exact:typeof name==='string'});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
export async function exerciseTaskMoveReceipts(browser,{url},{locale='en-US',legacy=false}={}){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh,isMobile:zh,deviceScaleFactor:1});
  const t=zh?{move:'移至项目',success:name=>'已移至项目：'+name,already:name=>'已在项目中：'+name,
    changed:'较新的任务更新已更改目标，未能确认任务移动。',unavailable:'该任务已不可用，未能确认任务移动。',
    destination:'目标项目已不可用，未能确认任务移动。',failed:'未能确认任务移动。',
    taskMenu:/^任务操作：/,projectMenu:/^项目操作：/,rename:'重命名',remove:'移除',close:'关闭',draft:/^继续对话/}:
    {move:'Move to project',success:name=>'Moved to project: '+name,already:name=>'Already in project: '+name,
    changed:'A newer task update changed the destination. The move could not be confirmed.',
    unavailable:'This task is no longer available. The move could not be confirmed.',
    destination:'The destination project is no longer available. The move could not be confirmed.',failed:'Could not confirm the move.',
    taskMenu:/^Task actions:/,projectMenu:/^Project actions:/,rename:'Rename',remove:'Remove',close:'Close',draft:/^Reply, /};
  const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const projects=['Orchid','Maple','Cedar'].map((name,i)=>ProjectSchema.parse({id:'qa-move-project-'+i,name,repoPath:'/synthetic/'+name,createdAt:1,updatedAt:1,taskCount:1}));
  const [a,b,c]=projects;
  let knownProjects=projects;
  let task=TaskSummarySchema.parse({id:'qa-move-task',title:'Synthetic movable task',projectId:a.id,status:'idle',createdAt:100,updatedAt:200});
  const other=TaskSummarySchema.parse({id:'qa-move-other',title:'Other independent task',projectId:a.id,status:'idle',createdAt:100,updatedAt:200});
  const initial=task;
  const moves=[],renames=[],removals=[],denied=[],errors=[],sockets=[];
  let flight,holdMove;
  page.on('pageerror',err=>errors.push(err.message));
  await page.routeWebSocket('**/ws',socket=>{sockets.push(socket);socket.onMessage(()=>{});});
  await page.route('**/api/**',async route=>{
    const req=route.request(),p=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(p==='/api/settings')return route.fulfill({json:{settings}});
      if(p==='/api/projects')return route.fulfill({json:{projects:knownProjects}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[task,other].filter(x=>!x.archived)}});
      if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      const target=[task,other].find(x=>p==='/api/tasks/'+x.id);
      if(target)return route.fulfill({json:{task:target,project:knownProjects.find(x=>x.id===target.projectId)??null,graph:null,messages:[],runs:{},chatRevision:0}});
      const project=knownProjects.find(x=>p==='/api/projects/'+x.id);
      if(project)return route.fulfill({json:{project}});
      return route.continue();
    }
    if(req.method()==='PATCH'&&p==='/api/tasks/'+task.id){
      const patch=req.postDataJSON();moves.push(patch);
      assert(Object.hasOwn(patch,'projectId')&&Object.keys(patch).length===1);
      if(!holdMove){denied.push('unexpected move');return route.fulfill({status:409,json:{error:'unplanned'}});}
      const waiting=holdMove;holdMove=undefined;
      const opening={...task};
      waiting.arrived.resolve(opening);
      const answer=await waiting.reply.promise;
      if(answer.status!==200)return route.fulfill({status:answer.status,json:{error:'Synthetic 503'}});
      return route.fulfill({json:{task:answer.task}});
    }
    if(req.method()==='PATCH'&&p==='/api/projects/'+b.id){
      const patch=req.postDataJSON();renames.push(patch);
      const updated={...knownProjects.find(x=>x.id===b.id),...patch,updatedAt:2};
      knownProjects=knownProjects.map(x=>x.id===b.id?updated:x);
      return route.fulfill({json:{project:updated}});
    }
    if(req.method()==='DELETE'&&p==='/api/projects/'+c.id){
      removals.push(p);knownProjects=knownProjects.filter(x=>x.id!==c.id);
      return route.fulfill({json:{ok:true}});
    }
    denied.push([req.method(),p]);return route.fulfill({status:409,json:{error:'Synthetic fixture blocks all other writes'}});
  });
  const sidebar=page.locator('#workbench-sidebar');
  const tap=el=>zh?el.tap():el.click();
  const taskRow=title=>btn(sidebar,title).locator('xpath=ancestor::*[contains(@class,"orkeva-sidebar-task-row")][1]');
  const projectRow=name=>btn(sidebar,name).locator('xpath=ancestor::*[contains(@class,"orkeva-sidebar-project-row")][1]');
  const move=page.getByRole('dialog',{name:t.move,exact:true});
  const visit=async(title,project)=>{
    const row=btn(sidebar,title);
    if(!(await row.isVisible())){
      const header=btn(sidebar,project);
      if(await header.getAttribute('aria-expanded')==='false')await tap(header);
    }
    await tap(row);await page.getByPlaceholder(t.draft).waitFor();
  };
  const openMove=async(title=task.title,project=knownProjects.find(x=>x.id===task.projectId)?.name)=>{
    const row=btn(sidebar,title);
    if(!(await row.isVisible())&&project)await tap(btn(sidebar,project));
    await row.waitFor();if(!zh)await row.hover();
    await tap(taskRow(title).getByRole('button',{name:t.taskMenu}));
    await tap(page.getByRole('menuitem',{name:t.move,exact:true}));await move.waitFor();
  };
  const openProjectMenu=async(name,item)=>{
    const row=btn(sidebar,name);
    if(!zh)await row.hover();
    await tap(projectRow(name).getByRole('button',{name:t.projectMenu}));
    await tap(page.getByRole('menuitem',{name:item,exact:true}));
  };
  const expectNotice=async(text,role='status')=>{
    const locator=page.getByRole(role).filter({hasText:text});
    await locator.waitFor();assert.equal(await locator.textContent(),text);
    await tap(locator.locator('xpath=..').getByRole('button',{name:t.close,exact:true}));
  };
  const askMove=async name=>{
    holdMove={arrived:Promise.withResolvers(),reply:Promise.withResolvers()};flight=holdMove;
    await tap(btn(move,name));await move.waitFor({state:'hidden'});return flight.arrived.promise;
  };
  const settle=async(answer)=>{
    const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+initial.id&&res.request().method()==='PATCH');
    flight.reply.resolve(answer);await response;flight=null;await paint(page);
  };
  const emit=async(next,waitForRow=true)=>{
    assert(sockets.length);task=next;for(const socket of sockets)socket.send(JSON.stringify({type:'task.updated',timestamp:Date.now(),task}));
    if(waitForRow)await btn(sidebar,task.title).waitFor();await paint(page);
  };
  const stayOther=async()=>{
    assert(await btn(sidebar,other.title).getAttribute('aria-current')==='page');
    assert.equal(await page.getByPlaceholder(t.draft).inputValue(),'Unsent independent draft');
  };
  try{
    await page.goto(url);await visit(task.title,a.name);
    await openMove();await askMove(b.name);
    await visit(other.title,a.name);await page.getByPlaceholder(t.draft).fill('Unsent independent draft');
    const newer={...task,title:'Newer server title',projectId:a.id,pinned:true,updatedAt:500};
    await emit(newer);
    const obsolete={...initial,projectId:b.id,updatedAt:400};
    await settle({status:200,task:obsolete});
    if(legacy){
      await page.getByText(t.success(b.name),{exact:true}).waitFor();
      assert(await btn(sidebar,newer.title).isVisible());await stayOther();
      assert.deepEqual(moves,[{projectId:b.id}]);assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
      console.log('TASK MOVE RED',locale,{toast:t.success(b.name),actualProject:a.name,actualTitle:newer.title,requests:moves.length});
      return;
    }
    await expectNotice(t.changed);
    assert.equal(await page.getByText(t.success(b.name),{exact:true}).count(),0);await stayOther();
    // Already in A is an explicit no-op, not a claimed mutation.
    await openMove();await tap(btn(move,a.name));await expectNotice(t.already(a.name));
    assert.equal(moves.length,1);
    // A genuine move may complete after its destination is renamed. The
    // authoritative project name at feedback time must win over the old row.
    await openMove();const opening=await askMove(b.name);
    await openProjectMenu(b.name,t.rename);
    const renamed='Renamed Maple';
    // During inline rename the original navigation button is hidden; locate
    // its single visible text editor if the row's hidden label is excluded.
    const editor=sidebar.locator('.orkeva-sidebar-project-row').getByRole('textbox');
    await editor.waitFor();await editor.fill(renamed);await editor.press('Enter');
    await btn(sidebar,renamed).waitFor();
    task={...opening,projectId:b.id,updatedAt:600};
    await settle({status:200,task});await expectNotice(t.success(renamed));
    assert.equal(await page.getByText(t.success(b.name),{exact:true}).count(),0);
    await stayOther();
    await openMove(task.title,renamed);assert.equal(await btn(move,renamed).getAttribute('aria-pressed'),'true');
    await tap(btn(move,renamed));await expectNotice(t.already(renamed));assert.equal(moves.length,2);
    // Failed move must retain B and expose failure; no implicit write retry.
    await openMove(task.title,renamed);await askMove(a.name);await settle({status:503});await expectNotice(t.failed,'alert');
    await openMove(task.title,renamed);assert.equal(await btn(move,renamed).getAttribute('aria-pressed'),'true');
    // Delete a synthetic destination while the request is pending. This route
    // is intercepted and only changes fixture data, never a real project.
    await askMove(c.name);
    await openProjectMenu(c.name,t.remove);
    const confirm=page.getByRole('dialog',{name:zh?'移除此项目？':'Remove this project?',exact:true});
    await tap(btn(confirm,t.remove));await btn(sidebar,c.name).waitFor({state:'hidden'});
    // A later server event survives the older move and the missing project.
    const latest={...task,updatedAt:800};await emit(latest);
    await settle({status:200,task:{...task,projectId:c.id,updatedAt:700}});
    await expectNotice(t.destination);assert.equal(await page.getByText(t.success(c.name),{exact:true}).count(),0);await stayOther();
    // A same-ID replacement retires an open chooser before it may send.
    await openMove(task.title,renamed);
    const replacement={...task,title:'Replacement task',createdAt:101,updatedAt:900};
    await emit(replacement,false);await move.getByRole('alert').waitFor();
    assert.equal(await btn(move,a.name).count(),0);
    await tap(btn(move,t.close));await move.waitFor({state:'hidden'});
    assert.deepEqual(moves,[{projectId:b.id},{projectId:b.id},{projectId:a.id},{projectId:c.id}]);
    assert.deepEqual(renames,[{name:renamed}]);assert.deepEqual(removals,['/api/projects/'+c.id]);
    assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    console.log('TASK MOVE GREEN',locale,{moves,renames,removals,denied,errors});
  }finally{flight?.reply.resolve({status:503});await page.close();}
}
