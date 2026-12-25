import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const deferred=()=>Promise.withResolvers();
const labels={
 'en-US':{selectProject:'Select project',draft:/^Describe your goal/,fileSearch:'Search repository files…',files:'Project files',
  items:'Add items',addFile:'Add file',remove:'Remove attachment: ',close:'Close',move:'Move to project',unassigned:'Unassigned',
  settings:'Settings',projectSettings:'Project settings',projectActions:'Project actions: ',taskActions:/^Task actions/,
  model:'Default model',modelPicker:'Select model',searchModels:'Search models',configure:'Configure providers',
  retry:'Retry configured providers',providerLoading:'Loading configured providers…',providers:'Providers & Models'},
 'zh-CN':{selectProject:'选择项目',draft:/^描述目标/,fileSearch:'搜索项目文件…',files:'项目文件',
  items:'添加素材或工具',addFile:'添加文件',remove:'移除附件：',close:'关闭',move:'移至项目',unassigned:'未归类',
  settings:'设置',projectSettings:'项目设置',projectActions:'项目操作：',taskActions:/^任务操作/,
  model:'默认模型',modelPicker:'选择模型',searchModels:'搜索模型',configure:'前往配置供应商',
  retry:'重试已配置供应商',providerLoading:'正在加载已配置供应商…',providers:'供应商与模型'},
};
const metadata=control=>control.evaluate(el=>({shared:el.classList.contains('orkeva-action-button'),
  tooltip:el.getAttribute('data-tooltip-content'),pressed:el.getAttribute('aria-pressed'),title:el.getAttribute('title')}));
async function sharedAction(control,label){
  const m=await metadata(control);
  assert(m.shared,label+' bypassed shared ActionButton');assert.equal(m.tooltip,label);assert.equal(m.title,null);
  assert.equal(await control.getAttribute('aria-keyshortcuts'),null);
  assert.equal(await control.locator('kbd').count(),0);
}
async function fixture(browser,{url,projectRoot},locale){
  const zh=locale==='zh-CN',l=labels[locale];
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:zh?760:820},
    hasTouch:zh,isMobile:zh,deviceScaleFactor:1});
  const now=Date.now();
  const project=ProjectSchema.parse({id:'business-project',name:'Synthetic business project',repoPath:projectRoot,
    description:'Synthetic description',instructions:'No tool execution',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:0,createdAt:now,updatedAt:now});
  const task=TaskSummarySchema.parse({id:'business-task',projectId:null,title:'Synthetic unassigned task',status:'idle',
    archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now});
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never'},
    models:[{id:'bravo',displayName:'Synthetic Model',source:'manual',picked:true}]});
  const click=el=>zh?el.tap():el.click();
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  return {page,zh,l,settings,project,task,provider,click,errors,writes,now};
}

