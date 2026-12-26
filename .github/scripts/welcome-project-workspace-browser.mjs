import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));

export async function exerciseWelcomeProjectWorkspace(browser,{url,projectRoot},locale='en-US',{legacy=false}={}){
  const zh=locale==='zh-CN', page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh,isMobile:zh,deviceScaleFactor:1});
  const names=['Orchid','Maple'], projects=names.map(name=>ProjectSchema.parse({id:name.toLowerCase(),name,repoPath:projectRoot+'/'+name,createdAt:1,updatedAt:1}));
  const patch=(id,combo)=>({op:'bind',binding:{id,commandId:'toggleSidebar',scope:'global',combo,allowWhileTyping:true}});
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',appearance:{startupBehavior:'new_task',reduceMotion:true},keymap:{version:1,workspaces:projects.map((p,i)=>({workspaceId:p.id,patches:[patch('toggleSidebar',i?'F9':'F8'),patch('workspace.sequence',i?'Seq:F6>>F10':'Seq:F6>>F7')]}))}});
  const denied=[],errors=[],selections=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const req=route.request(),p=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(p==='/api/settings')return route.fulfill({json:{settings}});
      if(p==='/api/projects')return route.fulfill({json:{projects}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      const project=projects.find(pj=>p==='/api/projects/'+pj.id+'/files');
      if(project)return route.fulfill({json:{files:[project.id+'.md']}});
      return route.continue();
    }
    if(p==='/api/workspace/native-picker'&&req.method()==='POST'&&req.postDataJSON().action==='capability')
      return route.fulfill({json:{status:'capability',available:false,reason:'platform'}});
    if(p==='/api/workspace/picker'&&req.method()==='POST'){
      const body=req.postDataJSON();
      selections.push(body);
      const project=projects.find(pj=>pj.id===body.projectId);
      if(body.action==='select'&&project&&body.relativePath===project.id+'.md')
        return route.fulfill({json:{status:'selected',kind:'file',path:project.repoPath+'/'+body.relativePath,relativePath:body.relativePath}});
    }
    denied.push([req.method(),p,req.postData()]);return route.fulfill({status:409,json:{error:'Synthetic test forbids every mutation'}});
  });
  const sidebar=page.locator('#workbench-sidebar');
  const collapse=btn(sidebar,zh?'收起侧边栏':'Collapse sidebar');
  const expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
  const picker=btn(page,zh?'选择项目':'Select project');
  const draft=page.getByPlaceholder(zh?/^描述目标/:/^Describe your goal/);
  const add=btn(page,zh?'添加素材或工具':'Add items');
  const attachment=name=>btn(page,(zh?'移除附件：':'Remove attachment: ')+name);
  const choose=async name=>{
    await picker.click();
    const dialog=page.getByRole('dialog',{name:zh?'选择项目':'Select project',exact:true});
    await dialog.getByRole('option',{name,exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    assert((await picker.innerText()).includes(name));
    await paint(page);
  };
  const checkShortcut=async(key,shown=collapse)=>{
    await paint(page);
    assert.equal(await shown.getAttribute('aria-keyshortcuts'),key);
    assert((await shown.getAttribute('data-tooltip-content')).includes(key));
  };
  try{
    await page.goto(url);await draft.waitFor();
    const orchidRow=btn(sidebar,(zh?'新建任务':'New task')+' · Orchid');
    if(!zh)await btn(sidebar,'Orchid').hover();
    await orchidRow.click();
    await paint(page);
    assert((await picker.innerText()).includes('Orchid'));
    await checkShortcut('F8');
    // Preserve the actual editor/draft lease with browser-granted bytes and a
    // reference tied to Orchid (only that reference must be pruned on change).
    await draft.fill('A real unsent draft ');
    await add.click();
    const chooser=page.waitForEvent('filechooser');
    await page.getByText(zh?'添加文件':'Add file',{exact:true}).click();
    await(await chooser).setFiles({name:'retained.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic file')});
    await attachment('retained.txt').waitFor();
    await draft.press('End');await draft.press('@');
    await page.getByRole('option',{name:'orchid.md',exact:true}).click();
    await attachment('orchid.md').waitFor();
    await draft.fill('A real unsent draft');
    const element=await draft.elementHandle();
    await draft.press('Home');await draft.press('Shift+ArrowRight');
    const selection=await draft.evaluate(el=>[el.selectionStart,el.selectionEnd]);
    await choose('Maple');
    assert(await element.evaluate(el=>el.isConnected),'project selection destroyed the editor');
    assert.equal(await draft.inputValue(),'A real unsent draft');
    assert.deepEqual(await draft.evaluate(el=>[el.selectionStart,el.selectionEnd]),selection);
    await attachment('retained.txt').waitFor();
    await attachment('orchid.md').waitFor({state:'hidden'});
    assert.deepEqual(selections.map(x=>x.projectId),['orchid']);
    if(legacy){
      const aria=await collapse.getAttribute('aria-keyshortcuts'),tooltip=await collapse.getAttribute('data-tooltip-content');
      await page.keyboard.press('F9');await paint(page);
      const stillOpen=await sidebar.isVisible();
      await page.keyboard.press('F8');await expand.waitFor();
      assert(aria==='F8'&&tooltip.includes('F8')&&stillOpen, 'baseline no longer reproduces old workspace');
      console.log('WELCOME WORKSPACE RED',locale,{aria,tooltip,stillOpen,oldF8Hid:true,denied,errors});
      return;
    }
    await checkShortcut('F9');
    await page.keyboard.press('F8');await paint(page);assert(await sidebar.isVisible());
    await page.keyboard.press('F9');await expand.waitFor();await checkShortcut('F9',expand);
    await page.keyboard.press('F9');await collapse.waitFor();
    // In Maple, old Orchid sequence must be inert; its new chord works.
    await page.keyboard.press('F6');await page.keyboard.press('F7');await paint(page);assert(await collapse.isVisible());
    await page.keyboard.press('F6');await page.keyboard.press('F10');await expand.waitFor();
    await page.keyboard.press('F9');await collapse.waitFor();
    await page.keyboard.press('F6');await choose('Orchid');
    await checkShortcut('F8');
    await page.keyboard.press('F7');await paint(page);assert(await collapse.isVisible(),'stale pending sequence crossed workspace change');
    await page.keyboard.press('F6');await page.keyboard.press('F7');await expand.waitFor();
    await page.keyboard.press('F8');await collapse.waitFor();
    assert.equal(await draft.inputValue(),'A real unsent draft');await attachment('retained.txt').waitFor();
    await choose('Maple');
    await btn(page,zh?'设置':'Settings').click();
    await btn(page,zh?'快捷键':'Keybindings').click();
    await btn(page,zh?'更多快捷键操作':'More shortcut actions').click();
    const workspaceChoice = page.getByRole('menuitemradio',{name:zh?'编辑范围：工作区':'Edit in Workspace',exact:true});
    await workspaceChoice.click();
    await page.getByText(zh?'编辑范围：Maple':'Edit in Maple',{exact:true}).waitFor();
    const query = page.getByRole('textbox',{name:zh?'按命令、快捷键、作用域、条件或来源搜索':'Search by command, shortcut, scope, condition or source',exact:true});
    await query.fill('F9');
    await page.locator('[data-keymap-command="toggleSidebar"]').waitFor();
    assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    console.log('WELCOME WORKSPACE GREEN',locale,{selections:selections.length,denied,errors});
  }finally{await page.close();}
}
