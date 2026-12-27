import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const code = 'SyntheticCode_' + 'W'.repeat(1900);
const columns = Array.from({ length: 18 }, (_, i) => 'SyntheticColumn' + i);
const apiHref = 'https://docs.example.invalid/api/render_(task)/options';
const table = ['| ' + columns.join(' | ') + ' |', '| ' + columns.map(() => '---').join(' | ') + ' |',
  '| ' + ['[Fixture nested link](https://fixture.invalid)', ...columns.slice(1)].join(' | ') + ' |'].join('\n');
const markdown = ['### Synthetic Heading', '', '```ts', code, '```', '',
  '```text', 'short fence', '```', '', table, '', '| A | B |', '| -- | -- |', '| [Short nested link](https://fixture.invalid) | C |', `| [API *reference*](${apiHref}) | C |`,
  '', '###### Last heading'].join('\n');
const testOutput = Array.from({ length: 120 }, (_, i) => String(i) + ': ' + 'W'.repeat(1100)).join('\n');
const preMetrics = el => ({ width: el.clientWidth, scrollWidth: el.scrollWidth, height: el.clientHeight,
  scrollHeight: el.scrollHeight, x: el.scrollLeft, y: el.scrollTop, tabIndex: el.tabIndex });
const metrics = locator => locator.evaluate(preMetrics);

