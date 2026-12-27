import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair } from './ordinary-send-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', {name, exact:true});
const fixtures = {
  'guide.txt': {content:'Synthetic project guide', truncated:false},
  'long.md': {content:'P'.repeat(16000), truncated:true},
  'empty.txt': {content:'', truncated:false},
  'exact.txt': {content:'E'.repeat(16000), truncated:false},
};
const local = 'Synthetic browser-selected guide';

export async function exerciseAttachmentSourceDisclosure(browser, {url}, locale, {part='all'}={}) {
  const zh=locale==='zh-CN', width=zh?392:1280;
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:820},hasTouch:zh});
  const act=target=>zh?target.tap():target.click();
  const label=(name,ordinal,kind)=>name+' · #'+ordinal+' '+(kind==='project'?(zh?'项目文件':'Project file'):(zh?'本地文件':'Local file'));
  const repoLabel=label('guide.txt',1,'project'), browserLabel=label('guide.txt',2,'local');
  const removal=display=>button(page,(zh?'移除附件：':'Remove attachment: ')+display);
  const partial=zh?/预览节选/:/Partial preview/i;
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'synthetic/model'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const project=ProjectSchema.parse({id:'disclosure-project',name:'Fixture Project',repoPath:'/synthetic/disclosure',createdAt:23,updatedAt:23});
  const task={id:'disclosure-task',projectId:project.id,title:'Fixture task',model:'synthetic/model',status:'idle',archived:false,pinned:false,nodeCount:0,hasGraph:false,createdAt:26,updatedAt:26};
  const provider=ProviderConfigSchema.parse({id:'synthetic',name:'Fixture',enabled:true,endpoints:{chat:url+'/never-dispatch'},models:[{id:'model',displayName:'Fixture model',source:'manual',picked:true}]});
  let messages=[],revision=0,saved;
  const selections=[],draftReads=[],historyReads=[],sends=[],unexpected=[],errors=[];
  const taskPath='/api/tasks/'+task.id;
  const projectPath='/api/projects/'+project.id;
  const historyPath=ordinal=>taskPath+'/messages/'+saved.id+'/attachments/'+ordinal+'?expectedTaskCreatedAt='+task.createdAt;
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',()=>{});
  await page.route('**/api/**',route=>{
    const req=route.request(), target=new URL(req.url()), p=target.pathname;
    if(req.method()==='POST'&&p==='/api/workspace/picker'){
      const body=req.postDataJSON();selections.push(body);
      const file=body.relativePath;
      return Object.hasOwn(fixtures,file)?route.fulfill({json:{status:'selected',kind:'file',relativePath:file}}):route.fulfill({status:404,json:{}});
    }
    if(req.method()==='POST'&&p===taskPath+'/messages'){
      const body=req.postDataJSON();sends.push(body);
      const pair=syntheticOrdinaryPair(task.id,body,sends.length);
      saved=pair.userMessage;messages=[...messages,saved,pair.assistantMessage];revision+=2;
      return route.fulfill({json:{...pair,chatRevision:revision}});
    }
    if(req.method()!=='GET'){
      unexpected.push(req.method()+' '+p);return route.fulfill({status:409,json:{}});
    }
    if(p.endsWith('/file-content')){
      const file=target.searchParams.get('path');
      draftReads.push({path:p,file});
      return p===projectPath+'/file-content'&&Object.hasOwn(fixtures,file)
        ?route.fulfill({json:{path:file,...fixtures[file]}}):route.fulfill({status:404,json:{}});
    }
    if(p.includes('/attachments/')){
      historyReads.push(p+target.search);
      const ordinal=Number(p.slice(p.lastIndexOf('/')+1)), att=saved?.attachments[ordinal];
      return att?.source?.kind==='project-file'&&Object.hasOwn(fixtures,att.value)&&p+target.search===historyPath(ordinal)
        ?route.fulfill({json:{path:att.value,...fixtures[att.value]}}):route.fulfill({status:404,json:{}});
    }
    if(p===taskPath)return route.fulfill({json:{task,project,graph:null,runs:{},messages,chatRevision:revision}});
    if(p===taskPath+'/messages')return route.fulfill({json:{messages,revision}});
    if(p===projectPath||p==='/api/projects')return route.fulfill({json:p===projectPath?{project}:{projects:[project]}});
    if(p===projectPath+'/files')return route.fulfill({json:{files:Object.keys(fixtures)}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
    if(p==='/api/settings')return route.fulfill({json:{settings}});
    if(p==='/api/providers')return route.fulfill({json:{providers:[provider]}});
    if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
    if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
    return route.fulfill({status:404,json:{}});
  });
  const editor=page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const openTask=async()=>{
    const side=page.locator('#workbench-sidebar'),group=button(side,project.name), expand=button(page,zh?'展开侧边栏':'Expand sidebar');
    await group.or(expand).first().waitFor();if(await expand.isVisible())await act(expand);
    if(await group.getAttribute('aria-expanded')==='false')await act(group);
    await act(button(side,task.title));
    if(zh){const collapse=button(page,'收起侧边栏');if(await collapse.isVisible())await act(collapse);}
    await editor.waitFor();await button(page,'Fixture model').waitFor();
  };
  const selectProject=async(name)=>{
    await editor.fill('Synthetic attachment selection ');await editor.press('End');await editor.press('@');
    const list=page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true});
    await act(list.getByRole('option',{name,exact:true}));await list.waitFor({state:'hidden'});
  };
  const addLocal=async()=>{
    await act(button(page,zh?'添加素材或工具':'Add items'));
    const choice=page.waitForEvent('filechooser');
    await act(page.getByText(zh?'添加文件':'Add file',{exact:true}));
    await (await choice).setFiles({name:'guide.txt',mimeType:'text/plain',buffer:Buffer.from(local)});
  };
  const visibleAction=async(scope,name)=>{
    const target=button(scope,name);
    await target.waitFor({timeout:3500});
    assert.equal(await target.count(),1);
    assert((await target.innerText()).replace(/\s+/g,' ').includes(name),'source/ordinal is not visually present in button '+name);
    assert((await target.ariaSnapshot()).includes(name),'accessible action lacks source and ordinal '+name);
    return target;
  };
  const verifyPreview=async(scope, name, expected, truncated=false)=>{
    const opener=button(scope,name);
    await act(opener);
    const dialog=page.getByRole('dialog',{name,exact:true});
    await dialog.waitFor();
    const body=dialog.locator('pre');await body.waitFor();
    if(expected)assert.equal(await body.textContent(),expected);
    else assert.match(await body.textContent(),zh?/空/:/empty/i);
    const notice=dialog.getByText(partial);
    if(truncated){
      await notice.waitFor({timeout:3500});
      assert.match(await dialog.getByRole('status').textContent(),partial);
      assert((await dialog.ariaSnapshot()).match(partial),'excerpt disclosure missing from accessibility tree');
    }else{
      assert.equal(await notice.count(),0,'complete preview falsely marked partial');
      assert(!(await dialog.ariaSnapshot()).match(partial),'complete preview exposes false partial status to assistive technology');
    }
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await focused(page,opener);
  };
  try {
    await page.goto(url);await openTask();
    if(part!=='truncation'){
      // Two legitimate files with exactly the same visible basename, selected
      // from two distinct ordinary pickers. Inspect labels before reading bytes.
      await selectProject('guide.txt');await addLocal();
      const guideChips=page.getByRole('button',{name:/^(?:Remove attachment: guide\.txt|移除附件：guide\.txt)/});
      await page.waitForFunction(zh=>Array.from(document.querySelectorAll('button')).filter(b=>
        (b.getAttribute('aria-label')||'').startsWith((zh?'移除附件：':'Remove attachment: ')+'guide.txt')).length===2,zh);
      assert.equal(await guideChips.count(),2);
      await visibleAction(page,repoLabel);await visibleAction(page,browserLabel);
      assert.equal(await button(page,'guide.txt').count(),0);
      await removal(repoLabel).waitFor();await removal(browserLabel).waitFor();
      assert.deepEqual(draftReads,[]);
      // Removal must target the requested source, not accidental array order.
      await act(removal(browserLabel));await button(page,'guide.txt').waitFor();
      assert.equal(await button(page,browserLabel).count(),0);
      await verifyPreview(page,'guide.txt',fixtures['guide.txt'].content);
      await addLocal();await visibleAction(page,repoLabel);await visibleAction(page,browserLabel);
      await verifyPreview(page,browserLabel,local);
      await verifyPreview(page,repoLabel,fixtures['guide.txt'].content);
      assert.deepEqual(draftReads.map(r=>r.file),['guide.txt','guide.txt']);
    }
    if(part!=='labels'){
      // No filename-based inference: explicit server metadata controls whether
      // 16,000 returned characters are a prefix or a whole document.
      for(const name of ['long.md','empty.txt','exact.txt']){
        await selectProject(name);
        await verifyPreview(page,name,fixtures[name].content,fixtures[name].truncated);
      }
    }
    await act(button(page,zh?'发送':'Send'));await page.getByText('Synthetic acknowledgement',{exact:true}).waitFor();
    assert.equal(sends.length,1);assert.equal(sends[0].expectedTaskCreatedAt,task.createdAt);
    const references=sends[0].attachments;
    if(part!=='truncation'){
      assert.deepEqual(references.slice(0,2).map(a=>[a.label,a.source]),[
        ['guide.txt',{kind:'project-file',projectId:project.id,projectCreatedAt:project.createdAt}],
        ['guide.txt',{kind:'browser-text',sizeBytes:Buffer.byteLength(local),previewTruncated:false,contextTruncated:false}],
      ]);assert.equal(references[1].content,local);
    }
    const plan=part==='truncation'?['long.md','empty.txt','exact.txt']:part==='labels'?[]:['long.md','empty.txt','exact.txt'];
    assert.deepEqual(references.slice(part==='truncation'?0:2).map(a=>a.value),plan);
    await page.reload();await openTask();
    const recorded=page.locator('[data-chat-reading-anchor="'+saved.id+'"]');
    const draftReadCount=draftReads.length;
    if(part!=='truncation'){
      await visibleAction(recorded,repoLabel);await visibleAction(recorded,browserLabel);
      assert.equal(await button(recorded,'guide.txt').count(),0);
      await verifyPreview(recorded,browserLabel,local);assert.deepEqual(historyReads,[]);
      await verifyPreview(recorded,repoLabel,fixtures['guide.txt'].content);assert.deepEqual(historyReads,[historyPath(0)]);
    }
    if(part!=='labels'){
      for(const name of plan)await verifyPreview(recorded,name,fixtures[name].content,fixtures[name].truncated);
    }
    assert.deepEqual(historyReads,references.flatMap((a,i)=>a.source.kind==='project-file'?[historyPath(i)]:[]));
    assert.equal(draftReads.length,draftReadCount);
    assert(draftReads.every(r=>r.path===projectPath+'/file-content'&&Object.hasOwn(fixtures,r.file)));
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log(locale+' '+width+' attachment source disclosure: distinguish ordinal/source before preview, remove exact duplicate, read recorded ordinal; actual excerpt/empty/exact-boundary state and opener focus');
  }finally{await page.close();}
}
