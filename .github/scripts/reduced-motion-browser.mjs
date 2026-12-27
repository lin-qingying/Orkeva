import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const readCamera=page=>page.locator('.react-flow__viewport').evaluate(el=>{
  const m=new DOMMatrix(getComputedStyle(el).transform);return {x:m.e,y:m.f,zoom:m.a};
});
const same=(a,b)=>Math.abs(a.x-b.x)<.03&&Math.abs(a.y-b.y)<.03&&Math.abs(a.zoom-b.zoom)<.0001;
const near=(a,b)=>Math.abs(a-b)<.002;
const nodeConfig={model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000};

// Prove the isolated browser's native scrolling capability independently of
// the application. Emulating prefers-reduced-motion alone does not enable
// Chromium's native animator when the host disabled scroll animations.
async function assertNativeSmoothScroll(browser) {
  const probe = await browser.newPage({ reducedMotion: 'no-preference' });
  try {
    await probe.setContent('<div id="scroll" style="overflow:auto;width:240px;height:160px"><div style="height:1600px"></div><div id="end">End</div></div>');
    const evidence = await probe.evaluate(async () => {
      const scroll = document.querySelector('#scroll'), end = document.querySelector('#end');
      const before = scroll.scrollTop, max = scroll.scrollHeight - scroll.clientHeight;
      const mediaReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const frames = [before], started = performance.now();
      end.scrollIntoView({ behavior: 'smooth' });
      await new Promise(resolve => {
        function sample() {
          frames.push(scroll.scrollTop);
          if (performance.now() - started >= 1000) resolve();
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
      const after = frames.at(-1), intermediate = frames.filter(y => y > before + 2 && y < max - 2).length;
      return { mediaReduced, before, max, after, intermediate, frames: frames.length };
    });
    assert(!evidence.mediaReduced && evidence.max > 400 && evidence.before === 0 &&
      Math.abs(evidence.max - evidence.after) <= 3 && evidence.intermediate >= 3,
    'Native smooth scrolling unavailable in the isolated browser: ' + JSON.stringify(evidence));
    console.log('motion native capability', JSON.stringify(evidence));
  } finally { await probe.close(); }
}

export async function exerciseReducedMotion(browser,{url,projectRoot},locale,legacy=false){
  await assertNativeSmoothScroll(browser);
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh,reducedMotion:'no-preference'});
  const original=(await(await page.request.get(url+'/api/settings')).json()).settings;
  let settings={...original,locale,filePickerProvider:'orkeva',appearance:{...original.appearance,startupBehavior:'new_task',reduceMotion:false},
    canvas:{...original.canvas,autoFollowActive:false}};
  const now=Date.now(),project={id:'motion-project',name:'Synthetic motion project',repoPath:projectRoot,description:'',instructions:'',
    defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:2,createdAt:now,updatedAt:now};
  const task={id:'motion-task',title:'Synthetic motion task',projectId:project.id,model:'',status:'idle',nodeCount:2,hasGraph:true,
    archived:false,pinned:false,createdAt:now,updatedAt:now};
  const chatTask={...task,id:'motion-chat',title:'Synthetic motion chat',nodeCount:0,hasGraph:false};
  const messages=Array.from({length:24},(_,i)=>({id:'motion-msg-'+i,taskId:chatTask.id,role:i%2?'assistant':'user',
    eventKind:'message',content:'Synthetic scroll message '+i+'\n\n'+('Independent inert reading text. '.repeat(30)),
    attachments:[],toolSteps:[],actionCards:[],createdAt:now+i}));
  const nodes=[{id:'motion-a',title:'Synthetic source',position:{x:100,y:90}},{id:'motion-b',title:'Synthetic target',position:{x:720,y:280}}].map(n=>({
    ...n,type:'code',nodeKind:'process',status:'pending',prompt:'Never execute',config:nodeConfig,userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0}));
  const edge={id:'motion-edge',source:nodes[0].id,target:nodes[1].id,edgeKind:'context',payloadMode:'summary',enabled:true,tokenEstimate:0};
  const graph={id:'motion-graph',taskId:task.id,title:task.title,repoPath:projectRoot,rootGoal:'Never execute',status:'idle',nodes,edges:[edge],createdAt:now,updatedAt:now};
  const sockets=new Map(),writes=[],blocked=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.routeWebSocket('**/ws',socket=>{
    sockets.set(socket,null);socket.onMessage(raw=>{const event=JSON.parse(String(raw));if(event.type==='subscribe')sockets.set(socket,event.taskId);});
    socket.onClose(()=>sockets.delete(socket));
  });
  await page.route('**/api/**',route=>{
    const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
    if(method==='PATCH'&&path==='/api/settings'){
      const patch=req.postDataJSON();writes.push(patch);
      assert.deepEqual(Object.keys(patch),['appearance']);assert.deepEqual(Object.keys(patch.appearance),['reduceMotion']);
      assert.equal(typeof patch.appearance.reduceMotion,'boolean');
      settings={...settings,appearance:{...settings.appearance,...patch.appearance}};
      return route.fulfill({json:{settings}});
    }
    if(method!=='GET'){blocked.push([method,path]);return route.fulfill({status:409,json:{error:'Synthetic motion blocks execution'}});}
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[project]}});
    if(path==='/api/projects/'+project.id)return route.fulfill({json:{project}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[task,chatTask]}});
    if(path==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});
    if(path==='/api/tasks/'+chatTask.id)return route.fulfill({json:{task:chatTask,project,graph:null,messages,runs:{},chatRevision:0}});
    return route.continue();
  });
  await page.addInitScript(()=>{
    localStorage.setItem('orkeva.canvas.viewport.v1:motion-task',JSON.stringify({x:64,y:96,zoom:.65}));
  });
  const sidebar=page.locator('#workbench-sidebar');
  const zoomIn=button(page,zh?'放大':'Zoom in'),zoomOut=button(page,zh?'缩小':'Zoom out'),fit=button(page,zh?'适应视图':'Fit view');
  const edgeWrapper=page.getByTestId('rf__edge-motion-edge');
  const root=page.locator('html');
  const emit=event=>{
    assert([...sockets.values()].includes(task.id),'synthetic subscription never mounted');
    for(const [socket,target] of sockets)if(target===task.id)socket.send(JSON.stringify({taskId:task.id,graphId:graph.id,timestamp:Date.now(),...event}));
  };
  const appPreference=async value=>{
    if(!await sidebar.isVisible())await button(page,zh?'展开侧边栏':'Expand sidebar').click();
    await button(sidebar,zh?'设置':'Settings').click();
    const dialog=page.getByRole('dialog',{name:zh?'设置':'Settings',exact:true});
    const control=dialog.getByRole('switch',{name:zh?'减弱动画效果':'Reduce motion',exact:true});
    await control.waitFor();assert.equal(await control.getAttribute('aria-checked'),String(!value));
    const receipt=page.waitForResponse(r=>r.url()===url+'/api/settings'&&r.request().method()==='PATCH');
    await control.click();assert((await receipt).ok());
    await page.waitForFunction(({el,value})=>el.getAttribute('aria-checked')===String(value),{el:await control.elementHandle(),value});
    await button(dialog,zh?'关闭':'Close').click();await dialog.waitFor({state:'hidden'});
    if(zh&&await sidebar.isVisible())await button(page,zh?'收起侧边栏':'Collapse sidebar').click();
    await paint(page);
  };
  const expectPolicy=async value=>page.waitForFunction(value=>document.documentElement.dataset.reduceMotion===String(value),value);
  const sampleCamera=async (target,act,duration=550)=>{
    // Start on a genuine input event, not when Playwright returns from an action.
    const before=await readCamera(page);
    await page.evaluate(({el,duration})=>{
      window.qaMotionCamera=null;const take=()=>{
        const vp=document.querySelector('.react-flow__viewport');
        const m=new DOMMatrix(getComputedStyle(vp).transform);return {x:m.e,y:m.f,zoom:m.a};
      };
      const start=event=>{
        if(!event.isTrusted)return;
        const frames=[take()],begin=performance.now();
        function sample(){frames.push(take());if(performance.now()-begin>=duration)window.qaMotionCamera=frames;else requestAnimationFrame(sample);}
        requestAnimationFrame(sample);
      };
      if(el) el.addEventListener('pointerdown',start,{capture:true,once:true});
      else start({isTrusted:true});
    },{el:target?await target.elementHandle():null,duration});
    await act();await page.waitForFunction(()=>Array.isArray(window.qaMotionCamera));
    const frames=await page.evaluate(()=>window.qaMotionCamera);
    const after=frames.at(-1),intermediate=frames.filter(frame=>!same(frame,before)&&!same(frame,after));
    return {before,after,intermediate:intermediate.length,frames:frames.length};
  };
  const zoomStep=async (target,factor,reduced,tag)=>{
    const result=await sampleCamera(target,()=>zh?target.tap():target.click());
    assert(!same(result.before,result.after),tag+' zoom did not act');
    assert(near(result.after.zoom,Math.max(.25,Math.min(1.75,result.before.zoom*factor))),tag+' wrong zoom destination: '+JSON.stringify(result));
    console.log('motion camera',locale,tag,JSON.stringify(result));
    if(legacy&&reduced){assert(result.intermediate>=3,'baseline did not reproduce zoom animation');return;}
    assert(reduced?result.intermediate===0:result.intermediate>=3,tag+' ineffective motion policy');
  };
  const doubleZoom=async(reduced,tag)=>{
    const pane=page.locator('.react-flow__pane');
    const point=await pane.evaluate(el=>{
      const r=el.getBoundingClientRect();
      for(const dy of [.16,.25,.5,.7])for(const dx of [.15,.3,.5,.7,.85]){
        const x=r.x+r.width*dx,y=r.y+r.height*dy;
        if(document.elementFromPoint(x,y)===el)return {x,y};
      }
      return null;
    });
    assert(point,'double zoom needs a real empty canvas point');
    const result=await sampleCamera(pane,async()=>{
      if(zh){await page.touchscreen.tap(point.x,point.y);await page.touchscreen.tap(point.x,point.y);}
      else await page.mouse.dblclick(point.x,point.y);
    });
    assert(!same(result.before,result.after)&&near(result.after.zoom,Math.min(1.75,result.before.zoom*2)),JSON.stringify(result));
    assert(reduced?result.intermediate===0:result.intermediate>=3,tag+' double zoom policy: '+JSON.stringify(result));
    console.log('motion camera',locale,tag,JSON.stringify(result));
  };
  const follow=button(page,zh?'跟随活跃节点':'Follow active');
  const followTarget=async(node,reduced,tag)=>{
    const result=await sampleCamera(null,()=>emit({type:'node.state',nodeId:node.id,status:'running'}),720);
    assert(!same(result.before,result.after)&&near(result.before.zoom,result.after.zoom),tag+' follow active lost camera destination');
    assert(reduced?result.intermediate===0:result.intermediate>=3,tag+' follow active motion: '+JSON.stringify(result));
    console.log('motion camera',locale,tag,JSON.stringify(result));
  };
  const pulse=async(expectMoving,tag)=>{
    // Delay to prove the SVG's document timeline predates this pulse.
    emit({type:'edge.pulse',edgeId:edge.id,tokens:12,mode:'summary'});
    const moving=edgeWrapper.locator('animateMotion');
    const staticPulse=edgeWrapper.locator('[data-edge-pulse-feedback="static"]');
    if(expectMoving||legacy){
      await moving.first().waitFor({state:'attached'});
      const samples=await edgeWrapper.evaluate(async root=>{
        const am=root.querySelector('animateMotion'),circle=am?.parentElement;
        const path=root.querySelector('.react-flow__edge-path');
        const expectedPath=path?.getAttribute('d');
        const out=[],started=performance.now();
        await new Promise(resolve=>{
          function sample(){
            const matrix=circle?.getCTM(),parent=circle?.parentElement?.getCTM();
            let point=null;
            if(matrix&&parent){const relative=parent.inverse().multiply(matrix);point={x:relative.e,y:relative.f};}
            let start=null;try{start=am.getStartTime();}catch{}
            out.push({point,start,visible:circle&&getComputedStyle(circle).visibility});
            if(performance.now()-started>=750)resolve();else requestAnimationFrame(sample);
          }sample();
        });
        const length=path?.getTotalLength()??0;
        const pathSamples=Array.from({length:101},(_,i)=>{const p=path?.getPointAtLength(length*i/100);return {x:p.x,y:p.y};});
        return {out,expectedPath,pathSamples};
      });
      const active=samples.out.filter(s=>s.start!==null&&s.point&&s.visible==='visible');
      const positions=active.map(s=>s.point);
      const displacement=positions.length?Math.hypot(positions.at(-1).x-positions[0].x,positions.at(-1).y-positions[0].y):0;
      const deviation=positions.length?Math.max(...positions.map(p=>Math.min(...samples.pathSamples.map(q=>Math.hypot(p.x-q.x,p.y-q.y))))):null;
      console.log('motion pulse',locale,tag,JSON.stringify({active:active.length,displacement,deviation,first:positions[0],last:positions.at(-1),expectedPath:samples.expectedPath}));
      if(legacy){assert(active.length<3||displacement<10,'baseline unexpectedly moved late pulse');}
      else {assert(positions.length>=8&&displacement>20&&deviation<18,'late pulse did not travel actual edge curve');}
      await moving.first().waitFor({state:'detached'});
    }else{
      await staticPulse.waitFor();assert.equal(await moving.count(),0);
      const a=await staticPulse.evaluate(el=>({path:el.getAttribute('d'),transform:getComputedStyle(el).transform,animation:getComputedStyle(el).animationName}));
      await page.waitForTimeout(300);
      const b=await staticPulse.evaluate(el=>({path:el.getAttribute('d'),transform:getComputedStyle(el).transform,animation:getComputedStyle(el).animationName}));
      assert.deepEqual(a,b);assert.equal(b.animation,'none');assert.equal(await moving.count(),0);
      await staticPulse.waitFor({state:'detached'});
      console.log('motion pulse',locale,tag,'static edge feedback unchanged, zero animateMotion');
    }
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const row=button(sidebar,task.title);if(!await row.isVisible())await button(sidebar,project.name).click();
    await row.click();await page.getByTestId('rf__node-'+nodes[0].id).waitFor();await zoomIn.waitFor();
    if(zh)await button(page,zh?'收起侧边栏':'Collapse sidebar').click();
    await paint(page);await expectPolicy(false);
    // First pulse is deliberately late (after SVG timeline has elapsed).
    await page.waitForTimeout(1250);
    await pulse(true,'normal-late-1');
    if(legacy){await appPreference(true);await zoomStep(zoomIn,1.2,true,'app-reduced-red');await pulse(false,'app-reduced-red');return;}
    await pulse(true,'normal-late-2');await zoomStep(zoomIn,1.2,false,'normal-in');await zoomStep(zoomOut,1/1.2,false,'normal-out');
    await appPreference(true);await expectPolicy(true);
    await zoomStep(zoomIn,1.2,true,'app-reduced-in');await zoomStep(zoomOut,1/1.2,true,'app-reduced-out');
    const fitResult=await sampleCamera(fit,()=>fit.click());
    assert(!same(fitResult.before,fitResult.after)&&fitResult.intermediate===0,JSON.stringify(fitResult));
    await pulse(false,'app-reduced');await doubleZoom(true,'app-reduced-double');
    await page.emulateMedia({reducedMotion:'reduce'});await appPreference(false);await expectPolicy(true);
    await zoomStep(zoomOut,1/1.2,true,'os-reduced-out');await pulse(false,'os-reduced');
    await page.emulateMedia({reducedMotion:'no-preference'});await expectPolicy(false);
    await zoomStep(zoomIn,1.2,false,'restored-normal-in');await pulse(true,'restored-normal-pulse');
    await fit.click();await page.waitForTimeout(350);await doubleZoom(false,'restored-normal-double');
    await follow.click();
    await followTarget(nodes[1],false,'normal-follow');
    await page.emulateMedia({reducedMotion:'reduce'});await expectPolicy(true);
    await followTarget(nodes[0],true,'reduced-follow');
    await page.emulateMedia({reducedMotion:'no-preference'});await expectPolicy(false);
    const start=await readCamera(page);
    const paneWidth=await page.locator('.react-flow').evaluate(el=>({w:el.clientWidth,h:el.clientHeight}));
    const expected={x:paneWidth.w/2-(nodes[1].position.x+140)*start.zoom,
      y:paneWidth.h/2-(nodes[1].position.y+76)*start.zoom,zoom:start.zoom};
    emit({type:'node.state',nodeId:nodes[1].id,status:'running'});
    await page.waitForFunction(({start,expected})=>{
      const m=new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform);
      return Math.abs(m.e-start.x)>1&&Math.abs(m.e-expected.x)>1;
    },{start,expected});
    await page.emulateMedia({reducedMotion:'reduce'});await expectPolicy(true);await paint(page);
    assert(same(await readCamera(page),expected),'switching policy mid-camera failed to finish the exact current destination');
    if(!zh){
      await page.emulateMedia({reducedMotion:'no-preference'});await expectPolicy(false);
      const oldCamera=await readCamera(page);
      emit({type:'node.state',nodeId:nodes[0].id,status:'running'});
      await page.waitForFunction(start=>Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).e-start.x)>1,oldCamera);
      const minimap=page.locator('.react-flow__minimap');await minimap.waitFor();await minimap.hover();
      await page.mouse.wheel(0,120);
      await page.waitForFunction(z=>Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a-z)>.01,oldCamera.zoom);
      await paint(page);const userCamera=await readCamera(page);
      await page.emulateMedia({reducedMotion:'reduce'});await expectPolicy(true);await paint(page);
      assert(same(await readCamera(page),userCamera),'policy switch revived an old camera plan after real minimap navigation');
      console.log('motion camera',locale,'real minimap navigation supersedes earlier camera target',JSON.stringify(userCamera));
    }
    // The other programmatic navigation surface uses the exact same policy:
    // actual Chat Jump to bottom under OS reduce versus normal smooth travel.
    if(!await sidebar.isVisible())await button(page,zh?'展开侧边栏':'Expand sidebar').click();
    const chatRow=button(sidebar,chatTask.title);
    if(!await chatRow.isVisible())await button(sidebar,project.name).click();
    await chatRow.click();
    const lastMessage=page.getByText(/Synthetic scroll message 23/).first();
    await lastMessage.waitFor();
    if(zh&&await sidebar.isVisible())await button(page,zh?'收起侧边栏':'Collapse sidebar').click();
    const scroll=page.locator('[data-shortcut-scope="assistant"] .overflow-y-auto').filter({hasText:'Synthetic scroll message 0'});
    await scroll.waitFor();
    const jump=button(page,zh?'回到底部':'Jump to bottom');
    const readScroll=()=>scroll.evaluate(el=>({y:el.scrollTop,max:el.scrollHeight-el.clientHeight}));
    await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=3,await scroll.elementHandle());
    const jumpStep=async(reduced,tag)=>{
      await scroll.hover({position:{x:30,y:60}});await page.mouse.wheel(0,-1600);
      await jump.waitFor();await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop>400,await scroll.elementHandle());
      // Wait for the direct user wheel to settle before starting the new jump.
      await scroll.evaluate(el=>new Promise(resolve=>{let y=el.scrollTop,still=0;function sample(){const current=el.scrollTop;
        still=current===y?still+1:0;y=current;if(still>=5)resolve();else requestAnimationFrame(sample);}requestAnimationFrame(sample);}));
      const before=await readScroll();
      await page.evaluate(({pane,control})=>{
        window.qaMotionScroll=null;
        control.addEventListener('pointerdown',event=>{
          if(!event.isTrusted)return;const frames=[pane.scrollTop],begin=performance.now();
          function sample(){frames.push(pane.scrollTop);if(performance.now()-begin>=1000)window.qaMotionScroll=frames;else requestAnimationFrame(sample);}
          requestAnimationFrame(sample);
        },{once:true,capture:true});
      },{pane:await scroll.elementHandle(),control:await jump.elementHandle()});
      if(zh)await jump.tap();else await jump.click();
      await page.waitForFunction(()=>Array.isArray(window.qaMotionScroll));
      const frames=await page.evaluate(()=>window.qaMotionScroll),after=await readScroll();
      const intermediate=frames.filter(y=>Math.abs(y-before.y)>2&&Math.abs(y-after.y)>2).length;
      assert(Math.abs(after.max-after.y)<=3&&after.y-before.y>400,'Jump to bottom failed: '+JSON.stringify({before,after}));
      assert(reduced?intermediate===0:intermediate>=3,tag+' chat scroll motion policy: '+JSON.stringify({before,after,intermediate}));
      console.log('motion chat scroll',locale,tag,JSON.stringify({before,after,intermediate}));
    };
    await jumpStep(true,'system-reduced-jump');
    await page.emulateMedia({reducedMotion:'no-preference'});await expectPolicy(false);
    await jumpStep(false,'normal-jump');
    await scroll.hover({position:{x:30,y:60}});await page.mouse.wheel(0,-1600);
    await jump.waitFor();await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop>400,await scroll.elementHandle());
    await scroll.evaluate(el=>new Promise(resolve=>{let y=el.scrollTop,still=0;function sample(){const current=el.scrollTop;
      still=current===y?still+1:0;y=current;if(still>=5)resolve();else requestAnimationFrame(sample);}requestAnimationFrame(sample);}));
    const jumpStart=await readScroll();
    if(zh)await jump.tap();else await jump.click();
    await page.waitForFunction(({el,start})=>el.scrollTop>start.y+4&&el.scrollTop<start.max-10,
      {el:await scroll.elementHandle(),start:jumpStart});
    await page.emulateMedia({reducedMotion:'reduce'});await expectPolicy(true);await paint(page);
    const jumpEnd=await readScroll();
    assert(Math.abs(jumpEnd.max-jumpEnd.y)<=3,'mid-scroll policy switch did not finish owned Chat jump: '+JSON.stringify({jumpStart,jumpEnd}));
    console.log('motion chat scroll',locale,'mid-flight preference snapped exact owned destination',JSON.stringify(jumpEnd));
    // A reader can deliberately move up during a normal jump. A later OS
    // preference change must not reassert the retired bottom destination.
    await page.emulateMedia({reducedMotion:'no-preference'});await expectPolicy(false);
    await scroll.hover({position:{x:30,y:60}});await page.mouse.wheel(0,-1600);
    await jump.waitFor();await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop>400,await scroll.elementHandle());
    const userStart=await readScroll();
    if(zh)await jump.tap();else await jump.click();
    await page.waitForFunction(({el,start})=>el.scrollTop>start.y+4&&el.scrollTop<start.max-10,
      {el:await scroll.elementHandle(),start:userStart});
    await scroll.hover({position:{x:30,y:60}});await page.mouse.wheel(0,-1100);
    await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop>400,await scroll.elementHandle());
    await scroll.evaluate(el=>new Promise(resolve=>{let y=el.scrollTop,still=0;function sample(){const current=el.scrollTop;
      still=current===y?still+1:0;y=current;if(still>=5)resolve();else requestAnimationFrame(sample);}requestAnimationFrame(sample);}));
    const reading=await readScroll();
    await page.emulateMedia({reducedMotion:'reduce'});await expectPolicy(true);await paint(page);
    const retained=await readScroll();
    assert(Math.abs(retained.y-reading.y)<=2&&retained.max-retained.y>400,'reduce policy stole a newer real reader scroll');
    console.log('motion chat scroll',locale,'user interrupted normal jump; reading position retained',JSON.stringify(retained));
    assert.deepEqual(writes,[{appearance:{reduceMotion:true}},{appearance:{reduceMotion:false}}]);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
    console.log('GREEN reduced motion',locale,'actual app/OS OR policy, same target immediate zoom/fit, normal interpolation and late independent edge pulses');
  }finally{await page.close();}
}
