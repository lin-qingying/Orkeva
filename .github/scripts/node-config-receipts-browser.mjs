import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
export async function exerciseNodeConfigReceipts(browser, { url }, locale, scenarios = ['draft', 'run']) {
  const zh = locale === 'zh-CN';
  for (const scenario of scenarios) {
    const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, viewport: { width: zh ? 392 : 1280, height: 820 } });
    const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
    const project = { id: 'node-config-project', name: 'Synthetic config', repoPath: '/synthetic', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
    const task = { id: 'node-config-task', projectId: project.id, title: 'Config fixture', model: '', status: 'idle', pinned: false,
      archived: false, nodeCount: 2, hasGraph: true, createdAt: 1, updatedAt: 1 };
    const base = { type: 'code', nodeKind: 'process', status: 'pending', prompt: 'Initial prompt',
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0 };
    let a = { ...base, id: 'node-A', title: 'Original title', position: { x: 0, y: 0 } };
    const b = { ...base, id: 'node-B', title: 'Other node', position: { x: 650, y: 0 } };
    const graph = () => ({ id: 'config-graph', taskId: task.id, title: task.title, rootGoal: '', repoPath: '/synthetic',
      status: 'idle', createdAt: 1, updatedAt: 1, edges: [], nodes: [a,b] });
    const writes = [], runs = [], held = [], errors = [], sockets = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/ws', socket => { sockets.push(socket); socket.onMessage(() => {}); });
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'PATCH' && path === '/api/tasks/' + task.id + '/nodes/' + a.id) {
        const patch = req.postDataJSON(); writes.push(patch);
        const receipt = Promise.withResolvers(); held.push(receipt);
        return route.fulfill(await receipt.promise);
      }
      if (req.method() === 'POST' && path === '/api/tasks/' + task.id + '/nodes/' + a.id + '/rerun') {
        runs.push(path); return route.fulfill({status: 503, json: {error: 'Synthetic no execution'}});
      }
      if (req.method() !== 'GET') { errors.push('Unexpected write '+req.method()+' '+path); return route.fulfill({status:409,json:{}}); }
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (path === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph: graph(), runs: {}, messages: [], chatRevision: 0 } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
      return route.fulfill({ status: 404, json: {} });
    });
    const publish = node => { a = node; for (const socket of sockets) socket.send(JSON.stringify({ type: 'graph.patched',
      taskId: task.id, graphId: graph().id, timestamp: Date.now(), upsertNodes: [node] })); };
    const waitAtLeast = async (collection,n) => {
      const end = Date.now()+4000;
      while(collection.length<n && Date.now()<end) await new Promise(done=>setTimeout(done,10));
      assert(collection.length>=n);
    };
    const count=async(collection,n)=>{await waitAtLeast(collection,n);assert.equal(collection.length,n);};
    const receipt = (index, patch, { websocket = false, status = 200 } = {}) => {
      const node = { ...a, ...patch };
      if (websocket) publish(node);
      if (status === 200) a = node;
      held[index].resolve({status, json: status === 200 ? {node} : {error:'Synthetic rejected save'}});
    };
    const act = control => zh ? control.tap() : control.click();
    const details = page.getByRole('region', { name: zh ? '节点详情' : 'Node details', exact: true });
    const title = details.getByRole('textbox', {name:zh?'节点标题':'Node title',exact:true});
    const prompt = details.getByRole('textbox', {name:zh?'节点指令 (Prompt)':'Node prompt',exact:true});
    const run = button(details,zh?'运行':'Run');
    async function select(node) {
      await act(page.getByTestId('rf__node-'+node.id));
      const config=details.getByRole('tab',{name:zh?'设置':'Config',exact:true});
      if(await config.getAttribute('aria-selected')!=='true') await act(config);
      await title.waitFor();
    }
    try {
      await page.goto(url);
      const side=page.locator('#workbench-sidebar');
      await button(side,project.name).waitFor();
      if(await button(side,project.name).getAttribute('aria-expanded')==='false') await act(button(side,project.name));
      await act(button(side,task.title));
      await select(a);
      if(scenario==='draft') {
        const cdp=await page.context().newCDPSession(page);
        try {
          for(const key of ['Enter','Escape']) {
            await title.fill('Candidate '); await title.press('End');
            await cdp.send('Input.imeSetComposition',{text:'中',selectionStart:1,selectionEnd:1});
            await page.keyboard.press(key); await paint(page);
            assert(await title.isVisible()); assert.equal(writes.length,0);
            assert((await title.inputValue()).startsWith(key==='Enter'?'Candidate 中':'Candidate '));
            await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
          }
        } finally { await cdp.detach(); }
        await title.fill('Edited title'); await prompt.focus(); await count(writes,1);
        await prompt.fill('Preserve active prompt  '); await prompt.evaluate(el=>el.setSelectionRange(3,9));
        receipt(0,{title:'Edited title'},{websocket:true});
        await details.getByRole('heading',{name:'Edited title',exact:true}).waitFor();
        await paint(page);
        assert.equal(await prompt.inputValue(),'Preserve active prompt  ','title-only receipt erased the independent prompt draft');
        assert.deepEqual(await prompt.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,3,9]);
        // A remote write to the same dirty field is authority, not permission
        // to replace what the local author is still editing.
        publish({...a,prompt:'Remote prompt'});
        await paint(page);
        assert.equal(await prompt.inputValue(),'Preserve active prompt  ');
        await title.focus(); await count(writes,2);
        receipt(1,{}, {status:503});
        await details.getByRole('alert').filter({hasText:zh?'未能保存节点配置':'Could not save node configuration'}).waitFor();
        assert.equal(await prompt.inputValue(),'Preserve active prompt  ');
        await prompt.focus(); await title.focus(); await paint(page);
        assert.equal(writes.length,2,'failed prompt should not replay on incidental blur');
        await act(button(details,zh?'重试保存':'Retry saving')); await count(writes,3);
        receipt(2,{prompt:'Preserve active prompt'}); await paint(page);
        assert.deepEqual(writes,[{title:'Edited title'},{prompt:'Preserve active prompt'},{prompt:'Preserve active prompt'}]);
      } else {
        await title.fill('Run title');
        await act(run); await waitAtLeast(writes,1);
        // Force a second genuine click while the first confirmation is held.
        // A disabled/busy affordance should not cause another PATCH or run.
        const runPoint=await run.boundingBox(); assert(runPoint);
        await page.mouse.click(runPoint.x+runPoint.width/2,runPoint.y+runPoint.height/2);
        await paint(page);
        if(writes.length!==1) {
          for(let i=0;i<held.length;i++) receipt(i,{title:'Run title'},{websocket:i===0});
          await waitAtLeast(runs,2);
          assert.fail('Run and blur emitted duplicate PATCH and duplicate actual rerun: '+JSON.stringify({writes,runs}));
        }
        assert.equal(await run.getAttribute('aria-busy'),'true');
        receipt(0,{title:'Run title'},{websocket:true});
        await count(runs,1); await page.waitForFunction(el=>el.getAttribute('aria-busy')!=='true',await run.elementHandle());
        assert.equal(writes.length,1);
        // A new title edit while a start is waiting must keep the newest
        // field and cancel that particular execution.
        await title.fill('Will not run'); await act(run); await count(writes,2);
        await title.fill('Newer title during save');
        receipt(1,{title:'Will not run'},{websocket:true});
        await paint(page);
        await page.waitForFunction(el=>el.getAttribute('aria-busy')!=='true',await run.elementHandle());
        assert.equal(await title.inputValue(),'Newer title during save');
        assert.equal(runs.length,1,'a stale configuration launched after newer editing');
        // The same pending/dirty node must not own a later selection.
        await prompt.focus(); await count(writes,3);
        // In a narrow workbench the inspector legitimately occludes the
        // neighboring card. Use its real Close action before navigating.
        if(zh) {
          await act(button(details,'关闭节点详情'));
          await details.waitFor({state:'hidden'});
          const collapse=button(page,'收起侧边栏');
          if(await collapse.isVisible()) await act(collapse);
          await act(button(page,'适应视图'));
          const card=page.getByTestId('rf__node-'+b.id);
          await page.waitForFunction(el=>{
            const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
            return el.contains(document.elementFromPoint(x,y));
          },await card.elementHandle());
        }
        await select(b);
        receipt(2,{title:'Newer title during save'},{websocket:true});
        await paint(page); assert.equal(await title.inputValue(),b.title);
        assert.equal(runs.length,1);
      }
      assert.deepEqual(errors,[]);
      console.log('Node config receipt',locale,scenario,{writes:writes.length,runs:runs.length});
    } finally {
      for(const h of held) h.resolve({status:503,json:{error:'cleanup'}});
      await page.close();
    }
  }
}