export async function exerciseDraftAttachmentActions(browser,config,locale='en-US'){
  const {url}=config;
  const {page,zh,l,settings,project,provider,click,errors,writes}=await fixture(browser,config,locale);
  const repo='notes/repository.md',second='notes/other.md',inline='inline.txt',binary='blob.bin';
  const content='Synthetic repository content';const localText='Synthetic granted inline text';
  const reads=[],selections=[];
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),route=>{
    const req=route.request(),target=new URL(req.url()),path=target.pathname;
    if(path==='/api/workspace/picker'&&req.method()==='POST'){
      selections.push(req.postDataJSON());return route.fulfill({json:{status:'selected',kind:'file',
        path:project.repoPath+'/'+repo,relativePath:repo}});
    }
    if(req.method()!=='GET'){writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Synthetic draft fixture blocks writes'}});}
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
    if(path==='/api/providers')return route.fulfill({json:{providers:[provider]}});
    if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(path==='/api/projects/'+project.id+'/files')return route.fulfill({json:{files:[repo,second]}});
    if(path==='/api/projects/'+project.id+'/file-content'){
      reads.push(target.searchParams.get('path'));
      assert.equal(reads.at(-1),repo);return route.fulfill({json:{path:repo,content}});
    }
    return route.continue();
  });
  const openPreview=async(name,expected,opener)=>{
    await opener.focus();await page.keyboard.press('Enter');
    const dialog=page.getByRole('dialog',{name,exact:true});await dialog.waitFor();
    assert.equal(await dialog.locator('pre').textContent(),expected);
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await focused(page,opener);
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const pick=button(page,l.selectProject);
    await pick.waitFor();await click(pick);
    const projectMenu=page.getByRole('dialog',{name:l.selectProject,exact:true});
    const projectOption=projectMenu.getByRole('option').filter({hasText:project.name});
    await click(projectOption);await projectMenu.waitFor({state:'hidden'});
    const draft=page.getByPlaceholder(l.draft);
    const draftText='Preserve the synthetic composer draft ';
    await draft.fill(draftText);await draft.press('End');await draft.press('@');
    const input=page.getByRole('combobox',{name:l.fileSearch,exact:true});
    const list=page.getByRole('listbox',{name:l.files,exact:true});
    await focused(page,input);
    const repoOption=list.getByRole('option',{name:repo,exact:true});await repoOption.waitFor();
    assert.equal(await repoOption.getAttribute('tabindex'),'-1');
    assert.equal(await repoOption.getAttribute('role'),'option');
    assert.equal(await repoOption.getAttribute('aria-selected'),'true');
    assert.equal(await input.getAttribute('aria-activedescendant'),await repoOption.getAttribute('id'));
    await page.keyboard.press('ArrowDown');
    assert.equal(await list.getByRole('option',{name:second,exact:true}).getAttribute('aria-selected'),'true');
    await page.keyboard.press('ArrowUp');await page.keyboard.press('Enter');
    await input.waitFor({state:'hidden'});
    const repoAction=button(page,repo);await repoAction.waitFor();
    assert.deepEqual(selections,[{action:'select',mode:'file',projectId:project.id,relativePath:repo}]);
    await openPreview(repo,content,repoAction);
    assert.deepEqual(reads,[repo]);
    assert.equal(await draft.inputValue(),draftText);
    // Real browser-owned test file input, intercepted with only supplied in-memory bytes.
    await click(button(page,l.items));
    const addMenu=page.getByRole('dialog',{name:l.items,exact:true});
    const fileOption=addMenu.getByRole('option',{name:l.addFile,exact:true});
    await fileOption.waitFor();
    assert.equal(await fileOption.getAttribute('tabindex'),'-1');
    assert.equal(await fileOption.getAttribute('role'),'option');
    const selectedFile=page.waitForEvent('filechooser');
    await click(fileOption);
    await (await selectedFile).setFiles([
      {name:inline,mimeType:'text/plain',buffer:Buffer.from(localText)},
      {name:binary,mimeType:'application/octet-stream',buffer:Buffer.from([0,1,2])},
    ]);
    const removeInline=button(page,l.remove+inline),removeBinary=button(page,l.remove+binary);
    await removeInline.waitFor();await removeBinary.waitFor();
    const inlineAction=button(page,inline),binaryAction=button(page,binary);
    await sharedAction(repoAction,repo);await sharedAction(inlineAction,inline);
    await openPreview(inline,localText,inlineAction);
    assert.deepEqual(reads,[repo],'inline attachment preview read extra project files');
    assert.equal(await binaryAction.count(),0,'unavailable binary preview remained a false action');
    assert(await page.getByText(binary,{exact:true}).isVisible());
    await sharedAction(removeBinary,l.remove+binary);
    await click(removeBinary);
    assert.equal(await page.getByText(binary,{exact:true}).count(),0);
    assert.equal(await draft.inputValue(),draftText);
    assert.deepEqual({writes,errors},{writes:[],errors:[]});
    console.log(locale+' draft attachment actions: shared actual repo/inline preview, no extra reads, unavailable bytes static and removable, genuine @/+ option focus/selection preserved');
  }finally{await page.close();}
}

export async function exerciseMoveDestinationActions(browser,config,locale='en-US'){
  const {url}=config;
  const {page,zh,l,settings,project,task:initialTask,click,errors,writes}=await fixture(browser,config,locale);
  let task={...initialTask,projectId:project.id,title:"Synthetic movable task"};
  const other={...project,id:"other-business-project",name:"Synthetic alternate project"};
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/api/tasks/'+task.id&&req.method()==='PATCH'){
      const patch=req.postDataJSON();writes.push(patch);
      task={...task,...patch,updatedAt:task.updatedAt+1};
      return route.fulfill({json:{task}});
    }
    if(req.method()!=='GET'){writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Synthetic move fixture blocks other writes'}});}
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project,other]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
    if(path==='/api/tasks/'+task.id)return route.fulfill({json:{task,project:task.projectId?project:null,graph:null,messages:[],runs:{},chatRevision:0}});
    return route.continue();
  });
  const sidebar=page.locator('#workbench-sidebar');
  const row=button(sidebar,task.title).first();
  const move=page.getByRole('dialog',{name:l.move,exact:true});
  const unassigned=button(move,l.unassigned),destination=button(move,project.name),alternate=button(move,other.name);
  const openMove=async()=>{
    await row.waitFor();if(!zh)await row.hover();
    const actions= row.locator('xpath=ancestor::*[@data-context-actions][1]').getByRole('button',{name:l.taskActions});
    await click(actions);await click(page.getByRole('menuitem',{name:l.move,exact:true}));
    await move.waitFor();
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await click(button(sidebar,project.name));await click(button(sidebar,other.name));await openMove();
    await sharedAction(unassigned,l.unassigned);await sharedAction(destination,project.name);
    assert.equal(await unassigned.getAttribute('aria-pressed'),'false');assert.equal(await destination.getAttribute('aria-pressed'),'true');
    await sharedAction(alternate,other.name);assert.equal(await alternate.getAttribute('aria-pressed'),'false');
    await destination.focus();await page.keyboard.press('Enter');await move.waitFor({state:'hidden'});await paint(page);
    assert.deepEqual(writes,[],'current destination must not create a redundant persistence write');
    await openMove();
    const first=page.waitForResponse(res=>res.request().method()==='PATCH'&&new URL(res.url()).pathname==='/api/tasks/'+task.id);
    await click(alternate);await first;await move.waitFor({state:'hidden'});await paint(page);
    await openMove();
    await page.waitForFunction(node=>node.getAttribute('aria-pressed')==='true',await alternate.elementHandle());
    assert.equal(await destination.getAttribute('aria-pressed'),'false');assert.equal(await unassigned.getAttribute('aria-pressed'),'false');
    const second=page.waitForResponse(res=>res.request().method()==='PATCH'&&new URL(res.url()).pathname==='/api/tasks/'+task.id);
    await unassigned.focus();await page.keyboard.press('Enter');await second;await move.waitFor({state:'hidden'});await paint(page);
    await row.waitFor({state:'hidden'});
    assert.deepEqual(writes,[{projectId:other.id},{projectId:null}]);assert.deepEqual(errors,[]);
    console.log(locale+' Move destination: shared current/alternate choices, current no write, exact real pointer/Enter moves each once, reopening reports selected destination');
  }finally{await page.close();}
}

