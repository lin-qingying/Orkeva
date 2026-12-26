import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function exerciseNodeConfigFields(browser, { url, projectRoot }, { locale = 'en-US', legacy = false } = {}) {
  const zh = locale === 'zh-CN';
  const l = zh ? {
    config:'设置', budget:'上下文预算 (tokens)', inherit:'继承顶层目标锚点', permissions:'工具权限',
    read:'只读', write:'可写代码', effort:'思考强度覆盖', high:'高', retry:'重试：', expand:'展开侧边栏',
  } : {
    config:'Config', budget:'Context budget', inherit:'Inherit root goal', permissions:'Tool permissions',
    read:'Read-only', write:'Write', effort:'Reasoning effort', high:'high', retry:'Retry: ', expand:'Expand sidebar',
  };
  const page = await makeIsolatedPage(browser, url, { locale, viewport:{width:zh?392:1280,height:820},hasTouch:zh });
  const writes = [], errors = [], unrelated = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const {settings} = await (await page.request.get(url + '/api/settings')).json(), now = Date.now();
    const project={id:'config-fixture-project',name:'Config fixture project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now};
    const task={id:'config-fixture-task',title:'Config fixture task',projectId:project.id,status:'idle',createdAt:now,updatedAt:now,archived:false,pinned:false,model:'',nodeCount:2,hasGraph:true};
    const nodes=['alpha','beta'].map((id,i)=>({id,title:'Fixture '+id,type:'code',nodeKind:'process',status:'pending',position:{x:i*600+80,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Synthetic',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'workspace-write',budgetTokens:16000+i*1000,lifecycleMode:'keep'}}));
    const graph={id:'config-fixture-graph',taskId:task.id,title:task.title,rootGoal:'Synthetic',repoPath:projectRoot,status:'idle',createdAt:now,updatedAt:now,edges:[],nodes};
    await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
    await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
      const req=route.request(), pathname=new URL(req.url()).pathname, method=req.method();
      if(method==='GET') {
        if(pathname==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
        if(pathname==='/api/projects')return route.fulfill({json:{projects:[project]}});
        if(pathname==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
        if(pathname==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});
        if(pathname==='/api/providers')return route.fulfill({json:{providers:[]}});
        if(pathname==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
        if(pathname==='/api/catalog/status')return route.fulfill({json:{status:{modelCount:0,lastSyncAt:0}}});
        return route.fulfill({status:404,json:{error:'Isolated fixture read unavailable'}});
      }
      const target = nodes.find(n=>pathname==='/api/tasks/'+task.id+'/nodes/'+n.id);
      if(method==='PATCH'&&target) {
        const deferred=Promise.withResolvers(), body=req.postDataJSON();
        writes.push({target,body,resolve:deferred.resolve});
        if(legacy) return route.fulfill({status:503,json:{error:'Synthetic old field rejection'}});
        return route.fulfill(await deferred.promise);
      }
      unrelated.push([method,pathname]);return route.fulfill({status:409,json:{error:'No real operation allowed'}});
    });
    const waitWrites=async count=>{for(let i=0;i<200&&writes.length<count;i++)await page.waitForTimeout(15);assert.equal(writes.length,count);};
    const deny=index=>writes[index].resolve({status:503,json:{error:'Synthetic rejected write'}});
    const accept=(index, override={}) => {
      // Deliberately retain unrelated values from request-opening fixture.
      // A field acknowledgement cannot install this whole node snapshot.
      const {target,body,resolve}=writes[index];
      resolve({json:{node:{...target,config:{...target.config,...body,...override}}}});
    };
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const sidebar=page.locator('#workbench-sidebar');
    const taskRow=button(sidebar,task.title);
    if(!(await taskRow.isVisible())) {
      if(await button(page,l.expand).isVisible())await button(page,l.expand).click();
      if(!(await taskRow.isVisible()))await button(sidebar,project.name).click();
    }
    await taskRow.click();
    const selectNode=async id=>{
      const node=page.getByTestId('rf__node-'+id);
      // On the narrow desktop the canvas node may be under the inspector;
      // close the current inspector first, then fit its target within the pane.
      const inspector=page.locator('.orkeva-canvas-inspector-slot');
      const close=button(inspector,zh?'关闭节点详情':'Close node details');
      if(await close.isVisible())await close.click();
      await node.click();
      await inspector.getByRole('tab',{name:l.config,exact:true}).click();
      return inspector;
    };
    let inspector=await selectNode('alpha');
    let budget=inspector.getByRole('spinbutton',{name:legacy?undefined:l.budget});
    await budget.fill('');
    await budget.pressSequentially('4e');
    const invalid = await budget.evaluate(input=>({bad:input.validity.badInput,value:input.value}));
    assert.deepEqual(invalid,{bad:true,value:''});
    await budget.press('Tab');
    if(legacy) {
      await waitWrites(1);
      assert.deepEqual(writes[0].body,{budgetTokens:2000});
      assert.equal(await budget.inputValue(),'2000');
      const sw=inspector.getByRole('switch',{name:l.inherit});
      await sw.click();await waitWrites(2);await page.waitForTimeout(100);
      console.log(locale,'RED', {invalid,wrongValue:await budget.inputValue(),attempts:writes.map(w=>w.body),errors});
      return;
    }
    await page.waitForTimeout(80);
    assert.deepEqual(writes,[],'incomplete number must never be submitted or clamped');
    assert.equal(await budget.getAttribute('aria-invalid'),'true');
    await budget.fill('1999');await budget.press('Enter');await page.waitForTimeout(80);
    assert.equal(writes.length,0);
    await budget.fill('26000');await budget.press('Enter');await waitWrites(1);
    assert.deepEqual(writes[0].body,{budgetTokens:26000});assert.equal(await budget.getAttribute('aria-busy'),'true');
    deny(0);
    const budgetRetry=button(inspector,l.retry+l.budget);
    await budgetRetry.waitFor();assert.equal(await budget.inputValue(),'26000');
    await budgetRetry.click();await waitWrites(2);
    accept(1,{budgetTokens:16000}); // Weak HTTP-200 receipt must not count.
    await budgetRetry.waitFor();assert.equal(await budget.inputValue(),'26000');
    await budgetRetry.click();await waitWrites(3);accept(2);
    await budgetRetry.waitFor({state:'detached'});assert.equal(await budget.inputValue(),'26000');

    const inherit=inspector.getByRole('switch',{name:l.inherit});
    const permissions=inspector.getByRole('group',{name:l.permissions});
    const write=button(permissions,l.write), read=button(permissions,l.read);
    const high=button(inspector.getByRole('group',{name:l.effort}),l.high);
    assert.equal(await write.getAttribute('aria-pressed'),'true');
    await inherit.click();await waitWrites(4);
    assert.equal(await inherit.getAttribute('aria-checked'),'true');assert.equal(await inherit.getAttribute('aria-busy'),'true');
    await read.click();await waitWrites(5);
    assert.equal(await write.getAttribute('aria-pressed'),'true');assert.equal(await read.getAttribute('aria-disabled'),'true');
    await high.click();await waitWrites(6);
    accept(5);await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await high.elementHandle());
    accept(4);await page.waitForFunction(el=>el.getAttribute('aria-pressed')==='true',await read.elementHandle());
    deny(3);const inheritRetry=button(inspector,l.retry+l.inherit);await inheritRetry.waitFor();
    assert.equal(await inherit.getAttribute('aria-checked'),'true');assert.equal(await budget.inputValue(),'26000');
    assert.equal(await high.getAttribute('aria-pressed'),'true');
    await inheritRetry.click();await waitWrites(7);accept(6);
    await page.waitForFunction(el=>el.getAttribute('aria-checked')==='false',await inherit.elementHandle());

    // A newer draft remains local while an earlier write is awaiting its ack.
    await budget.fill('27000');await budget.press('Enter');await waitWrites(8);
    await budget.fill('28000');await budget.press('Enter');
    assert.equal(writes.length,8,'same-field writes must serialize');
    accept(7);await waitWrites(9);assert.equal(await budget.inputValue(),'28000');
    accept(8);await page.waitForFunction(el=>el.getAttribute('aria-busy')===null,await budget.elementHandle());
    assert.equal(await budget.inputValue(),'28000');

    await budget.fill('29000');await budget.press('Enter');await waitWrites(10);
    inspector=await selectNode('beta');
    budget=inspector.getByRole('spinbutton',{name:l.budget});
    assert.equal(await budget.inputValue(),'17000');
    accept(9);await page.waitForTimeout(100);
    assert.equal(await budget.inputValue(),'17000','late alpha receipt corrupted beta');
    assert.equal(await inspector.getByRole('switch',{name:l.inherit}).getAttribute('aria-checked'),'true');
    inspector=await selectNode('alpha');budget=inspector.getByRole('spinbutton',{name:l.budget});
    assert.equal(await budget.inputValue(),'29000');
    assert.equal(await inspector.getByRole('switch',{name:l.inherit}).getAttribute('aria-checked'),'false');
    assert.deepEqual(errors,[]);assert.deepEqual(unrelated,[]);
    console.log(locale, 'Node config fields: invalid draft, 503/weak receipt retry, confirmed names and choices, field serialization, concurrent different fields and late node receipt; all isolated.');
  } finally { await page.close(); }
}
