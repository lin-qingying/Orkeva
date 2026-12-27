import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
export async function exerciseActiveTaskProject(browser,{url},locale) {
  const zh=locale==='zh-CN';
  const page=await makeIsolatedPage(browser,url,{locale,hasTouch:zh,viewport:{width:zh?392:1280,height:820}});
  const act=control=>zh?control.tap():control.click();
  const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const [a,b,c,d,e,f]=['Alpha','Beta','Gamma','Delta','Epsilon','Zeta'].map((name,i)=>ProjectSchema.parse({
    id:'active-project-'+i,name:'Project '+name,repoPath:'/synthetic/'+name,createdAt:i+1,updatedAt:i+1}));
  const original={id:'active-project-task',title:'Task stays open',projectId:a.id,model:'fixture/model',status:'idle',archived:false,pinned:false,
    hasGraph:false,nodeCount:0,createdAt:10,updatedAt:10};
  let task=original;
  const known=[a,b],sockets=[],repoReads=[],fileReads=[],projectReads=[],writes=[],errors=[];
  const detailHolds=[],projectHolds=[];
  let holdDetail=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/ws',socket=>{
    sockets.push(socket);socket.onMessage(()=>{});
    socket.onClose(()=>{const index=sockets.indexOf(socket);if(index>=0)sockets.splice(index,1);});
  });
  await page.route('**/api/**',async route=>{
    const req=route.request(),p=new URL(req.url()).pathname;
    if(req.method()!=='GET'){writes.push(req.method()+' '+p);return route.fulfill({status:409,json:{}});}
    if(p==='/api/settings')return route.fulfill({json:{settings}});
    if(p==='/api/projects')return route.fulfill({json:{projects:known}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
    if(p==='/api/tasks/'+task.id){
      if(holdDetail){
        const reply=Promise.withResolvers();detailHolds.push(reply);return route.fulfill(await reply.promise);
      }
      return route.fulfill({json:{task,project:known.find(project=>project.id===task.projectId)??[a,b,c,d,e,f].find(project=>project.id===task.projectId)??null,graph:null,messages:[],runs:{},chatRevision:0}});
    }
    const project=[a,b,c,d,e,f].find(item=>p.startsWith('/api/projects/'+item.id));
    if(project){
      if(p.endsWith('/git-changes')){repoReads.push(project.id);return route.fulfill({json:{changes:[],diff:''}});}
      if(p.endsWith('/files')){fileReads.push(project.id);return route.fulfill({json:{files:[project.name+'.md']}});}
      if(p==='/api/projects/'+project.id){
        projectReads.push(project.id);const reply=Promise.withResolvers();projectHolds.push(reply);return route.fulfill(await reply.promise);
      }
    }
    if(p==='/api/providers')return route.fulfill({json:{providers:[ProviderConfigSchema.parse({id:'fixture',name:'Fixture',enabled:true,
      endpoints:{chat:'http://127.0.0.1:1/unused'},models:[{id:'model',displayName:'Synthetic model',source:'manual',picked:true}]})]}});
    if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
    return route.fulfill({status:404,json:{}});
  });
  const waitCount=async(list,n)=>{
    const deadline=Date.now()+6000;while(list.length<n&&Date.now()<deadline)await new Promise(done=>setTimeout(done,20));
    assert.equal(list.length,n);
  };
  const broadcast=project=>{
    task={...task,projectId:project.id,updatedAt:task.updatedAt+1};
    for(const socket of sockets)socket.send(JSON.stringify({type:'task.updated',timestamp:task.updatedAt,task}));
  };
  const header=page.locator('header.orkeva-titlebar');
  const projectSettings=header.locator('.orkeva-titlebar-project-slot button');
  const changes=button(header,zh?'变更与快照':'Changes');
  const drawer=page.getByRole('dialog',{name:zh?'变更与快照':'Changes & Checkpoints',exact:true});
  const draft=page.locator('main textarea:visible');
  const statusText=zh?'正在加载当前任务的项目…':'Loading the task project…';
  const errorText=zh?'无法加载当前任务的项目。':'Could not load the task project.';
  const missingText=zh?'当前任务的项目不存在。':'The task project is unavailable.';
  const retry=button(header,zh?'重试加载当前项目':'Retry task project');
  const readProject=async(project,expectedReads)=>{
    await header.getByText(project.name,{exact:true}).waitFor();
    assert.equal(await changes.isEnabled(),true);
    await act(projectSettings);
    const settingsDialog=page.getByRole('dialog',{name:zh?'项目设置':'Project settings',exact:true});
    await settingsDialog.waitFor();
    assert((await settingsDialog.ariaSnapshot()).includes(project.repoPath), 'settings does not belong to the confirmed project');
    await page.keyboard.press('Escape');await settingsDialog.waitFor({state:'hidden'});
    await act(changes);await drawer.waitFor();await drawer.getByText(project.repoPath,{exact:true}).waitFor();
    await waitCount(repoReads,expectedReads);assert.equal(repoReads.at(-1),project.id);
    await act(button(drawer,zh?'关闭':'Close'));await drawer.waitFor({state:'hidden'});
  };
  try{
    await page.goto(url);
    const side=page.locator('#workbench-sidebar');
    const row=button(side,task.title),alpha=button(side,a.name);
    await alpha.waitFor();if(await alpha.getAttribute('aria-expanded')==='false')await act(alpha);
    await act(row);
    if(zh){const collapse=button(page,'收起侧边栏');if(await collapse.isVisible())await act(collapse);}
    await draft.waitFor();await header.getByText(a.name,{exact:true}).waitFor();
    await draft.fill('Keep this task draft ');await draft.evaluate(el=>el.setSelectionRange(4,8));
    const handle=await draft.elementHandle();
    broadcast(b);await paint(page);await page.waitForTimeout(80);
    // The composer already follows task.projectId. The breadcrumb and
    // Changes must use that same destination, not the old detail project.
    await handle.evaluate(el=>el.focus());
    await draft.press('End');await draft.press('@');
    const fileSearch=page.getByRole('combobox',{name:zh?'搜索项目文件…':'Search repository files…',exact:true});
    await fileSearch.waitFor();await waitCount(fileReads,1);assert.equal(fileReads[0],b.id);
    await page.keyboard.press('Escape');await fileSearch.waitFor({state:'hidden'});
    if(await header.getByText(a.name,{exact:true}).count()){
      await act(projectSettings);
      const stale=page.getByRole('dialog',{name:zh?'项目设置':'Project settings',exact:true});
      await stale.waitFor();assert((await stale.ariaSnapshot()).includes(a.repoPath));
      assert.fail('Moved task still opens old Alpha project settings');
    }
    assert.equal(await handle.evaluate(el=>el.isConnected&&el.value),'Keep this task draft ');
    await readProject(b,1);
    // Reconnect detail A was issued while the task now belongs to B. A late
    // HTTP snapshot is not permitted to roll back the selected project.
    holdDetail=true;
    await sockets.at(-1).close({code:1001,reason:'Synthetic reconnect'});
    await waitCount(detailHolds,1);holdDetail=false;
    const older=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/'+task.id);
    detailHolds[0].resolve({json:{task:original,project:a,graph:null,runs:{},messages:[],chatRevision:0}});
    await older;await paint(page);
    assert.equal(await header.getByText(b.name,{exact:true}).count(),1);
    assert.equal(await header.getByText(a.name,{exact:true}).count(),0);
    // Destination not yet in the confirmed collection: clear old path,
    // distinguish transport rejection from absence, explicit GET-only retry.
    broadcast(c);await waitCount(projectReads,1);
    await header.getByText(statusText,{exact:true}).waitFor();
    assert.equal(await projectSettings.count(),0);assert(await changes.isDisabled());
    projectHolds[0].resolve({status:503,json:{error:'Synthetic read failure'}});
    await header.getByRole('alert').filter({hasText:errorText}).waitFor();
    await act(retry);await waitCount(projectReads,2);
    assert(await page.evaluate(()=>document.activeElement!==document.body&&!!document.activeElement?.getClientRects().length),
      'retry lost visible focus when the status control changed');
    projectHolds[1].resolve({status:404,json:{error:'Synthetic project absent'}});
    await header.getByRole('alert').filter({hasText:missingText}).waitFor();
    await act(retry);await waitCount(projectReads,3);
    projectHolds[2].resolve({json:{project:c}});await readProject(c,2);
    // A retired GET must not install its project or update the current task
    // after a newer same-record move occurred during its request.
    broadcast(d);await waitCount(projectReads,4);
    await header.getByText(statusText,{exact:true}).waitFor();
    broadcast(b);await header.getByText(b.name,{exact:true}).waitFor();
    projectHolds[3].resolve({json:{project:d}});await paint(page);
    assert.equal(await header.getByText(d.name,{exact:true}).count(),0);
    await readProject(b,3);
    // A list/detail refresh may establish the destination while its narrow
    // GET remains pending. Its later rejection must not erase that proof.
    broadcast(e);await waitCount(projectReads,5);
    await header.getByText(statusText,{exact:true}).waitFor();
    known.push(e);
    await sockets.at(-1).close({code:1001,reason:'Synthetic reconnect with project'});
    await header.getByText(e.name,{exact:true}).waitFor();
    const obsoleteFailure=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/projects/'+e.id&&res.status()===503);
    projectHolds[4].resolve({status:503,json:{error:'Obsolete narrow read'}});
    await obsoleteFailure;await paint(page);
    assert.equal(await header.getByText(e.name,{exact:true}).count(),1,'late narrow error erased independently confirmed project');
    await readProject(e,4);
    // A success receipt may also belong to a retired incarnation of the
    // very same project ID. The independently confirmed record wins.
    broadcast(f);await waitCount(projectReads,6);
    const fresh={...f,name:'Project Zeta newest',repoPath:'/synthetic/Zeta-new',createdAt:f.createdAt+100,updatedAt:f.updatedAt+100};
    known.push(fresh);
    await sockets.at(-1).close({code:1001,reason:'Synthetic reconnect with replacement project'});
    await header.getByText(fresh.name,{exact:true}).waitFor();
    const obsoleteSuccess=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/projects/'+f.id&&res.status()===200);
    projectHolds[5].resolve({json:{project:f}});await obsoleteSuccess;await paint(page);
    assert.equal(await header.getByText(fresh.name,{exact:true}).count(),1,'late old project receipt replaced a newer incarnation');
    await readProject(fresh,5);
    assert.equal(await draft.inputValue(),'Keep this task draft ');
    assert.deepEqual(projectReads,[c.id,c.id,c.id,d.id,e.id,f.id]);
    assert.deepEqual(repoReads,[b.id,c.id,b.id,e.id,f.id]);
    assert.deepEqual({errors,writes},{errors:[],writes:[]});
    console.log('Active task project',locale,{fileReads,projectReads,repoReads,oldDetailRejected:true,retiredProjectRejected:true,draftPreserved:true});
  }finally{
    for(const hold of [...projectHolds,...detailHolds])hold.resolve({status:503,json:{}});
    await page.close();
  }
}