export async function exerciseMarkdownReading(browser, { url, projectRoot }, { legacy = false } = {}) {
  for (const [locale,width] of [['en-US',1280], ['zh-CN',392]]) {
    const zh = locale === 'zh-CN', page = await makeIsolatedPage(browser, url, { locale, viewport: { width, height: 850 }, hasTouch: zh });
    const now = Date.now(), project = { id: 'qa-markdown-project', name: 'Synthetic reading project', repoPath: projectRoot, description: '', instructions: '',
      defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2, createdAt: now, updatedAt: now };
    const task = { id: 'qa-markdown-chat', title: 'Synthetic reading chat', projectId: project.id, status: 'idle', archived: false, pinned: false,
      model: '', nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now };
    const canvasTask = { ...task, id: 'qa-reading-canvas', title: 'Synthetic readings canvas', nodeCount: 2, hasGraph: true };
    const node = { id: 'qa-reading-node', title: 'Synthetic node', type: 'code', nodeKind: 'process', status: 'completed', prompt: 'Never execute',
      position: { x: 130, y: 120 }, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      artifact: { summary: 'Synthetic artifact', decisions: [], openQuestions: [], filesChanged: 2, insertions: 0, deletions: 0,
        testResult: { command: 'Never execute synthetic command', exitCode: 0, output: testOutput },
        files: [{ path: 'long.txt', snippet: testOutput }, { path: 'short.txt', snippet: 'short snippet' }] } };
    const artifact={...node,id:'qa-reading-artifact',title:'Synthetic document',type:'artifact',nodeKind:'artifact',
      position:{x:520,y:120},config:{...node.config,inheritGoal:false},artifact:undefined,artifactEntity:{kind:'document',content:'```ts\n'+code+'\n```',activeVersion:1,revisions:[]}};
    const graph = { id: 'qa-reading-graph', taskId: canvasTask.id, title: canvasTask.title, rootGoal: code, repoPath: projectRoot,
      status: 'idle', nodes: [node,artifact], edges: [], createdAt: now, updatedAt: now };
    const messages = [{ id: 'msg-a', taskId:task.id, role:'assistant', content: markdown, eventKind:'message', toolSteps:[], attachments:[], actionCards:[], createdAt:now }];
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const { settings } = await (await page.request.get(url+'/api/settings')).json();
      const keymap = {version:1, user:['ArrowRight','End'].map((combo,index)=>({ op:'bind',
        binding: { id:'qa-reading-'+index, commandId:'searchEverywhere', scope:'global', combo, priority:900 } })), profiles:[],workspaces:[],macros:[]};
      await page.routeWebSocket('**/ws', socket=>socket.onMessage(()=>{}));
      await page.route('**/api/**', route=>{
        const req=route.request(), p=new URL(req.url()).pathname;
        if(req.method()!=='GET') { writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'Synthetic; all writes blocked'}}); }
        const data=p==='/api/settings'?{settings:{...settings,locale,keybindings:{},keymap,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}
          :p==='/api/projects'?{projects:[project]}:p==='/api/projects/'+project.id?{project}
          :p==='/api/tasks'?{tasks:[task,canvasTask]}:p==='/api/tasks/'+task.id?{task,project,graph:null,messages,runs:{},chatRevision:1}
          :p==='/api/tasks/'+canvasTask.id?{task:canvasTask,project,graph,messages:[],runs:{},chatRevision:0}
          :p==='/api/tasks/'+task.id+'/messages'?{messages,revision:1}:{};
        return route.fulfill({json:data});
      });
      await page.goto(url,{waitUntil:'domcontentloaded'});
      const sidebar=page.locator('#workbench-sidebar');
      const search=page.getByRole('dialog',{name:zh?'随处搜索':'Search Everywhere',exact:true});
      const visit=async selected=>{
        const row=btn(sidebar,selected.title), expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
        if(await expand.isVisible())await expand.click();
        if(!await row.isVisible())await btn(sidebar,project.name).click();
        await row.click();
      };
      await visit(task);
      const copy = i=>btn(page,zh?`复制第 1 条回复中的第 ${i} 个代码块`:`Copy code block ${i} in reply 1`);
      const region = (name)=>page.getByRole('region',{name,exact:true});
      const long=legacy?page.locator('pre').filter({hasText:code}):region(zh?'阅读第 1 条回复中的第 1 个代码块':'Read code block 1 in reply 1');
      await long.waitFor(); assert((await metrics(long)).scrollWidth>(await metrics(long)).width*4);
      await copy(1).waitFor();await copy(1).focus();await focused(page,copy(1));await page.keyboard.press('Tab');await focused(page,long);
      if(legacy){
        assert.equal(await page.getByRole('heading',{name:'Synthetic Heading',level:3}).count(),0);
        await page.keyboard.press('ArrowRight');await search.waitFor();assert.equal((await metrics(long)).x,0);
        console.log('RED',locale,width,'global shortcut captured actual long-code focus and heading missing');continue;
      }
      assert.equal(await page.getByRole('heading',{name:'Synthetic Heading',level:3}).count(),1);
      assert.equal(await page.getByRole('heading',{name:'Last heading',level:6}).count(),1);
      assert((await page.getByRole('heading',{name:'Synthetic Heading',level:3}).ariaSnapshot()).includes('[level=3]'));
      assert.equal(await long.locator('pre > code').textContent(),code);
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(el=>el.scrollLeft>0 && document.activeElement===el,await long.elementHandle());
      assert.equal(await search.count(),0);
      // A fitting code block remains outside the Tab order. The next actual
      // short fence's Copy then advances to the overflowing table viewport.
      await page.keyboard.press('Tab');await focused(page,copy(2));
      const short=region(zh?'阅读第 1 条回复中的第 2 个代码块':'Read code block 2 in reply 1');
      assert.equal((await metrics(short)).tabIndex,-1);
      const tableRegion=region(zh?'阅读第 1 条回复中的第 1 个表格':'Read table 1 in reply 1');
      await page.keyboard.press('Tab');await focused(page,tableRegion);
      const tm=await metrics(tableRegion);assert(tm.scrollWidth>tm.width);
      assert.equal(await tableRegion.getByRole('table').count(),1);
      await page.keyboard.press('ArrowRight');await page.waitForFunction(el=>el.scrollLeft>0,await tableRegion.elementHandle());
      assert.equal(await search.count(),0);
      await page.keyboard.press('Tab');await focused(page,tableRegion.getByRole('link',{name:'Fixture nested link',exact:true}));
      const shortTable=region(zh?'阅读第 1 条回复中的第 2 个表格':'Read table 2 in reply 1');
      assert.equal((await metrics(shortTable)).tabIndex,-1);
      await page.keyboard.press('Tab');await focused(page,shortTable.getByRole('link',{name:'Short nested link',exact:true}));
      const apiLink = shortTable.getByRole('link', { name: 'API reference', exact: true });
      await page.keyboard.press('Tab');await focused(page,apiLink);
      assert.equal(await apiLink.getAttribute('href'), apiHref);
      assert.equal(await apiLink.locator('em').textContent(), 'reference');
      assert.equal(await apiLink.locator('..').textContent(), 'API reference');
      assert((await apiLink.ariaSnapshot()).includes(apiHref));
      // Reading ownership must not suppress the user's global key everywhere.
      await copy(1).focus();await page.keyboard.press('ArrowRight');await search.waitFor();
      await page.keyboard.press('Escape');await search.waitFor({state:'hidden'});
      // Independently owned vertical and horizontal inspector output.
      await visit(canvasTask);const card=page.getByTestId('rf__node-'+node.id);await card.waitFor();
      const collapse=btn(page,zh?'收起侧边栏':'Collapse sidebar');
      if(await collapse.isVisible())await collapse.click();
      const fit=btn(page,zh?'适应视图':'Fit view');if(await fit.isVisible())await fit.click();
      await card.click();const inspector=page.locator('.orkeva-canvas-inspector-slot');
      const output=inspector.getByRole('region',{name:zh?'测试命令输出':'Test command output',exact:true});await output.waitFor();
      const om=await metrics(output);assert(om.scrollWidth>om.width*2 && om.scrollHeight>om.height*2);
      const close=btn(inspector,zh?'关闭节点详情':'Close node details');await close.focus();
      for(let i=0;i<40 && !(await output.evaluate(el=>document.activeElement===el));i++)await page.keyboard.press('Tab');
      await focused(page,output);await page.keyboard.press('ArrowRight');
      await page.waitForFunction(el=>el.scrollLeft>0,await output.elementHandle());
      await page.keyboard.press('End');await page.waitForFunction(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-2,await output.elementHandle());
      assert.equal(await search.count(),0);assert.equal(await output.locator('pre').textContent(),testOutput);
      const shortSnippet=inspector.getByRole('region',{name:zh?'文件片段：short.txt':'File snippet: short.txt',exact:true});
      assert.equal((await metrics(shortSnippet)).tabIndex,-1);
      const contextTab=inspector.getByText(zh?'上下文':'Context',{exact:true});
      await contextTab.click();
      const xmlToggle=btn(inspector,'XML'); await xmlToggle.click();await xmlToggle.focus();
      const xml=inspector.getByRole('region',{name:zh?'下次输入的 XML 预览':'Next input XML preview',exact:true});
      assert((await metrics(xml)).scrollWidth>(await metrics(xml)).width*2);
      await page.keyboard.press('Tab');await focused(page,xml);
      await page.keyboard.press('ArrowRight');await page.waitForFunction(el=>el.scrollLeft>0,await xml.elementHandle());
      assert.equal(await search.count(),0);
      assert.match(await xml.locator('pre').textContent(),/root_goal="SyntheticCode_/);
      await close.click();await close.waitFor({state:'hidden'});
      // Artifact document uses the same renderer inside a draggable Canvas node.
      // Exercise its real selected-node keyboard owner (not an isolated div).
      const docCard=page.getByTestId('rf__node-'+artifact.id);
      await fit.click();await docCard.getByText('Synthetic document',{exact:true}).click();
      await page.waitForFunction(el=>el.classList.contains('selected'),await docCard.elementHandle());
      const docCopy=btn(docCard,zh?'复制Synthetic document中的第 1 个代码块':'Copy code block 1 in Synthetic document');
      await docCopy.focus();await page.keyboard.press('Tab');
      const docReader=docCard.getByRole('region',{name:zh?'阅读Synthetic document中的第 1 个代码块':'Read code block 1 in Synthetic document',exact:true});
      await focused(page,docReader); const originalPosition=await docCard.evaluate(el=>el.style.transform);
      await page.keyboard.press('ArrowRight');await page.waitForFunction(el=>el.scrollLeft>0,await docReader.elementHandle());
      assert.equal(await docCard.evaluate(el=>el.style.transform),originalPosition);
      assert.equal(await search.count(),0);
      // Artifact does not inherit the long root goal: its XML is genuinely
      // short and must not introduce a Tab stop.
      await inspector.getByText(zh?'上下文':'Context',{exact:true}).click();
      const docXml=inspector.getByRole('region',{name:zh?'下次输入的 XML 预览':'Next input XML preview',exact:true});
      if(!await docXml.isVisible())await btn(inspector,'XML').click();
      await docXml.waitFor(); assert.equal((await metrics(docXml)).tabIndex,-1);
      await close.click();await close.waitFor({state:'hidden'});
      await docCard.focus();await page.keyboard.press('ArrowRight');await search.waitFor();await page.keyboard.press('Escape');await search.waitFor({state:'hidden'});
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
      console.log('GREEN',locale,width,'native reading focus, real scroll, heading levels, links, ordinary global shortcut and inspector axes');
    }finally{await page.close();}
  }
}
