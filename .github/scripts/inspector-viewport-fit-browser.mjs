import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (root, name) => root.getByRole('button', { name, exact:true });
const paint = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const inspect = control => control.evaluate(el => {
  const r=el.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
  const hit=document.elementFromPoint(x,y);
  return { x,y,w:r.width,h:r.height,hit:el.contains(hit), bounds:[r.left,r.top,r.right,r.bottom],
    position:getComputedStyle(el).position,viewport:[innerWidth,innerHeight],hitName:hit?.outerHTML.slice(0,100) };
});
const inViewport = info => info.bounds[0]>=-1 && info.bounds[1]>=-1 &&
  info.bounds[2]<=info.viewport[0]+1 && info.bounds[3]<=info.viewport[1]+1;

export async function exerciseInspectorViewportFit(browser,{url,projectRoot='/tmp'},{legacy=false,output, cases}={}){
  if(output)await mkdir(output,{recursive:true});
  for(const [locale,width,height,assistant] of cases ?? [
    ['en-US',1280,760,false],['en-US',392,760,false],['zh-CN',392,760,false],
    ['zh-CN',1280,760,false],['en-US',720,390,false],['zh-CN',392,430,false],['zh-CN',392,760,true],
  ]){
    const zh=locale==='zh-CN',touch=width<500, label=locale+'-'+width+'x'+height+(assistant?'-assistant':'');
    const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height},hasTouch:touch});
    const errors=[],writes=[],now=Date.now();page.on('pageerror',e=>errors.push(e.message));
    const {settings}=await(await page.request.get(url+'/api/settings')).json();
    const project={id:'fit-project',name:'Synthetic viewport project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',taskCount:1,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now};
    const shared={type:'code',nodeKind:'process',status:'pending',userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic viewport graph',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}};
    const nodes=[{...shared,id:'fit-source',title:'Source node',position:{x:0,y:100}},{...shared,id:'fit-target',title:'Target node',position:{x:800,y:100}}];
    const task={id:'fit-task',projectId:project.id,title:'Synthetic viewport task',status:'idle',archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true,createdAt:now,updatedAt:now};
    let edge={id:'fit-edge',source:nodes[0].id,target:nodes[1].id,edgeKind:'context',payloadMode:'summary',tokenEstimate:0,enabled:true};
    const graph=()=>({id:'fit-graph',taskId:task.id,title:task.title,rootGoal:'Never execute',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,nodes,edges:[edge]});
    await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
    await page.route('**/api/**',route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(req.method()==='PATCH'&&p==='/api/tasks/'+task.id+'/edges/'+edge.id){
        const patch=req.postDataJSON();writes.push(patch);edge={...edge,...patch};return route.fulfill({json:{edge}});
      }
      if(req.method()!=='GET'){writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'Blocked synthetic write'}});}
      if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}});
      if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
      if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
      if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph:graph(),messages:[],runs:{},chatRevision:0}});
      return route.fulfill({status:404,json:{}});
    });
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const sidebar=page.locator('#workbench-sidebar'),canvas=page.getByRole('region',{name:zh?'画布':'Canvas',exact:true});
    const nd=page.getByRole('region',{name:zh?'节点详情':'Node details',exact:true});
    const ed=page.getByRole('region',{name:zh?'连线详情':'Connection details',exact:true});
    const capture=async(name)=>{if(output)await page.screenshot({path:output+'/'+label+'-'+name+'.png'});};
    const press=async(control)=>{
      await control.waitFor();await paint(page);const info=await inspect(control);
      assert(info.hit&&inViewport(info),label+' target cannot be reached: '+JSON.stringify(info));
      if(touch)await page.touchscreen.tap(info.x,info.y);else await page.mouse.click(info.x,info.y);
      return info;
    };
    const fit=button(page,zh?'适应视图':'Fit view');
    async function fitView(){await press(fit);await page.waitForTimeout(350);await paint(page);}
    async function openNode(){
      const node=page.getByTestId('rf__node-'+nodes[0].id);
      const point=await node.evaluate(el=>{
        const r=el.getBoundingClientRect();
        for(const dy of [.5,.3,.7])for(const dx of [.5,.25,.75]){
          const x=r.x+r.width*dx,y=r.y+r.height*dy;
          if(el.contains(document.elementFromPoint(x,y)))return{x,y};
        }
        return null;
      });
      assert(point,'Synthetic node must have a visible point');
      if(touch)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
      await nd.waitFor();await paint(page);
    }
    try{
      await page.getByPlaceholder(zh?/^描述目标/:/^Describe your goal/).waitFor();
      const expand=button(page,zh?'展开侧边栏':'Expand sidebar');
      if(await expand.isVisible())await press(expand);
      const row=button(sidebar,task.title);
      if(!(await row.isVisible()))await press(button(sidebar,project.name));
      await press(row);
      for(const n of nodes)await page.getByTestId('rf__node-'+n.id).waitFor();
      assert(await sidebar.isVisible(),'sidebar must remain open for test');
      await fitView();await openNode();
      const dock=button(nd,zh?'固定节点详情':'Dock node details'),expandDetails=button(nd,zh?'放大查看完整内容':'Expand focus view'),close=button(nd,zh?'关闭节点详情':'Close node details');
      const nodeControls=await Promise.all([dock,expandDetails,close].map(inspect));
      const nodeRegion=await inspect(nd);
      console.log(label,'node',JSON.stringify({nodeRegion,nodeControls}));await capture('node');
      if(legacy&&width===392&&!assistant){
        assert(nodeControls.every(c=>!c.hit),'Exact R56 must show unreachable node controls');
        // Escape is a keyboard dismissal, not a fake locator click.
        await page.keyboard.press('Escape');await nd.waitFor({state:'hidden'});
      } else {
        assert(inViewport(nodeRegion)&&nodeControls.every(c=>c.hit&&inViewport(c)));
        if(width===1280)assert.equal(nodeRegion.position,'absolute');
        const oldNode=await nd.elementHandle();
        const configTab=nd.getByRole('tab',{name:zh?'设置':'Config',exact:true});
        await press(configTab);
        const configPanel=nd.getByRole('tabpanel');
        const contentSize=await configPanel.evaluate(el=>[el.clientHeight,el.scrollHeight]);
        assert(contentSize[0]>0,'inspector has no usable content area');
        if(contentSize[1]>contentSize[0]){
          await configPanel.evaluate(el=>el.focus({preventScroll:true}));
          await page.keyboard.press('PageDown');
          await page.waitForFunction(el=>el.scrollTop>0,await configPanel.elementHandle());
          assert((await inspect(close)).hit,'scrolling node content covers header');
          await capture('config-scrolled');
        }
        await press(nd.getByRole('tab',{name:zh?'代码变更':'Changes',exact:true}));
        await press(dock);await paint(page);
        assert.equal(await dock.getAttribute('aria-pressed'),'true');
        assert(await nd.evaluate((el,old)=>el===old,oldNode),'Dock remounted the inspector');
        await capture('dock');if(width===392){
          const settings=button(sidebar,zh?'设置':'Settings');
          assert((await inspect(settings)).hit,'dock covers bottom navigation');
          assert((await inspect(button(sidebar,zh?'收起侧边栏':'Collapse sidebar'))).hit,'dock covers sidebar navigation');
        }
        await press(dock);assert.equal(await dock.getAttribute('aria-pressed'),'false');
        await press(expandDetails);
        const expanded=page.getByRole('dialog',{name:zh?'节点详情':'Node details',exact:true});
        await expanded.waitFor();await capture('expanded');
        await press(button(expanded,zh?'关闭放大视图':'Close focus view'));await nd.waitFor();
        if(assistant){
          const action=page.locator('[data-assistant-titlebar-toggle]');
          await press(action);await page.locator('[data-assistant-drawer]').waitFor();await paint(page);await capture('assistant');
          assert((await inspect(close)).hit,'assistant covers inspector close');
        }
        if(width===1280&&!touch){const p=await inspect(close);await page.mouse.move(1,1);await page.mouse.move(p.x,p.y);
          await page.locator('[role=tooltip]').filter({hasText:zh?'关闭节点详情':'Close node details'}).waitFor();}
        await press(close);await nd.waitFor({state:'hidden'});
        if(!assistant){
          const origin=page.getByTestId('rf__node-'+nodes[0].id);
          await origin.evaluate(el=>el.focus({preventScroll:true}));
          await page.keyboard.press('Enter');await nd.waitFor();
          await page.waitForFunction(el=>document.activeElement===el,await nd.elementHandle());
          const keyboardClose=button(nd,zh?'关闭节点详情':'Close node details');
          await keyboardClose.evaluate(el=>el.focus({preventScroll:true}));
          await page.keyboard.press('Enter');await nd.waitFor({state:'hidden'});
          await page.waitForFunction(el=>document.activeElement===el,await origin.elementHandle());
        }
      }
      const edgeWrapper=page.getByTestId('rf__edge-'+edge.id);
      await edgeWrapper.evaluate(el=>el.focus({preventScroll:true}));
      await page.keyboard.press('Enter');await ed.waitFor();await paint(page);
      const edgeSwitch=ed.getByRole('switch',{name:zh?'启用连线':'Enable connection'}),edgeClose=button(ed,zh?'关闭连线详情':'Close connection details');
      const edgeControls=await Promise.all([edgeSwitch,edgeClose].map(inspect)),edgeRegion=await inspect(ed);
      console.log(label,'edge',JSON.stringify({edgeRegion,edgeControls}));await capture('edge');
      if(legacy&&width===392&&!assistant){assert(edgeControls.every(c=>!c.hit),'Exact R56 must show unreachable edge controls');}
      else{
        assert(inViewport(edgeRegion)&&edgeControls.every(c=>c.hit&&inViewport(c)));
        await press(edgeSwitch);await page.waitForFunction(el=>el.getAttribute('aria-checked')==='false',await edgeSwitch.elementHandle());
        assert.deepEqual(writes,[{enabled:false}]);
        await press(edgeClose);await ed.waitFor({state:'hidden'});
        await edgeWrapper.evaluate(el=>el.focus({preventScroll:true}));await page.keyboard.press('Enter');await ed.waitFor();
        await edgeClose.evaluate(el=>el.focus({preventScroll:true}));await page.keyboard.press('Enter');await ed.waitFor({state:'hidden'});
        await page.waitForFunction(el=>document.activeElement===el,await edgeWrapper.elementHandle());
      }
      assert.deepEqual(errors,[]);
      console.log(label,legacy?'baseline verified':'GREEN real coordinate activation, dock/expand/close, switch receipt, keyboard focus return');
    }finally{await page.close();}
  }
}
