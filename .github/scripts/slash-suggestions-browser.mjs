import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const property=(node,name)=>node.properties?.find(p=>p.name===name)?.value;

export async function exerciseSlashSuggestions(browser,{url},locale='en-US',{diagnose=false}={}){
  const zh=locale==='zh-CN';
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh,isMobile:zh});
  const raw=(await (await page.request.get(url+'/api/settings')).json()).settings;
  let settings={...raw,locale,canvas:{...raw.canvas,executionMode:'autopilot'},appearance:{...raw.appearance,startupBehavior:'new_task',reduceMotion:true}};
  const project={id:'qa-slash-project',name:'Synthetic slash project',repoPath:'/synthetic/slash',description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:1,updatedAt:1};
  const task={id:'qa-slash-task',title:'Synthetic slash task',projectId:project.id,model:'',status:'idle',archived:false,pinned:false,nodeCount:0,hasGraph:false,createdAt:2,updatedAt:2};
  const writes=[],unexpected=[],errors=[];
  let expected;
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>socket.onMessage(()=>{}));
  await page.route(u=>u.origin===url&&u.pathname.startsWith('/api/'),async route=>{
    const req=route.request(),p=new URL(req.url()).pathname,m=req.method();
    if(m==='PATCH'&&p==='/api/settings'&&expected&&req.postDataJSON()?.canvas?.executionMode===expected){
      const body=req.postDataJSON();writes.push(body.canvas.executionMode);expected=undefined;
      settings={...settings,canvas:{...settings.canvas,executionMode:body.canvas.executionMode}};
      return route.fulfill({json:{settings}});
    }
    if(m!=='GET'){unexpected.push([m,p,req.postDataJSON()]);return route.fulfill({status:409,json:{error:'Synthetic slash tests forbid unapproved writes'}});}
    if(p==='/api/settings')return route.fulfill({json:{settings}});
    if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
    if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph:null,messages:[],chatRevision:0,runs:{}}});
    if(p==='/api/tasks/'+task.id+'/messages')return route.fulfill({json:{messages:[],revision:0}});
    if(p==='/api/projects/'+project.id+'/files')return route.fulfill({json:{files:['alpha.md','beta.md']}});
    return route.continue();
  });
  const cdp=await page.context().newCDPSession(page);
  const listName=zh?'快捷指令':'Slash commands';
  const list=page.getByRole('listbox',{name:listName,exact:true});
  const plan='/plan '+(zh?'先审图再执行':'Plan first'),auto='/auto '+(zh?'自动执行':'Autopilot');
  const option=name=>list.getByRole('option',{name,exact:true});
  const ax=async locator=>{
    const selector=await locator.evaluate(el=>el.id?'[id='+JSON.stringify(el.id)+']':'textarea');
    const {root}=await cdp.send('DOM.getDocument');
    const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    assert(nodeId, 'AX target missing: '+selector);
    const {node:dom}=await cdp.send('DOM.describeNode',{nodeId});
    const {nodes:[node]}=await cdp.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false});
    return {node,backend:dom.backendNodeId};
  };
  const text=page.locator('textarea').last();
  const caret=()=>text.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]);
  const check=async name=>{
    await paint(page);
    await focused(page,text);
    if(diagnose){
      const {node}=await ax(text);
      const visual=await page.evaluate(()=>[...document.querySelectorAll('button')].filter(el=>el.textContent.trim().startsWith('/')&&el.classList.contains('bg-[var(--bg-active)]')).map(el=>el.textContent.trim()));
      console.log('BASELINE',locale,name,JSON.stringify({visual,role:node.role?.value,focused:property(node,'focused'),control:property(node,'controls'),active:property(node,'activedescendant'),caret:await caret()}));
      return;
    }
    await list.waitFor();
    const result=option(name);await result.waitFor();
    const resultId=await result.getAttribute('id'),listId=await list.getAttribute('id');
    assert(resultId&&listId);assert.equal(await text.getAttribute('aria-controls'),listId);
    assert.equal(await text.getAttribute('aria-activedescendant'),resultId);
    assert.equal(await text.getAttribute('aria-autocomplete'),'list');
    assert.equal(await result.getAttribute('aria-selected'),'true');assert.equal(await result.getAttribute('tabindex'),'-1');
    assert.equal(await list.getByRole('option',{selected:true}).count(),1);
    assert(await result.evaluate(el=>el.classList.contains('bg-[var(--bg-active)]')));
    const fieldAX=await ax(text),resultAX=await ax(result),listAX=await ax(list);
    assert.deepEqual([fieldAX.node.ignored,fieldAX.node.role?.value,property(fieldAX.node,'focused')?.value,property(fieldAX.node,'multiline')?.value],[false,'textbox',true,true]);
    assert(property(fieldAX.node,'controls')?.relatedNodes?.some(n=>n.backendDOMNodeId===listAX.backend),'Chromium AX controls is not the actual suggestion list');
    assert(property(fieldAX.node,'activedescendant')?.relatedNodes?.some(n=>n.backendDOMNodeId===resultAX.backend),'Chromium AX active descendant is not the actual option: '+JSON.stringify(fieldAX.node));
    assert.deepEqual([resultAX.node.ignored,resultAX.node.role?.value,resultAX.node.name?.value,property(resultAX.node,'selected')?.value],[false,'option',name,true]);
    assert.deepEqual([listAX.node.ignored,listAX.node.role?.value,listAX.node.name?.value],[false,'listbox',listName]);
    console.log('AX',locale,name,JSON.stringify({textRole:fieldAX.node.role.value,focused:true,multiline:true,list:listAX.backend,active:resultAX.backend,selected:true,caret:await caret()}));
  };
  const closed=async(value)=>{
    await list.waitFor({state:'hidden'});await focused(page,text);
    assert.equal(await text.inputValue(),value);
    for(const attr of ['aria-controls','aria-activedescendant','aria-autocomplete'])assert.equal(await text.getAttribute(attr),null,'Closed slash left '+attr);
    const {node}=await ax(text);assert.equal(node.role.value,'textbox');assert.equal(property(node,'multiline')?.value,true);
    assert.equal(property(node,'activedescendant'),undefined);assert.equal(property(node,'controls'),undefined);
  };
  const mode=async(next,action)=>{
    expected=next;
    const response=page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/settings'&&r.request().postDataJSON()?.canvas?.executionMode===next);
    void response.catch(()=>{});await action();assert((await response).ok());await closed('');
    assert.equal(expected,undefined);
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const sidebar=page.locator('#workbench-sidebar'), projectRow=btn(sidebar,project.name);
    const expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
    if(await expand.isVisible())await expand.click();
    await projectRow.waitFor();if(await projectRow.getAttribute('aria-expanded')==='false')await projectRow.click();
    const detail=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/'+task.id);
    void detail.catch(()=>{});await btn(sidebar,task.title).click();assert((await detail).ok());
    await text.waitFor();
    if(zh){const collapse=btn(page,'收起侧边栏');if(await collapse.isVisible())await collapse.click();}
    await text.press('/');await check(plan);
    assert.deepEqual((await caret()).slice(0,2),[1,1]);
    await text.press('ArrowDown');await check(auto);assert.deepEqual((await caret()).slice(0,2),[1,1]);
    await text.press('ArrowUp');await check(plan);
    assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
    if(diagnose){await text.press('Escape');assert.deepEqual(writes,[]);return;}

    // Native selection and edit gestures are not mistaken for unmodified palette keys.
    await text.press('Shift+ArrowLeft');assert.deepEqual((await caret()).slice(0,2),[0,1]);await check(plan);
    await text.press('End');await text.press('Shift+Enter');await closed('/\n');
    await text.fill('/');await check(plan);await text.press('ArrowDown');await check(auto);
    // A fresh query resets the keyboard candidate even if the former item still matches.
    await text.fill('/a');await check(plan);
    await text.fill('/');await check(plan);
    await text.fill('/no-actual-command');await closed('/no-actual-command');
    await text.fill('/');await check(plan);await text.press('Escape');await closed('');
    assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);

    // Actual Chromium IME preedit is not a command acknowledgement.
    await text.fill('/');await text.press('End');
    await cdp.send('Input.imeSetComposition',{text:zh?'先':'pl',selectionStart:zh?1:2,selectionEnd:zh?1:2});
    assert.equal(await text.inputValue(),zh?'/先':'/pl');
    await page.keyboard.press('Enter');await paint(page);
    assert((await text.inputValue()).startsWith(zh?'/先':'/pl'));
    assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
    await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
    await text.fill('/');await check(plan);
    await text.press('ArrowDown');await check(auto);await text.press('ArrowUp');await check(plan);
    await mode('plan_first',()=>text.press('Enter'));

    // A touch or pointer selects precisely the targeted option, not the last keyboard highlight.
    await text.fill('/');await check(plan);
    if(!zh){await option(auto).hover();await check(auto);await text.press('ArrowUp');await check(plan);}
    await mode('autopilot',()=>option(auto)[zh?'tap':'click']());
    await text.fill('/plan');await check(plan);
    await mode('plan_first',()=>text.press('Tab'));

    // @ already uses the shared single-line combobox. Its controlled list
    // must retain its independent active descendant, not a retired slash ID.
    await text.fill('Synthetic reference ');await text.press('End');await text.press('@');
    const queryName=zh?'搜索项目文件…':'Search repository files…';
    const query=page.getByRole('combobox',{name:queryName,exact:true});
    const files=page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true});
    const file=name=>files.getByRole('option',{name,exact:true});
    await file('alpha.md').waitFor();
    await expectComboboxOption(page,cdp,{input:query,list:files,result:file('alpha.md'),name:'alpha.md',queryName});
    assert.equal(await text.getAttribute('aria-activedescendant'),null);
    await query.press('ArrowDown');
    await expectComboboxOption(page,cdp,{input:query,list:files,result:file('beta.md'),name:'beta.md',queryName});
    await query.press('Escape');await files.waitFor({state:'hidden'});await closed('Synthetic reference ');
    assert.deepEqual(writes,['plan_first','autopilot','plan_first']);assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    console.log('Slash suggestions:',locale,'real AX and keyboard pointer/touch/IME; precisely three explicit mode writes, zero other mutations');
  }finally{await cdp.detach();await page.close();}
}
