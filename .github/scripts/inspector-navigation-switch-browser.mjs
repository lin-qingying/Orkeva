import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const metrics=control=>control.evaluate(el=>{
  const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
  const samples=[.15,.5,.85].flatMap(dy=>[.15,.5,.85].map(dx=>el.contains(document.elementFromPoint(r.x+r.width*dx,r.y+r.height*dy))));
  const cs=getComputedStyle(el);
  return{rect:[r.left,r.top,r.right,r.bottom],x,y,w:r.width,h:r.height,hits:samples.filter(Boolean).length,hit:samples[4],
    viewport:[innerWidth,innerHeight],position:cs.position,visibility:cs.visibility,inert:el.inert,ariaHidden:el.getAttribute('aria-hidden'),
    hitTarget:document.elementFromPoint(x,y)?.closest('button')?.getAttribute('aria-label')??document.elementFromPoint(x,y)?.outerHTML.slice(0,100)};
});
const bounded=m=>m.rect[0]>=-1&&m.rect[1]>=-1&&m.rect[2]<=m.viewport[0]+1&&m.rect[3]<=m.viewport[1]+1;
const sameDOM=(loc,handle)=>loc.evaluate((el,original)=>el===original&&el.isConnected,handle);

export async function exerciseInspectorNavigationSwitch(browser,{url,projectRoot='/tmp'},{legacy=false,output,cases,dirty=true}={}){
  if(output)await mkdir(output,{recursive:true});
  const defaults=[
    ['en-US',1280,760,'desktop'],['en-US',392,820,'mouse'],['en-US',392,760,'keyboard'],
    ['zh-CN',392,820,'touch'],['zh-CN',392,430,'touch'],['en-US',720,350,'short-wide'],
  ];
  for(const [locale,width,height,mode] of cases??(legacy?[['en-US',392,820,'mouse'],['zh-CN',392,430,'touch']]:defaults)){
    const zh=locale==='zh-CN',touch=mode==='touch'||mode==='short-wide',wide=mode==='desktop'||mode==='short-wide';
    const label=[locale,width+'x'+height,mode].join('-');
    const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height},hasTouch:touch,reducedMotion:'reduce',deviceScaleFactor:1});
    const now=Date.now(),writes=[],unexpected=[],reads=[],errors=[];
    let explicitTitleCommit=false;
    const authoredTitle='Synthetic pending title retained';
    page.on('pageerror',error=>errors.push(error.message));
    const {settings}=await(await page.request.get(url+'/api/settings')).json();
    const project={id:'nav-p',name:'Synthetic Navigation project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',
      taskCount:2,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now+100};
    // More than one page of real project rows makes the Sidebar's own
    // scroll offset observable, without generating any tasks or real data.
    const fillers=Array.from({length:24},(_,i)=>({...project,id:'nav-filler-'+i,name:'Synthetic project '+String(i+1).padStart(2,'0'),
      taskCount:0,updatedAt:now-i-1}));
    const shared={type:'code',nodeKind:'process',status:'pending',userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,
      prompt:'Synthetic selection proof line\nAnother synthetic prompt line\nThird synthetic prompt line\nFourth synthetic prompt line',
      config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}};
    const nodes=(suffix)=>[{...shared,id:'nav-source',title:'Source '+suffix,position:{x:0,y:100}},...(mode==='short-wide'?[]:[{...shared,id:'nav-target',title:'Destination '+suffix,position:{x:800,y:100}}])];
    const details=['A','B'].map((suffix,i)=>{
      const task={id:'nav-task-'+suffix,projectId:project.id,title:'Synthetic Navigation '+suffix,status:'idle',archived:false,pinned:false,model:'',
        nodeCount:nodes(suffix).length,hasGraph:true,createdAt:now+i,updatedAt:now+2-i};
      return {task,project,graph:{id:task.id+'-graph',taskId:task.id,title:task.title,rootGoal:'Never execute',repoPath:projectRoot,
        status:'idle',createdAt:now+i,updatedAt:now+i,nodes:nodes(suffix),edges:mode==='short-wide'?[]:[{id:'nav-edge',source:'nav-source',target:'nav-target',
          edgeKind:'context',payloadMode:'summary',tokenEstimate:0,enabled:true}]},messages:[],runs:{},chatRevision:0};
    });
    await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
    await page.route('**/api/**',route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(req.method()!=='GET'){
        const body=req.postDataJSON();writes.push([req.method(),p,body]);
        if(explicitTitleCommit&&writes.length===1&&req.method()==='PATCH'&&p==='/api/tasks/nav-task-A/nodes/nav-source'){
          assert.deepEqual(body,{title:authoredTitle});
          const item=details[0].graph.nodes[0];item.title=authoredTitle;
          return route.fulfill({json:{node:item}});
        }
        unexpected.push([req.method(),p,body]);
        return route.fulfill({status:409,json:{error:'Navigation fixture prohibits unexpected mutations'}});
      }
      if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}});
      if(p==='/api/projects')return route.fulfill({json:{projects:[project,...fillers]}});
      if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:details.map(d=>d.task)}});
      const detail=details.find(d=>p==='/api/tasks/'+d.task.id);
      if(detail){reads.push(detail.task.id);return route.fulfill({json:detail});}
      if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      return route.fulfill({status:404,json:{}});
    });
    const sidebar=page.locator('#workbench-sidebar'),nav=sidebar.locator('#workbench-sidebar-navigation');
    const showName=zh?'显示任务导航':'Show task navigation',returnName=zh?'返回详情':'Return to details';
    const show=button(sidebar,showName),back=button(sidebar,returnName);
    const nd=page.locator('[data-node-inspector-region]'),ed=page.locator('[data-edge-inspector-region]');
    const namedNode=page.getByRole('region',{name:zh?'节点详情':'Node details',exact:true});
    const namedEdge=page.getByRole('region',{name:zh?'连线详情':'Connection details',exact:true});
    const taskA=button(sidebar,details[0].task.title),taskB=button(sidebar,details[1].task.title);
    const node=page.getByTestId('rf__node-nav-source'),edge=page.getByTestId('rf__edge-nav-edge');
    const keyName=zh?'设置':'Settings',collapse=button(sidebar,zh?'收起侧边栏':'Collapse sidebar');
    const settingsButton=button(sidebar,keyName),fit=button(page,zh?'适应视图':'Fit view');
    const capture=async(stage)=>{if(output)await page.screenshot({path:output+'/'+label+'-'+stage+'.png'});};
    const press=async(control)=>{
      await control.waitFor();await paint(page);const m=await metrics(control);
      assert(m.hit&&bounded(m),label+' actual pointer target unreachable '+JSON.stringify(m));
      if(touch)await page.touchscreen.tap(m.x,m.y);else await page.mouse.click(m.x,m.y);
      return m;
    };
    const tabTo=async target=>{
      for(let i=0;i<110;i++){
        if(await target.evaluate(el=>document.activeElement===el))return;
        await page.keyboard.press('Tab');
      }
      assert.fail(label+' real Tab traversal did not reach '+await target.getAttribute('aria-label'));
    };
    const keyboardActivate=async target=>{
      await tabTo(target);assert((await metrics(target)).hit);await page.keyboard.press('Enter');
    };
    const activate=mode==='keyboard'?keyboardActivate:press;
    const fitView=async()=>{await press(fit);await page.waitForTimeout(350);await paint(page);};
    const openNode=async()=>{
      await node.waitFor();
      const p=await node.evaluate(el=>{
        const r=el.getBoundingClientRect();
        for(const dy of [.5,.3,.7])for(const dx of [.5,.25,.75]){
          const x=r.x+r.width*dx,y=r.y+r.height*dy;
          if(el.contains(document.elementFromPoint(x,y)))return{x,y};
        }
        return null;
      });
      assert(p,'fixture node must be reachable without any locator auto-scroll');
      if(touch)await page.touchscreen.tap(p.x,p.y);else await page.mouse.click(p.x,p.y);
      await namedNode.waitFor();await paint(page);
    };
    const checkToggle=async(control,expectedName,expanded)=>{
      await control.waitFor();const m=await metrics(control);
      assert(bounded(m)&&m.hit,label+' task-navigation entry not reachable in first screen '+JSON.stringify(m));
      if(touch)assert(m.h>=31.5&&m.w>=31.5,'touch entry too small '+JSON.stringify(m));
      assert.equal(await control.getAttribute('aria-expanded'),String(expanded));
      assert.equal(await control.getAttribute('aria-controls'),'workbench-sidebar-navigation');
      assert.equal(await control.getAttribute('aria-label'),expectedName);
      assert.equal(await control.count(),1);
      assert(await control.evaluate(el=>el.classList.contains('orkeva-action-button')),'switch bypasses shared ActionButton');
      const ax=await sidebar.ariaSnapshot();
      assert(ax.includes(expectedName),'navigation switch absent from AX');
      assert(ax.includes(expanded?'[expanded]':'button'),ax);
      return m;
    };
    const assertNav=async(visible)=>{
      assert.equal(await nav.evaluate(el=>el.inert),!visible);
      assert.equal(await nav.getAttribute('aria-hidden'),visible?null:'true');
      assert.equal(await nav.evaluate(el=>getComputedStyle(el).visibility),visible?'visible':'hidden');
      assert.equal(await taskB.count(),visible?1:0,'inert navigation must not retain actionable AX row');
    };
    const assertInspector=async(loc,named,visible)=>{
      assert.equal(await loc.evaluate(el=>el.inert),!visible);
      assert.equal(await loc.getAttribute('aria-hidden'),visible?null:'true');
      assert.equal(await loc.evaluate(el=>getComputedStyle(el).visibility),visible?'visible':'hidden');
      assert.equal(await named.count(),visible?1:0,'inactive inspector must leave AX');
    };
    const layout=()=>page.evaluate(()=>localStorage.getItem('orkeva.desktop.layout.v3'));
    const sidebarScroll=nav.locator('.overflow-y-auto').first();
    const scrolled=loc=>loc.evaluate(el=>({top:el.scrollTop,client:el.clientHeight,full:el.scrollHeight}));
    const wheel=async(loc,dy,outerPadding=false)=>{
      const m=await metrics(loc);assert(bounded(m),'scrollport not bounded');
      await page.mouse.move(outerPadding?m.rect[0]+5:m.x,m.y);await page.mouse.wheel(0,dy);
      await paint(page);
    };
    const scrollToTop=async()=>{
      const initial=await scrolled(sidebarScroll);
      if(initial.top>0){await wheel(sidebarScroll,-initial.full);await page.waitForFunction(el=>el.scrollTop<=1,await sidebarScroll.elementHandle());}
    };
    const markSelection=()=>node.evaluate(el=>el.classList.contains('selected'));
    try{
      await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByPlaceholder(zh?/^描述目标/:/^Describe your goal/).waitFor();
      const expand=button(page,zh?'展开侧边栏':'Expand sidebar');
      if(await expand.isVisible())await press(expand);
      if(!(await taskA.isVisible()))await press(button(sidebar,project.name));
      await press(taskA);await node.waitFor();await fitView();await openNode();
      assert(await markSelection());
      let initialLayout=await layout();
      const nodePanel=await nd.elementHandle();
      const rowRaw=sidebar.locator('button[data-row-navigation]').filter({hasText:details[1].task.title});
      const rowHit=await metrics(rowRaw);
      if(legacy){
        assert.equal(await show.count(),0,'baseline unexpectedly has a task navigation entry');
        assert.equal(rowHit.hit,false,'fixture did not actually reproduce obscured row on baseline');
        await capture('baseline-red');
        console.log(label,'BASELINE absent entry, task row occluded',JSON.stringify({rowHit,panel:await metrics(nd)}));
        continue;
      }
      if(wide){
        assert.equal(await show.count(),0);assert.equal(await back.count(),0);
        await assertNav(true);await assertInspector(nd,namedNode,true);
        const pm=await metrics(nd),sm=await metrics(sidebar);
        assert(pm.rect[0]>=sm.rect[2]-1,'wide viewport fallback must not overlap navigation');
        assert(rowHit.hit&&bounded(rowHit),'wide sidebar target must remain reachable');
        if(mode==='short-wide')assert.equal(pm.position,'fixed','short wide fixture must exercise viewport fallback rather than desktop anchor');
        await capture('wide-no-duplicate');
        console.log(label,'GREEN wide/short fallback left-safe, no redundant switch',JSON.stringify({panel:pm,sidebar:sm,row:rowHit}));
        continue;
      }
      const firstSwitch=await checkToggle(show,showName,false);
      assert((await show.textContent()).trim().includes(zh?'任务':'Tasks'),'entry not visibly labelled on normal-width open sidebar');
      await assertNav(false);await assertInspector(nd,namedNode,true);
      assert.equal(await taskB.count(),0);assert(await sidebar.isVisible());
      assert((await metrics(collapse)).hit&&(await metrics(settingsButton)).hit,'permanent shell controls covered by inspector');
      await capture('closed-navigation');
      // Enter the existing Config tab by actual pointer, then native Tab into
      // the prompt and select confirmed text with keyboard. No edit/PATCH.
      const config=namedNode.getByRole('tab',{name:zh?'设置':'Config',exact:true});
      await press(config);
      const prompt=namedNode.getByRole('textbox',{name:zh?'节点指令 (Prompt)':'Node prompt',exact:true});
      await tabTo(prompt);await page.keyboard.press('Home');await page.keyboard.press('Shift+ArrowRight');await page.keyboard.press('Shift+ArrowRight');await page.keyboard.press('Shift+ArrowRight');
      const selection=await prompt.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value]);
      assert.equal(selection[1]-selection[0],3);
      const promptDOM=await prompt.elementHandle();
      const panel=namedNode.getByRole('tabpanel'),panelDOM=await panel.elementHandle();
      const panelBefore=await scrolled(panel);
      assert(panelBefore.client>0&&panelBefore.full>panelBefore.client,'Config body must be a usable scrollport');
      if(panelBefore.top===0){await wheel(panel,90,true);await page.waitForFunction(el=>el.scrollTop>0,panelDOM);}
      // Finish keyboard navigation without changing the inspector scroll
      // snapshot by sampling the current offset immediately before activation.
      if(mode==='keyboard')await tabTo(show);
      const originalScroll=await scrolled(panel);
      const switchDOM=await show.elementHandle();
      if(mode==='keyboard')await page.keyboard.press('Enter');else await press(show);
      await back.waitFor();await paint(page);
      assert(await sameDOM(back,switchDOM),'toggle changed DOM identity on state change');
      await checkToggle(back,returnName,true);
      await assertNav(true);await assertInspector(nd,namedNode,false);assert(await sameDOM(nd,nodePanel));assert(await markSelection());
      assert((await metrics(taskB)).hit,'showing navigation did not uncover task row');
      assert((await metrics(settingsButton)).hit&&(await metrics(collapse)).hit);
      assert.equal(await layout(),initialLayout,'temporary navigation changed persisted layout preference');
      assert.deepEqual(await promptDOM.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value]),selection);
      assert.equal((await panelDOM.evaluate(el=>el.scrollTop)),originalScroll.top,'temporary hide altered inspector scroll offset');
      await focused(page,back);
      await wheel(sidebarScroll,100);
      await page.waitForFunction(el=>el.scrollTop>0,await sidebarScroll.elementHandle());
      const navScroll=(await scrolled(sidebarScroll)).top;
      assert(navScroll>0);
      await capture('navigation-visible');
      await activate(back);
      await show.waitFor();await paint(page);
      await assertNav(false);await assertInspector(nd,namedNode,true);
      assert(await sameDOM(nd,nodePanel));assert(await sameDOM(prompt,promptDOM));assert(await sameDOM(panel,panelDOM));
      assert(await markSelection());assert.deepEqual(await prompt.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value]),selection);
      assert.equal((await scrolled(panel)).top,originalScroll.top,'return lost inspector scroll');
      assert.equal((await scrolled(sidebarScroll)).top,navScroll,'return lost sidebar scroll');
      assert.equal(await layout(),initialLayout);
      await checkToggle(show,showName,false);await focused(page,show);await capture('returned-details');
      await activate(show);await back.waitFor();
      assert.equal((await scrolled(sidebarScroll)).top,navScroll,'reopening navigation reset its scroll');
      if(mode==='keyboard'){
        await tabTo(back);await page.keyboard.press('Space');
      }else await press(back);
      await show.waitFor();await assertInspector(nd,namedNode,true);
      assert.equal((await scrolled(panel)).top,originalScroll.top);
      if(dirty){
        // Permanent Collapse/Expand is a different action: user-explicit
        // Sidebar preference changes remain ordinary, and reopening must
        // honor the requested navigation immediately rather than making it
        // inert behind the inspector until another click.
        await press(collapse);
        await sidebar.waitFor({state:'hidden'});await namedNode.waitFor();
        assert(await sameDOM(nd,nodePanel)&&await markSelection());
        assert.equal(JSON.parse(await layout()).sidebarOpen,false);
        await press(expand);
        await sidebar.waitFor();await back.waitFor();
        // A real Collapse unmounts Sidebar, so its existing expansion state
        // may reset (unlike the temporary view switch). The visible project
        // tree must be reachable immediately without a second Show action.
        assert.equal(await nav.evaluate(el=>el.inert),false);
        await assertInspector(nd,namedNode,false);
        if(!(await taskB.isVisible()))await press(button(sidebar,project.name));
        await assertNav(true);
        assert((await metrics(taskB)).hit,'explicit Expand sidebar did not expose task navigation');
        assert.equal(JSON.parse(await layout()).sidebarOpen,true);
        await activate(back);await show.waitFor();await assertInspector(nd,namedNode,true);
        assert(await sameDOM(nd,nodePanel)&&await markSelection());
        initialLayout=await layout(); // this one explicit layout change is intentional
        await capture('explicit-sidebar-reopened');
      }
      // A temporary reveal is view-only, not an implicit title-field commit.
      // Real keyboard typing followed immediately by a pointer or touch switch
      // must retain the unsubmitted title and selection. A later deliberate
      // Enter still performs the ordinary one exact mocked node update.
      if(dirty&&mode!=='keyboard'){
        const title=namedNode.getByRole('textbox',{name:zh?'节点标题':'Node title',exact:true});
        await tabTo(title);
        await page.keyboard.press('Control+a');await page.keyboard.type(authoredTitle);
        await page.keyboard.press('Home');await page.keyboard.press('Shift+ArrowRight');await page.keyboard.press('Shift+ArrowRight');
        const titleDOM=await title.elementHandle(),titleRange=await title.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value]);
        assert.deepEqual(titleRange,[0,2,authoredTitle]);assert.equal(writes.length,0);
        await press(show);await back.waitFor();await paint(page);
        assert.equal(writes.length,0,'view-only navigation committed unsubmitted title');
        assert(await sameDOM(nd,nodePanel));assert.equal(await titleDOM.evaluate(el=>el.value),authoredTitle);
        await press(back);await show.waitFor();await paint(page);
        assert.equal(writes.length,0,'return to details committed unsubmitted title');
        assert(await sameDOM(title,titleDOM));assert.deepEqual(await title.evaluate(el=>[el.selectionStart,el.selectionEnd,el.value]),titleRange);
        await capture('dirty-title-retained');
        await press(title);
        explicitTitleCommit=true;
        const committed=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/tasks/nav-task-A/nodes/nav-source'&&res.request().method()==='PATCH');
        await page.keyboard.press('Enter');assert((await committed).ok());await paint(page);
        assert.deepEqual(writes,[['PATCH','/api/tasks/nav-task-A/nodes/nav-source',{title:authoredTitle}]]);
        assert.equal(await title.inputValue(),authoredTitle);
      }
      // A separate edge opening uses the same shell switch; a task visit from
      // the visible navigation retires this view, even if node/edge IDs recur.
      await press(button(namedNode,zh?'关闭节点详情':'Close node details'));
      await namedNode.waitFor({state:'hidden'});await fitView();
      await edge.evaluate(el=>el.focus({preventScroll:true}));await page.keyboard.press('Enter');await namedEdge.waitFor();
      await checkToggle(show,showName,false);
      const edgePanel=await ed.elementHandle();
      assert.match(await edge.getAttribute('class'),/\bselected\b/);
      await activate(show);await back.waitFor();
      await assertNav(true);await assertInspector(ed,namedEdge,false);assert(await sameDOM(ed,edgePanel));
      await activate(back);await namedEdge.waitFor();
      assert(await sameDOM(ed,edgePanel));assert.match(await edge.getAttribute('class'),/\bselected\b/);
      await activate(show);await back.waitFor();await scrollToTop();
      assert((await metrics(taskB)).hit,'visible task navigation must permit actual switch');
      await press(taskB);await node.getByText('Source B',{exact:true}).waitFor();
      await namedEdge.waitFor({state:'hidden'});
      assert.equal(await show.count(),0);assert.equal(await back.count(),0);
      await assertNav(true);assert.equal(await layout(),initialLayout);
      await fitView();await openNode();await checkToggle(show,showName,false);
      assert.equal(await back.count(),0,'new task inherited the previous navigation reveal');
      await assertNav(false);assert(await markSelection());
      await capture('new-task-own-details');
      console.log(label,'GREEN navigation/details exact identity selection, keyboard/coordinate input, scroll retained, no layout writes',JSON.stringify({firstSwitch,selection:selection.slice(0,2),originalScroll,navScroll,reads,writes}));
    }finally{
      const unexpectedWrites=unexpected;
      await page.close();
      assert.deepEqual(unexpectedWrites,[],'fixture dispatched unexpected mutation');
      assert.equal(writes.length,explicitTitleCommit?1:0);
      assert.deepEqual(errors,[]);
    }
  }
}
