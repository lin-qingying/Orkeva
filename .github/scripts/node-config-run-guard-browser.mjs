import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
export async function exerciseNodeConfigRunGuard(browser, { url }, locale, scenarios = ['invalid', 'pending', 'cross']) {
  const zh = locale === 'zh-CN';
  const l = zh ? { details:'节点详情', config:'设置', title:'节点标题', budget:'上下文预算 (tokens)',
    permissions:'工具权限', read:'只读', write:'可写代码', run:'运行', retry:'重试：工具权限', effort:'思考强度覆盖', high:'高' }
    : { details:'Node details', config:'Config', title:'Node title', budget:'Context budget',
      permissions:'Tool permissions', read:'Read-only', write:'Write', run:'Run', retry:'Retry: Tool permissions', effort:'Reasoning effort', high:'high' };
  for(const scenario of scenarios) {
    const page = await makeIsolatedPage(browser,url,{locale,hasTouch:zh,viewport:{width:zh?392:1280,height:820}});
    const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
    const project={id:'run-guard-project',name:'Synthetic run guard',repoPath:'/synthetic',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1};
    const task={id:'run-guard-task',title:'Run guard fixture',projectId:project.id,status:'idle',createdAt:1,updatedAt:1,pinned:false,archived:false,model:'',nodeCount:1,hasGraph:true};
    let node={id:'guard-node',title:'Guard target',prompt:'Synthetic only',type:'code',nodeKind:'process',status:'pending',
      position:{x:80,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,
      config:{model:'',reasoningEffort:'',budgetTokens:16000,toolPermissions:'workspace-write',inheritGoal:true}};
    const graph=()=>({id:'guard-graph',taskId:task.id,title:task.title,rootGoal:'',repoPath:'/synthetic',status:'idle',createdAt:1,updatedAt:1,edges:[],nodes:[node]});
    const writes=[],runs=[],errors=[],sockets=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.routeWebSocket('**/ws',socket=>{sockets.push(socket);socket.onMessage(()=>{});});
    await page.route('**/api/**',async route=>{
      const request=route.request(),p=new URL(request.url()).pathname,m=request.method();
      if(m==='PATCH'&&p==='/api/tasks/'+task.id+'/nodes/'+node.id){
        const pending=Promise.withResolvers();writes.push({body:request.postDataJSON(),pending});
        return route.fulfill(await pending.promise);
      }
      if(m==='POST'&&p==='/api/tasks/'+task.id+'/nodes/'+node.id+'/rerun'){
        runs.push({path:p,node:{title:node.title,budget:node.config.budgetTokens,permissions:node.config.toolPermissions,effort:node.config.reasoningEffort}});
        return route.fulfill({status:503,json:{error:'Synthetic blocked execution'}});
      }
      if(m!=='GET'){errors.push('Unexpected write '+m+' '+p);return route.fulfill({status:409,json:{}});}
      if(p==='/api/settings')return route.fulfill({json:{settings}});
      if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
      if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph:graph(),runs:{},messages:[],chatRevision:0}});
      if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
      return route.fulfill({status:404,json:{}});
    });
    const accept=(index,{malformed=false}={})=>{
      const {title,prompt,...config}=writes[index].body;
      if(!malformed) node={...node,...(title!==undefined?{title}:{}),...(prompt!==undefined?{prompt}:{}),config:{...node.config,...config}};
      writes[index].pending.resolve({status:200,json:{node}});
    };
    const publishConfig=patch=>{
      node={...node,config:{...node.config,...patch}};
      for(const socket of sockets)socket.send(JSON.stringify({type:'graph.patched',taskId:task.id,graphId:graph().id,timestamp:Date.now(),upsertNodes:[node]}));
    };
    const count=async(list,n)=>{
      const deadline=Date.now()+5000;while(list.length<n&&Date.now()<deadline)await new Promise(done=>setTimeout(done,10));
      assert.equal(list.length,n,JSON.stringify(list));
    };
    const act=control=>zh?control.tap():control.click();
    const inspector=page.getByRole('region',{name:l.details,exact:true});
    const title=inspector.getByRole('textbox',{name:l.title,exact:true});
    const budget=inspector.getByRole('spinbutton',{name:l.budget,exact:true});
    const permissions=inspector.getByRole('group',{name:l.permissions,exact:true});
    const read=button(permissions,l.read),write=button(permissions,l.write);
    const run=button(inspector,l.run);
    const actualRun=async()=>{
      // Exercise even the disabled semantics via a trusted pointer, not a
      // fabricated DOM click or a Playwright forced click.
      await run.scrollIntoViewIfNeeded();await paint(page);
      const point=await run.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);
        return{x,y,owned:el.contains(hit),actual:hit?.outerHTML.slice(0,170),viewport:[innerWidth,innerHeight]};});
      assert(point.owned,'Run must be truly hit-tested: '+JSON.stringify(point));
      if(zh)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
      await paint(page);
    };
    const settledRun=async()=>page.waitForFunction(el=>el.getAttribute('aria-busy')!=='true',await run.elementHandle());
    try {
      await page.goto(url);
      const side=page.locator('#workbench-sidebar');
      await button(side,project.name).waitFor();
      if(await button(side,project.name).getAttribute('aria-expanded')==='false')await act(button(side,project.name));
      await act(button(side,task.title));
      // A 392px canvas has an overlay sidebar. Close it through its real
      // action before using inspector controls, rather than targeting through
      // the overlay or relying on programmatic horizontal clipping.
      if(zh) {
        const collapse=button(page,'收起侧边栏');
        if(await collapse.isVisible())await act(collapse);
        await act(button(page,'适应视图'));
      }
      await act(page.getByTestId('rf__node-'+node.id));
      await act(inspector.getByRole('tab',{name:l.config,exact:true}));await budget.waitFor();
      if(scenario==='invalid'){
        await budget.fill('');await budget.pressSequentially('4e');
        assert.deepEqual(await budget.evaluate(el=>({bad:el.validity.badInput,value:el.value})),{bad:true,value:''});
        await actualRun();
        await page.waitForTimeout(80); // wait for intercepted HTTP, not provider work
        assert.equal(runs.length,0,'invalid budget let a stale execution through');
        assert.equal(writes.length,0,'invalid budget was clamped or written');
        assert.equal(await run.getAttribute('aria-disabled'),'true');
        assert.notEqual(await run.getAttribute('aria-busy'),'true','invalid is not an in-flight operation');
        // A real Run click blurs the valid budget and joins that one PATCH.
        await budget.fill('25000');await actualRun();await count(writes,1);
        assert.equal(await run.getAttribute('aria-busy'),'true');await actualRun();await actualRun();
        assert.equal(writes.length,1);assert.equal(runs.length,0);
        assert.deepEqual(writes[0].body,{budgetTokens:25000});
        accept(0);await count(runs,1);await settledRun();
        assert.equal(runs[0].node.budget,25000);
      } else if(scenario==='pending'){
        await act(read);await count(writes,1);
        await actualRun();await actualRun();await page.waitForTimeout(80);
        assert.equal(runs.length,0,'Run escaped while permission save was pending');
        assert.equal(writes.length,1,'pending permission PATCH was duplicated');
        assert.equal(await run.getAttribute('aria-busy'),'true');
        accept(0,{malformed:true});await settledRun();
        assert.equal(runs.length,0,'weak 200 acknowledged no requested permission but started execution');
        assert.equal(await run.getAttribute('aria-disabled'),'true');
        const retry=button(inspector,l.retry);await retry.waitFor();
        await actualRun();assert.equal(runs.length,0);assert.equal(writes.length,1);
        await act(retry);await count(writes,2);accept(1);
        await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await read.elementHandle());
        await actualRun();await count(runs,1);await settledRun();
        assert.equal(runs[0].node.permissions,'read-only');
        // Later authoring during a pending start supersedes that start, not
        // an unrelated field's current value.
        await act(write);await count(writes,3);
        await actualRun();assert.equal(await run.getAttribute('aria-busy'),'true');
        await budget.fill('26000');
        accept(2);await settledRun();
        assert.equal(runs.length,1,'a newer budget edit allowed an old pending start');
        assert.equal(await budget.inputValue(),'26000');
        // The newer explicit start joins the new budget save.
        await actualRun();await count(writes,4);
        assert.deepEqual(writes[3].body,{budgetTokens:26000});
        accept(3);await count(runs,2);await settledRun();
        assert.deepEqual(runs[1].node,{title:'Guard target',budget:26000,permissions:'workspace-write',effort:''});
      } else {
        // The other execution owner may finish first. A later remote change
        // before title/prompt settle must still invalidate its final guard.
        await title.fill('Edited target');await act(read);await count(writes,2);
        assert.deepEqual(writes.map(w=>w.body),[{title:'Edited target'},{toolPermissions:'read-only'}]);
        await actualRun();
        assert.equal(await run.getAttribute('aria-busy'),'true');
        accept(1);
        await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await read.elementHandle());
        await paint(page);assert.equal(runs.length,0);
        publishConfig({reasoningEffort:'high'});
        const effort=button(inspector.getByRole('group',{name:l.effort,exact:true}),l.high);
        await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await effort.elementHandle());
        accept(0);await settledRun();assert.equal(runs.length,0,'changed confirmed execution fields permitted an obsolete start');
        await actualRun();await count(runs,1);await settledRun();
        assert.deepEqual(runs[0].node,{title:'Edited target',budget:16000,permissions:'read-only',effort:'high'});
      }
      assert.deepEqual(errors,[]);
      console.log('Node config Run guard',locale,scenario,{writes:writes.length,runs:runs.length});
    } finally {
      for(const write of writes)write.pending.resolve({status:503,json:{error:'fixture cleanup'}});
      await page.close();
    }
  }
}
