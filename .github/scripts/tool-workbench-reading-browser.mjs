import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const rows = tag => Array.from({ length: 120 }, (_, i) => tag + ' ' + i + ' ' + 'x'.repeat(500));
const metrics = locator => locator.evaluate(el => ({ x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth,
  h: el.clientHeight, sw: el.scrollWidth, sh: el.scrollHeight, tab: el.tabIndex }));
const bottom = value => value.sh - value.h - value.y <= 2;

export async function exerciseToolWorkbenchReading(browser, { url, projectRoot }, locale, legacy = false) {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 800 },
    hasTouch: zh, isMobile: zh, deviceScaleFactor: 1 });
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const now = Date.now(), project = { id: 'qa-reading-project', name: 'QA reading project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 4, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const config = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };
  const kinds = ['terminal', 'http_client', 'database', 'replacement'];
  const names = { terminal: zh ? '终端输出' : 'Terminal output', http_client: zh ? 'HTTP 响应' : 'HTTP response',
    database: zh ? '数据库查询结果' : 'Database query results', replacement: zh ? '终端输出' : 'Terminal output' };
  const details = kinds.map(kind => {
    const toolKind = kind === 'replacement' ? 'terminal' : kind, title = 'QA ' + kind;
    const snapshot = { status: 'ok', logTail: [], ports: [], consoleErrors: [], networkErrors: [], updatedAt: now };
    if (toolKind === 'terminal') Object.assign(snapshot, { sessionId: 'session-' + kind, status: 'running', logTail: rows(kind) });
    if (toolKind === 'http_client') Object.assign(snapshot, { httpStatus: 200, latencyMs: 10, responsePreview: rows(kind).join('\n') });
    if (toolKind === 'database') Object.assign(snapshot, { columns: Array.from({length:12},(_,i)=>'column-'+i),
      rows: Array.from({length:120},(_,i)=>Array.from({length:12},(_,j)=>'synthetic-'+i+'-'+j+'-'+'x'.repeat(16))) });
    const node = { id: 'same-reader-node', title, type: 'tool', nodeKind: 'tool', status: 'completed',
      position: { x: 50, y: 50 }, config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      prompt: 'Never execute', toolConfig: { toolKind, command: 'never execute', method: 'GET', url: 'http://127.0.0.1:1',
        dbPath: 'synthetic-unused.sqlite', sql: 'Never execute' }, toolSnapshot: snapshot };
    const task = { id: 'qa-reader-'+kind, projectId: project.id, title: 'QA task '+kind, model: '', status: 'idle',
      nodeCount: 1, hasGraph: true, archived: false, pinned: false, createdAt: now, updatedAt: now };
    return { task, project, graph: { id:task.id+'-graph',taskId:task.id,title:task.title,repoPath:projectRoot,rootGoal:'Never execute',
      status:'idle',nodes:[node],edges:[],createdAt:now,updatedAt:now },messages:[],chatRevision:0,runs:{} };
  });
  const blocked = [], errors = [], sockets = new Map();
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/ws', socket => {
    sockets.set(socket, null);
    socket.onMessage(raw => { const event = JSON.parse(String(raw)); if (event.type === 'subscribe') sockets.set(socket, event.taskId); });
    socket.onClose(() => sockets.delete(socket));
  });
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      blocked.push([request.method(),path]);
      return route.fulfill({status:409,json:{error:'Synthetic reader denies every mutation'}});
    }
    const detail = details.find(item => path === '/api/tasks/'+item.task.id);
    const data = path === '/api/settings' ? {settings:{...settings,locale,filePickerProvider:'orkeva',keybindings:{},
      keymap:{version:1,user:['ArrowRight','PageUp'].map((combo,i)=>({op:'bind',binding:{id:'qa-read-'+i,commandId:'searchEverywhere',scope:'global',combo,allowWithModal:true,priority:900}})),profiles:[],workspaces:[]},
      appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}
      : path === '/api/projects' ? {projects:[project]} : path === '/api/projects/'+project.id ? {project}
      : path === '/api/tasks' ? {tasks:details.map(d=>d.task)} : detail || (path.endsWith('/messages')?{messages:[],revision:0}:null);
    return data ? route.fulfill({json:data}) : route.continue();
  });
  const sidebar = page.locator('#workbench-sidebar');
  const open = async detail => {
    if (!await sidebar.isVisible()) await button(page, zh?'展开侧边栏':'Expand sidebar').click();
    const taskButton = button(sidebar, detail.task.title);
    if (!await taskButton.isVisible()) await button(sidebar,project.name).click();
    await taskButton.click();
    const n = detail.graph.nodes[0], card = page.getByTestId('rf__node-'+n.id);
    await card.getByText(n.title,{exact:true}).waitFor();
    if (zh) await button(page,zh?'收起侧边栏':'Collapse sidebar').click();
    await button(card,(zh?'打开交互工作台：':'Open workbench: ')+n.title).filter({hasText:zh?'打开交互工作台':'Open workbench'}).click();
    const dialog = page.getByRole('dialog',{name:n.title,exact:true});
    await dialog.waitFor();
    return dialog;
  };
  const close = async dialog => {
    await button(dialog,zh?'关闭':'Close').click();
    await dialog.waitFor({state:'hidden'});
  };
  const tabCycle = async (dialog, locator) => {
    assert(await locator.count()===1);
    // Start from the dialog's actual initial/current focus and use genuine
    // Tab events, never focus the reading region programmatically.
    for (let i=0; i<12; ++i) {
      await page.keyboard.press('Tab');
      if (await locator.evaluate(el=>el===document.activeElement)) return true;
    }
    return false;
  };
  const publish = async (detail, patch, match) => {
    const node = detail.graph.nodes[0];
    node.toolSnapshot = {...node.toolSnapshot,...patch,updatedAt:Date.now()};
    assert([...sockets.values()].includes(detail.task.id),'synthetic task subscription never mounted');
    for (const [socket,task] of sockets) if(task===detail.task.id) socket.send(JSON.stringify({type:'graph.patched',taskId:task,
      graphId:detail.graph.id,timestamp:Date.now(),upsertNodes:[node]}));
    await match.waitFor(); await paint(page);
  };
  const settleOffset = async (locator, property) => {
    // Chromium's native keys may animate even with reduced CSS motion.
    await locator.evaluate((el,property)=>new Promise(resolve=>{
      let last=el[property], still=0;
      function frame(){
        const next=el[property];
        still=next===last?still+1:0; last=next;
        if(still>=5) resolve(); else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }),property);
    await paint(page);
  };
  const waitOffset = async (locator, property, previous, direction=1) => {
    await page.waitForFunction(({el,property,previous,direction})=>direction*(el[property]-previous)>1,
      {el:await locator.elementHandle(),property,previous,direction});
    await settleOffset(locator,property);
  };
  try {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    for (let i=0;i<details.length;i++) {
      const detail=details[i], kind=kinds[i], dialog=await open(detail);
      await paint(page);
      const region=dialog.getByRole('region',{name:names[kind],exact:true});
      if(legacy) {
        const raw=kind==='database'?dialog.locator('table').locator('..'):dialog.locator('pre');
        const size=await metrics(raw);
        assert(size.sw>size.w&&size.sh>size.h,JSON.stringify(size));
        const reached=await tabCycle(dialog,raw);
        assert.equal(await region.count(),0,'baseline unexpectedly exposes named reading region');
        let after=size, search=false;
        if(reached) {
          await page.keyboard.press('ArrowRight');
          await paint(page);
          after=await metrics(raw);
          const palette=page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere'});
          search=await palette.isVisible();
          assert(search&&after.x===size.x,'baseline unexpectedly preserved the native ArrowRight gesture');
          if(search) { await page.keyboard.press('Escape'); await palette.waitFor({state:'hidden'}); }
        }
        console.log('RED',locale,kind,JSON.stringify({size,reached,after,search}),
          reached ? 'implicit Tab but global key stolen; named shared reading region missing' : '12 Tabs never reached overflow; named region missing');
        await close(dialog);continue;
      }
      await region.waitFor();
      await page.waitForFunction(el=>el.tabIndex===0,await region.elementHandle());
      const size=await metrics(region);
      assert(size.sw>size.w&&size.sh>size.h,JSON.stringify(size));
      if(kind==='database') {
        assert.equal(await region.getByRole('table').count(),1);
        assert.equal(await region.getByRole('columnheader').count(),12);
        assert.equal(await region.getByRole('row').count(),121);
        if(zh) assert(size.w>=200,'narrow database result left too little reading width');
      } else assert.equal(await region.locator('pre').count(),1);
      assert.match(await region.ariaSnapshot(), /region/);
      assert(await tabCycle(dialog,region),'overflow reading region absent from modal Tab order');
      const initial=await metrics(region);
      await page.keyboard.press('ArrowRight');
      await waitOffset(region,'scrollLeft',initial.x);
      assert.equal(await page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere'}).count(),0);
      if(kind==='terminal'||kind==='replacement') {
        assert(bottom(await metrics(region)),'terminal should open at newest output');
        await page.keyboard.press('PageUp');
        await waitOffset(region,'scrollTop',initial.y,-1);
        const up=await metrics(region);
        assert(!bottom(up));
        if(kind==='terminal') {
          const old=detail.graph.nodes[0].toolSnapshot.logTail;
          let tail=[...old];
          for(let sample=0;sample<2;sample++){
            const text='added while reading '+sample; tail.push(text);
            await publish(detail,{logTail:[...tail]},region.getByText(text,{exact:false}));
            const retained=await metrics(region);
            assert(Math.abs(retained.y-up.y)<=2&&!bottom(retained),'stream stole user reading position');
            assert.equal(retained.x,up.x,'stream reset horizontal reading');
            console.log('reading retained',locale,JSON.stringify({sample,up,retained}));
          }
          await page.keyboard.press('End');
          await page.waitForFunction(el=>el.scrollHeight-el.clientHeight-el.scrollTop<=2,await region.elementHandle());
          await settleOffset(region,'scrollTop');
          const pinned=await metrics(region);
          assert(bottom(pinned),'End did not complete before streaming');
          for(let sample=0;sample<2;sample++){
            const text='added at end '+sample;tail.push(text);
            await publish(detail,{logTail:[...tail]},region.getByText(text,{exact:false}));
            const followed=await metrics(region);
            assert(bottom(followed),'pinned terminal did not follow new output: '+JSON.stringify({pinned,followed}));
            assert.equal(followed.x,pinned.x,'following tail altered horizontal reading');
            console.log('reading followed',locale,JSON.stringify({sample,pinned,followed}));
          }
          await publish(detail,{sessionId:'new-session',logTail:rows('new-session')},region.getByText('new-session 119',{exact:false}));
          const reset=await metrics(region);
          assert(bottom(reset)&&reset.x===0,'new runtime inherited old horizontal/progress');
        }
      } else {
        await page.keyboard.press('PageDown');
        await waitOffset(region,'scrollTop',initial.y);
        assert.equal(await page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere'}).count(),0);
      }
      if(kind==='database') await page.keyboard.press('Home');
      // When this document becomes short, no additional tab stop is retained.
      const short=kind==='database'?{columns:['short'],rows:[['tiny']]}:kind==='http_client'?{responsePreview:'tiny response'}:{logTail:['tiny terminal']};
      await publish(detail,short,region.getByText(/tiny/));
      await page.waitForFunction(el=>el.tabIndex===-1,await region.elementHandle());
      assert.equal(await tabCycle(dialog,region),false);
      if(kind==='terminal') {
        await publish(detail,{logTail:rows('long-again')},region.getByText('long-again 119',{exact:false}));
        await page.waitForFunction(el=>el.tabIndex===0,await region.elementHandle());
        assert(await tabCycle(dialog,region),'long update did not restore native reading target');
        const long=await metrics(region);
        await page.keyboard.press('ArrowRight');await waitOffset(region,'scrollLeft',long.x);
        await page.keyboard.press('PageUp');await waitOffset(region,'scrollTop',long.y,-1);
        assert(!bottom(await metrics(region)),'old node must have an actual displaced reader before switching');
      }
      console.log('GREEN',locale,kind,JSON.stringify(size),'actual Tab, native axes, AX, short content skips tab');
      await close(dialog);
      if(kind==='terminal') {
        // Replace only the node identity in the same task/graph, using the
        // same position so this is also a real visible action at narrow width.
        const previous=detail.graph.nodes[0];
        const nextNode={...previous,id:'new-reader-node',title:'QA new node',
          toolSnapshot:{...previous.toolSnapshot,sessionId:'node-replacement',logTail:rows('new-node')}};
        detail.graph.nodes=[nextNode];
        for(const [socket,task] of sockets) if(task===detail.task.id) socket.send(JSON.stringify({type:'graph.patched',taskId:task,
          graphId:detail.graph.id,timestamp:Date.now(),removeNodeIds:[previous.id],upsertNodes:[nextNode]}));
        const card=page.getByTestId('rf__node-'+nextNode.id);
        await card.getByText(nextNode.title,{exact:true}).waitFor();
        await button(card,(zh?'打开交互工作台：':'Open workbench: ')+nextNode.title).filter({hasText:zh?'打开交互工作台':'Open workbench'}).click();
        const reopened=page.getByRole('dialog',{name:nextNode.title,exact:true});
        const nextReader=reopened.getByRole('region',{name:names.terminal,exact:true});
        await nextReader.waitFor();
        await page.waitForFunction(el=>el.tabIndex===0,await nextReader.elementHandle());
        const reset=await metrics(nextReader);
        assert(bottom(reset)&&reset.x===0,'new node inherited earlier reader position');
        assert(await tabCycle(reopened,nextReader));
        await close(reopened);
      }
    }
    assert.deepEqual(blocked,[]);
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
}
