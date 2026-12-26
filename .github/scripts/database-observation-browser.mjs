import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseDatabaseObservation(browser, { url, projectRoot = '/synthetic/workspace' }) {
  const failures = [];
  for (const locale of ['en-US', 'zh-CN']) {
    const zh = locale === 'zh-CN';
    const l = zh ? { open: '打开交互工作台：', expand: '展开侧边栏', collapse: '收起侧边栏', file: 'SQLite 文件', sql: 'SQL 查询', run: '执行 SQL',
      unresolved: '运行 SQL 以确认当前数据库的表', previous: '以下为先前结果，并非当前数据库或查询的已确认结果', legacy: '以下为未确认来源的先前结果', changed: 'SQL 或数据库已更改，请重新执行' }
      : { open: 'Open workbench: ', expand: 'Expand sidebar', collapse: 'Collapse sidebar', file: 'SQLite file', sql: 'SQL query', run: 'Run SQL',
        unresolved: 'Run SQL to confirm tables for this database', previous: 'Previous results, not confirmed for the current database or query', legacy: 'Previous results with unverified source', changed: 'SQL or database changed; run again' };
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh, isMobile: zh });
    const { settings } = await (await page.request.get(url + '/api/settings')).json();
    const now = Date.now(), A = 'inventory/archive.db', B = 'inventory/current.db', query = 'SELECT 1;';
    const project = {id:'qa-db-project',name:'QA synthetic SQLite',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now};
    const task = {id:'qa-db-task',projectId:project.id,title:'QA SQLite owner task',status:'idle',createdAt:now,updatedAt:now,model:'',archived:false,pinned:false,nodeCount:1,hasGraph:true};
    const node = {id:'qa-db-node',title:'QA SQLite observation',type:'tool',nodeKind:'tool',status:'completed',position:{x:80,y:100},userPositioned:true,activeTools:[],completedTools:[],tokensUsed:0,prompt:'Never execute',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000},toolConfig:{toolKind:'database',dbPath:A,sql:query}};
    const graph = {id:'qa-db-graph',taskId:task.id,title:task.title,repoPath:projectRoot,rootGoal:'Never execute',status:'idle',createdAt:now,updatedAt:now,nodes:[node],edges:[]};
    const makeObservation = (path, sql, table, value, options={}) => ({
      status:'ok', ports:[], logTail:[], consoleErrors:[], networkErrors:[], tables:table ? [{name:table,columns:['value']}] : [],
      columns:['value'], rows:value ? [[value]] : [], rowCount:value ? 1 : 0, updatedAt:Date.now(),
      databaseObservation:{id:randomUUID(),taskId:task.id,graphId:graph.id,graphCreatedAt:graph.createdAt,nodeId:node.id,
        target:hash(['sqlite-target-v1',path.trim(),projectRoot,'','']),query:hash(['sqlite-query-v1',sql.trim()])}, ...options,
    });
    node.toolSnapshot = makeObservation(A,query,'archive_only','ARCHIVE ROW');
    const records=[], errors=[], denied=[], sockets=new Map();
    let holdPatch, rejectPatch=false;
    page.on('pageerror', e=>errors.push(e.message));
    await page.routeWebSocket('**/ws', socket => {
      sockets.set(socket,null); socket.onMessage(raw=>{const e=JSON.parse(String(raw));if(e.type==='subscribe')sockets.set(socket,e.taskId);});
      socket.onClose(()=>sockets.delete(socket));
    });
    const publish = () => {
      graph.updatedAt=Date.now();
      for(const [socket,id] of sockets) if(id===task.id) socket.send(JSON.stringify({type:'graph.patched',taskId:task.id,graphId:graph.id,timestamp:graph.updatedAt,upsertNodes:[node]}));
    };
    const path='/api/tasks/'+task.id+'/nodes/'+node.id;
    await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
      const req=route.request(), p=new URL(req.url()).pathname, method=req.method();
      if(method==='GET'){
        if(p==='/api/settings')return route.fulfill({json:{settings:{...settings,locale,filePickerProvider:'orkeva',appearance:{...settings.appearance,startupBehavior:'new_task',reduceMotion:true}}}});
        if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
        if(p==='/api/projects/'+project.id)return route.fulfill({json:{project}});
        if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
        if(p==='/api/tasks/'+task.id)return route.fulfill({json:{task,project,graph,messages:[],runs:{},chatRevision:0}});
        if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
        if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
        if(p.endsWith('/messages'))return route.fulfill({json:{messages:[],revision:0}});
        return route.continue();
      }
      if(method==='PATCH'&&p===path){
        const body=req.postDataJSON(); records.push({method,body});
        const deferred=holdPatch; holdPatch=undefined;
        if(deferred){deferred.arrive.resolve(body);await deferred.release.promise;}
        if(rejectPatch || !body.expectedDatabase)return route.fulfill({status:503,json:{error:'Synthetic failure; never execute SQLite'}});
        node.toolConfig=body.toolConfig; publish();return route.fulfill({json:{node}});
      }
      if(method==='POST'&&p===path+'/tool/run'){
        const body=req.postDataJSON(); records.push({method,body});
        // All responses are synthetic; never run SQLite.
        node.toolConfig={toolKind:'database',dbPath:body.dbPath,sql:body.sql};
        node.toolSnapshot=makeObservation(body.dbPath,body.sql,body.dbPath===A?'archive_only':body.dbPath===B?'current_only':null,
          body.dbPath===A?'ARCHIVE ROW':body.dbPath===B?'CURRENT ROW':null);
        publish();return route.fulfill({json:{snapshot:node.toolSnapshot}});
      }
      if(method==='PATCH'&&p.endsWith('/graph/positions'))return route.fulfill({json:{ok:true}});
      denied.push([method,p]);return route.fulfill({status:409,json:{error:'Synthetic test blocks real operations'}});
    });
    const open=async()=>{
      const sidebar=page.locator('#workbench-sidebar');
      if(!await sidebar.isVisible())await btn(page,l.expand).click();
      const taskRow=btn(sidebar,task.title);
      if(!await taskRow.isVisible())await btn(sidebar,project.name).click();
      await taskRow.click();
      const card=page.getByTestId('rf__node-'+node.id);await card.getByText(node.title,{exact:true}).waitFor();
      if(zh&&await btn(page,l.collapse).isVisible())await btn(page,l.collapse).click();
      await btn(card,l.open+node.title).filter({hasText:zh?'打开交互工作台':'Open workbench'}).click();
      const dialog=page.getByRole('dialog',{name:node.title,exact:true});
      await dialog.waitFor();
      return {dialog,file:dialog.getByRole('textbox',{name:l.file,exact:true}),sql:dialog.getByRole('textbox',{name:l.sql,exact:true}),run:btn(dialog,l.run)};
    };
    const hitClick=async button=>{
      await button.scrollIntoViewIfNeeded();
      const rect=await button.boundingBox();assert(rect);
      const point={x:rect.x+rect.width/2,y:rect.y+rect.height/2};
      assert(await button.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),point),'exact table center not hittable');
      await page.mouse.click(point.x,point.y); await paint(page);
    };
    const waitRecords=async n=>{await page.waitForFunction(()=>true);const until=Date.now()+5000;while(records.length<n&&Date.now()<until)await new Promise(r=>setTimeout(r,10));assert.equal(records.length,n);};
    const waitEnabled=async button=>await page.waitForFunction(el=>!el.disabled&&el.getAttribute('aria-disabled')!=='true',await button.elementHandle());
    try{
      await page.goto(url,{waitUntil:'domcontentloaded'});let ui=await open();
      const oldTable=ui.dialog.getByRole('button',{name:/^archive_only(?:\s+value)?$/});await oldTable.waitFor();await waitEnabled(oldTable);
      const original = node.toolSnapshot.databaseObservation;
      await ui.file.fill(B); await paint(page);
      await hitClick(oldTable);
      assert.equal(records.length,0,locale+' old table dispatched on new database path: '+JSON.stringify(records));
      assert(await oldTable.isDisabled());await ui.dialog.getByText(l.unresolved,{exact:true}).waitFor();
      await ui.dialog.getByText(l.previous,{exact:true}).waitFor();
      assert.equal(await ui.sql.inputValue(),query);assert(await ui.run.isEnabled());
      assert(await ui.dialog.getByText('ARCHIVE ROW',{exact:true}).isVisible());
      // Direct explicit SQL on B remains possible and establishes a fresh B schema.
      const explicit='SELECT value FROM current_only;';
      await ui.sql.fill(explicit);await ui.run.click();await waitRecords(2);
      assert.deepEqual(records[0].body.toolConfig,{toolKind:'database',dbPath:B,sql:explicit});
      assert.equal(records[0].body.expectedDatabase.observationId,undefined);
      assert.equal(records[1].body.expectedDatabase.target,hash(['sqlite-target-v1',B,projectRoot,'','']));
      const table=ui.dialog.getByRole('button',{name:/^current_only(?:\s+value)?$/});await table.waitFor();await waitEnabled(table);
      assert.equal(await oldTable.count(),0);await ui.dialog.getByText('CURRENT ROW',{exact:true}).waitFor();
      const bObs=node.toolSnapshot.databaseObservation;
      // Explicitly activate a proven current table from a different SQL draft.
      await ui.sql.fill('SELECT 42;');await hitClick(table);await waitRecords(4);
      assert.equal(records[2].body.toolConfig.sql,'SELECT * FROM "current_only" LIMIT 50;');
      assert.equal(records[2].body.expectedDatabase.observationId,bObs.id);
      assert.equal(records[3].body.expectedDatabase.observationId,bObs.id);
      await waitEnabled(table);
      // A later editor change while PATCH is held must not trigger a stale POST.
      holdPatch={arrive:Promise.withResolvers(),release:Promise.withResolvers()};const h=holdPatch;
      await ui.sql.fill('SELECT 123;');await ui.run.click();await h.arrive.promise;
      assert(await table.isDisabled());
      await ui.file.fill(A);await ui.sql.fill('SELECT 456;');h.release.resolve();
      await ui.dialog.getByRole('alert').filter({hasText:l.changed}).waitFor();
      assert.equal(records.length,5);assert.equal(await ui.file.inputValue(),A);assert.equal(await ui.sql.inputValue(),'SELECT 456;');
      assert(await table.isDisabled());
      // A rejected explicit save is not a new confirmed observation.
      rejectPatch=true;await ui.run.click();await waitRecords(6);
      await ui.dialog.getByRole('alert').filter({hasText:zh?'执行失败':'Execution failed'}).waitFor();
      assert.equal(records.length,6);assert(await table.isDisabled());rejectPatch=false;
      // A successful explicit refresh can establish a real empty schema.
      await ui.file.fill('inventory/empty.db');await ui.sql.fill('SELECT 0;');await ui.run.click();await waitRecords(8);
      await ui.dialog.getByText(zh?'数据表 (0)':'Tables (0)',{exact:true}).waitFor();assert.equal(await table.count(),0);
      // A legacy snapshot survives reload as readable history but grants no table action.
      node.toolConfig={toolKind:'database',dbPath:B,sql:query};
      node.toolSnapshot={...makeObservation(A,query,'archive_only','LEGACY ROW'),databaseObservation:undefined};publish();
      await page.reload({waitUntil:'domcontentloaded'});ui=await open();
      const legacy=ui.dialog.getByRole('button',{name:/^archive_only(?:\s+value)?$/});await legacy.waitFor();assert(await legacy.isDisabled());await hitClick(legacy);
      assert.equal(records.length,8);await ui.dialog.getByText(l.legacy,{exact:true}).waitFor();await ui.dialog.getByText('LEGACY ROW',{exact:true}).waitFor();
      assert.notEqual(original.id,bObs.id);assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
      console.log(locale,'GREEN database observation path/query, exact quick SQL target, held edit, rejected save, empty and legacy; 8 synthetic requests');
    } catch(error) {failures.push(locale+': '+error);console.error(locale,'RED',String(error),JSON.stringify(records));console.error(await page.locator('[role=dialog]').ariaSnapshot().catch(()=>''));}
    finally {holdPatch?.release.resolve();await page.close();}
  }
  assert.deepEqual(failures,[]);
}