export async function exerciseModelEmptyActions(browser,config,locale='en-US',scenario='retry'){
  const {url}=config;
  const {page,zh,l,settings,project,provider,click,errors,writes}=await fixture(browser,config,locale);
  let reads=0;
  const pending=deferred(),secondArrived=deferred();
  const status={sourceUrl:'https://synthetic.invalid/',syncedAt:1234567890,modelCount:0,providerCount:0,cacheBytes:0};
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=='GET'){writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Synthetic model fixture blocks writes and probes'}});}
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
    if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(path==='/api/catalog/status')return route.fulfill({json:{status}});
    if(path==='/api/providers'){
      reads++;
      if(scenario==='retry'){
        if(reads===1)return route.fulfill({status:503,json:{error:'Synthetic provider read failure'}});
        secondArrived.resolve();await pending.promise;
        return route.fulfill({json:{providers:[provider]}});
      }
      return route.fulfill({json:{providers:[]}});
    }
    return route.continue();
  });
  const sidebar=page.locator('#workbench-sidebar');
  const row=button(sidebar,project.name);
  const projectDialog=page.getByRole('dialog',{name:l.projectSettings,exact:true});
  const model=button(projectDialog,l.model);
  const panel=page.getByRole('dialog',{name:l.modelPicker,exact:true});
  const search=panel.getByRole('combobox',{name:l.searchModels,exact:true});
  const actionLabel=scenario==='retry'?l.retry:l.configure;
  const action=button(panel,actionLabel);
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await row.waitFor();
    if(!zh)await row.hover();
    await click(button(row.locator('xpath=ancestor::*[@data-context-actions][1]'),l.projectActions+project.name));
    await click(page.getByRole('menuitem',{name:l.projectSettings,exact:true}));await projectDialog.waitFor();
    await click(model);await panel.waitFor();await focused(page,search);await action.waitFor();
    await sharedAction(action,actionLabel);
    await page.keyboard.press('Tab');await focused(page,action);
    await page.keyboard.press('Shift+Tab');await focused(page,search);
    await page.keyboard.press('Tab');await focused(page,action);
    if(scenario==='retry'){
      await page.keyboard.press('Enter');await secondArrived.promise;await focused(page,search);
      await action.waitFor({state:'hidden'});
      assert.equal(reads,2,'pending recovery issued duplicate read');
      pending.resolve();
      const option=panel.getByRole('option',{name:'Synthetic Model',exact:true});
      await option.waitFor();assert.equal(await option.getAttribute('role'),'option');
      assert.equal(await option.getAttribute('tabindex'),'-1');
      await page.keyboard.press('ArrowDown');
      assert.equal(await option.getAttribute('id'),await search.getAttribute('aria-activedescendant'));
      await page.keyboard.press('Enter');await panel.waitFor({state:'hidden'});await focused(page,model);
      assert.match(await model.innerText(),/Synthetic Model/);
    }else{
      await page.keyboard.press('Enter');await panel.waitFor({state:'hidden'});
      const settingsDialog=page.getByRole('dialog',{name:l.settings,exact:true});
      await settingsDialog.waitFor();await button(settingsDialog,l.providers).waitFor();
      await click(button(settingsDialog,l.close));await settingsDialog.waitFor({state:'hidden'});
      await projectDialog.waitFor();
    }
    assert.deepEqual({writes,errors},{writes:[],errors:[]});
    console.log(locale+' model empty '+scenario+': shared action, actual Tab/ShiftTab/Enter, retry ownership or Configure opens providers without committing, native option behavior preserved');
  }finally{pending.resolve();await page.close();}
}
