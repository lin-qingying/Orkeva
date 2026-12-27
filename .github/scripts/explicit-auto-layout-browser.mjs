import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const deferred = () => Promise.withResolvers();

async function view(page, ids) {
  return page.evaluate(ids => {
    const canvas = document.querySelector('[data-testid="rf__wrapper"]');
    const viewport = canvas?.querySelector('.react-flow__viewport');
    if (!canvas || !viewport) return null;
    const box = canvas.getBoundingClientRect();
    const nodes = ids.map(id => {
      const node = canvas.querySelector('[data-testid="rf__node-' + id + '"]');
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { position: node.style.transform, rect: [r.left, r.top, r.right, r.bottom],
        visible: r.width > 0 && r.height > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 &&
          r.top >= box.top - 1 && r.bottom <= box.bottom + 1 };
    });
    return { transform: viewport.style.transform, bounds: [box.left,box.top,box.right,box.bottom], nodes };
  }, ids);
}

export async function exerciseExplicitAutoLayout(browser, { url, projectRoot }, locale, source) {
  const zh = locale === 'zh-CN', narrow = zh;
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: narrow ? 392 : 1280, height: narrow ? 735 : 800 },
    hasTouch: narrow, isMobile: narrow, deviceScaleFactor:1 });
  const errors = [], writes = [], pending = [], arrivals = Array.from({length:8},deferred);
  page.on('pageerror', error => errors.push(error.message));
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const now = Date.now();
  const project = { id:'layout-project', name:'Synthetic layout project', repoPath: projectRoot, description:'', instructions:'',
    defaultModel:'',taskCount:2,pinnedFiles:[],detectedDocs:[],createdAt:now,updatedAt:now };
  function detail(id, offset) {
    const task = { id, projectId:project.id,title:'Synthetic layout '+id,status:'idle',archived:false,pinned:false,model:'',
      nodeCount:2,hasGraph:true,createdAt:now,updatedAt:now };
    const nodes = ['one','two'].map((node,i)=>({id:node,type:'plan',nodeKind:'process',title:'Layout '+node, userPositioned:true,
      prompt:'Synthetic layout only',position:{x:2400+offset+i*340,y:1300+offset+i*50},status:'pending',
      activeTools:[],completedTools:[],tokensUsed:0,config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}}));
    const graph = {id:'graph-'+id,taskId:id,title:task.title,repoPath:projectRoot,rootGoal:'Synthetic layout',status:'idle',createdAt:now,
      updatedAt:now,nodes,edges:[]};
    return {task,project,graph,messages:[],runs:{},chatRevision:0};
  }
  const a=detail('a',0), b=detail('b',250);
  const ids=a.graph.nodes.map(n=>n.id);
  const unauthorized=[];
  await page.addInitScript(() => {
    localStorage.setItem('orkeva.canvas.viewport.v1:a', JSON.stringify({x:-2050,y:-1070,zoom:0.9}));
    localStorage.setItem('orkeva.canvas.viewport.v1:b', JSON.stringify({x:-2250,y:-1270,zoom:0.9}));
  });
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  await page.route(candidate => new URL(candidate).origin===url && new URL(candidate).pathname.startsWith('/api/'), async route=>{
    const req=route.request(), method=req.method(), path=new URL(req.url()).pathname;
    if(method==='GET') {
      if(path==='/api/settings') return route.fulfill({json:{settings:{...settings,locale,keybindings:{},keymap:{version:1,user:[],profiles:[],workspaces:[]},
        appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}, canvas:{...settings.canvas,autoFollowActive:false}}}});
      if(path==='/api/projects') return route.fulfill({json:{projects:[project]}});
      if(path==='/api/projects/'+project.id) return route.fulfill({json:{project}});
      if(path==='/api/tasks') return route.fulfill({json:{tasks:[a.task,b.task]}});
      if(path==='/api/tasks/a') return route.fulfill({json:a});
      if(path==='/api/tasks/b') return route.fulfill({json:b});
      return route.continue();
    }
    if(method==='PATCH' && /^\/api\/tasks\/[ab]\/graph\/positions$/.test(path)) {
      const receipt=deferred();
      writes.push({path,body:req.postDataJSON()});
      pending.push(receipt);
      arrivals[writes.length-1]?.resolve();
      const ok=await receipt.promise;
      return route.fulfill(ok ? {json:{ok:true}} : {status:503,json:{error:'private layout disk failure'}});
    }
    unauthorized.push([method,path]);
    return route.fulfill({status:409,json:{error:'Synthetic layout forbids every other mutation'}});
  });
  const sidebar=page.locator('#workbench-sidebar');
  const toolbar=button(page,zh?'整理布局':'Auto layout');
  const enterTask=async d=>{
    if(!await sidebar.isVisible()) await button(page,zh?'展开侧边栏':'Expand sidebar').click();
    const row=button(sidebar,d.task.title);
    if(!await row.isVisible()) await button(sidebar,project.name).click();
    await row.click();
    for(const id of ids) await page.getByTestId('rf__node-'+id).waitFor();
    await page.waitForFunction(({id,x})=>document.querySelector('[data-testid="rf__node-'+id+'"]')?.style.transform.includes(String(x)),
      {id:ids[0],x:d.graph.nodes[0].position.x});
    if(narrow) await button(page,zh?'收起侧边栏':'Collapse sidebar').click();
    await toolbar.waitFor();
    await paint(page);
  };
  const palette=page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere',exact:true});
  const searchLabel=zh?'整理画布布局':'Auto-layout graph';
  const searchOption=palette.getByRole('option',{name:searchLabel,exact:true});
  const search=async()=>{
    if(await sidebar.isVisible()) await button(sidebar,zh?'随处搜索':'Search Everywhere').click();
    else { await page.keyboard.press('Shift'); await page.keyboard.press('Shift'); }
    await palette.waitFor();
    await palette.getByRole('combobox').fill(searchLabel);
  };
  const invoke=async entry=>{
    if(entry==='toolbar') return narrow ? toolbar.tap() : toolbar.click();
    if(entry==='shortcut') { await toolbar.focus(); return page.keyboard.press('Control+l'); }
    await search(); await searchOption.click(); await palette.waitFor({state:'hidden'});
  };
  try {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    // Establish that the synthetic preferences were actually accepted, not
    // silently exercising the workbench fallback after a failed settings GET.
    const settingsLabel=zh?'设置':'Settings';
    await button(page,settingsLabel).click();
    const preferences=page.getByRole('dialog',{name:settingsLabel,exact:true});
    await preferences.getByRole('group',{name:zh?'文件选择器':'File picker',exact:true}).waitFor();
    await button(preferences,zh?'关闭':'Close').click();
    await preferences.waitFor({state:'hidden'});
    await enterTask(a);
    const before=await view(page,ids);
    const reached=page.waitForRequest(req=>req.method()==='PATCH' && new URL(req.url()).pathname==='/api/tasks/a/graph/positions');
    await invoke(source);
    await reached; await arrivals[0].promise;
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0].body.positions.map(p=>p.nodeId).sort(), [...ids].sort());
    assert(writes[0].body.positions.every(p=>p.userPositioned===false && Number.isFinite(p.x) && Number.isFinite(p.y)));
    const savedPositions=writes[0].body.positions;
    const waitFit=async()=>{
      await page.waitForFunction(ids=>{
        const c=document.querySelector('[data-testid="rf__wrapper"]');
        if(!c) return false;
        const bounds=c.getBoundingClientRect();
        return ids.every(id=>{const n=c.querySelector('[data-testid="rf__node-'+id+'"]');if(!n)return false;const r=n.getBoundingClientRect();
          return r.width>0 && r.height>0 && r.left>=bounds.left-1 && r.right<=bounds.right+1 && r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1;});
      },ids,{timeout:2500});
    };
    const progress=await toolbar.getAttribute('aria-busy');
    assert.equal(progress,'true');
    assert.equal(await toolbar.getAttribute('aria-disabled'),'true');
    await page.getByRole('status').filter({hasText:zh?'正在保存布局':'Saving layout'}).waitFor();
    // All three entry points are unavailable while the same operation is
    // waiting for its first receipt. Use real pointer/keyboard and the palette.
    const bounds=await toolbar.boundingBox();
    assert(bounds);
    if(narrow) await page.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    else await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    await toolbar.focus();
    await page.keyboard.press('Control+l');
    await search();
    await paint(page);
    assert.equal(await searchOption.count(),0,'pending action was still offered by Search');
    await page.keyboard.press('Escape'); await palette.waitFor({state:'hidden'});
    await paint(page);
    assert.equal(writes.length,1,'another entry duplicated the layout save');
    await waitFit(); // The camera follows the measured arrangement while persistence is still pending.
    const response=page.waitForResponse(res=>res.url().endsWith('/api/tasks/a/graph/positions') && res.request().method()==='PATCH');
    pending[0].resolve(false); await response;
    await waitFit();
    const after=await view(page,ids);
    const failText=zh?'未能确认布局已保存':'Could not confirm the layout was saved';
    const alert=page.getByRole('alert').filter({hasText:failText});
    await alert.waitFor();
    const result={locale,source,progress,fitted:true,failedFeedback:true,before,after,writes:writes.slice()};
    assert(after.nodes.every(node=>node?.visible),'arranged nodes are outside the actual viewport');
    assert.equal(await toolbar.getAttribute('aria-busy'),null);
    console.log('Explicit Auto layout result',JSON.stringify(result));
    assert(!await page.getByText('private layout disk failure',{exact:false}).count());
    const retry=button(page,zh?'重试保存布局':'Retry saving layout');
    const retried=page.waitForRequest(req=>req.method()==='PATCH' && new URL(req.url()).pathname==='/api/tasks/a/graph/positions');
    if(narrow) await retry.tap();
    else { await retry.focus(); await page.keyboard.press('Enter'); }
    await retried; await arrivals[1].promise;
    assert.equal(writes.length,2);
    assert.deepEqual(writes[1].body.positions,savedPositions,'retry did not save the same visible layout');
    const accepted=page.waitForResponse(res=>res.url().endsWith('/api/tasks/a/graph/positions') && res.request().method()==='PATCH');
    pending[1].resolve(true); assert((await accepted).ok());
    await alert.waitFor({state:'hidden'});
    await retry.waitFor({state:'hidden'});
    if(!narrow) await page.waitForFunction(node=>node===document.activeElement, await toolbar.elementHandle());
    // A late failure from the old task may not announce or move the
    // different mounted canvas, even though its node IDs are identical.
    if(source==='toolbar') {
      const transferring=page.waitForRequest(req=>req.method()==='PATCH' && new URL(req.url()).pathname==='/api/tasks/a/graph/positions');
      await invoke('toolbar'); await transferring; await arrivals[2].promise;
      await enterTask(b);
      const nextBefore=await view(page,ids);
      const oldReceipt=page.waitForResponse(res=>res.url().endsWith('/api/tasks/a/graph/positions') && res.request().method()==='PATCH');
      pending[2].resolve(false); await oldReceipt; await paint(page);
      assert.deepEqual(await view(page,ids),nextBefore,'late A save changed the live B viewport or node placement');
      assert.equal(await alert.count(),0,'late A save reported into B');
      assert.equal(await toolbar.getAttribute('aria-busy'),null);
      await enterTask(a);
      assert.equal(await alert.count(),0,'late A receipt reappeared in a new A visit');
      assert.equal(await toolbar.getAttribute('aria-busy'),null);
      assert.equal(writes.length,3);
    }
    assert.deepEqual({unauthorized,errors},{unauthorized:[],errors:[]});
    return result;
  } finally {
    pending.forEach(p=>p.resolve(false));
    await page.close();
  }
}

/** Invoke through the same production command by pointer/touch, Ctrl+L and
 * the actual Search result, in both workbench languages. */
export async function exerciseExplicitAutoLayoutEntries(browser, fixture, locale) {
  const outputs=[];
  for(const source of ['toolbar','shortcut','search']) outputs.push(await exerciseExplicitAutoLayout(browser,fixture,locale,source));
  for(const output of outputs.slice(1)) {
    assert.equal(output.after.transform,outputs[0].after.transform,'entry points did not fit the same arrangement');
    assert.deepEqual(output.writes,outputs[0].writes,'entry points did not persist the same arrangement');
  }
  console.log(locale+' explicit layout: same measured viewport and write for all three entry points, honest pending/503, exact deliberate retry, old visit isolated');
}
