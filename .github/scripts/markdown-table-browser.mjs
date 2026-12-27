import assert from 'node:assert/strict';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const join=(...lines)=>lines.join('\n');
const input=join('| Filter | Owner |','| --- | --- |','| `draft\\|ready` | Dana |');
const complex=join('More table cases','',
  '| Source\\|Kind | **Owner** |',':--- | ---:',
  '| `a\\|b` | **A\\|B** |','| even\\\\| Dana |','| odd\\\\\\|value | Pat |',
  'only left','| left | right | surplus |','| boundary | ending\\|',
  '| ``a`b\\|c`` | literal\\|pipe |','# After table','',
  '| Mismatch | Still text |','| --- |','| not a table |','');
const fenced=join('Fenced example','','````markdown',input,'````');
const expectedRows=[['a|b','A|B'],['even\\','Dana'],['odd\\|value','Pat'],['only left',''],['left','right'],['boundary','ending|'],['a`b|c','literal|pipe']];
export async function exerciseMarkdownTable(browser,{url,projectRoot},{legacy=false,output}={}){
 for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
  const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:850},deviceScaleFactor:1});
  const {settings}=await(await page.request.get(url+'/api/settings')).json();
  const now=Date.now(),project={id:'qa-table-project',name:'Synthetic table project',repoPath:projectRoot,description:'',instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now};
  const task={id:'qa-table-task',title:'Synthetic Markdown table chat',projectId:project.id,status:'idle',archived:false,pinned:false,model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now};
  const messages=(legacy?[input]:[input,complex,fenced]).map((content,i)=>({id:'qa-table-'+i,taskId:task.id,role:'assistant',content,eventKind:'message',toolSteps:[],attachments:[],actionCards:[],createdAt:now+i}));
  const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.addInitScript(()=>{window.qaTableCopies=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(text){window.qaTableCopies.push(text);}}});});
   await page.routeWebSocket('**/ws',s=>s.onMessage(()=>{}));
   await page.route('**/api/**',route=>{const q=route.request(),p=new URL(q.url()).pathname;
    if(q.method()!=='GET'){writes.push([q.method(),p]);return route.fulfill({status:409,json:{error:'Synthetic blocks writes'}});}
    return route.fulfill({json:p==='/api/settings'?{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}
      :p==='/api/projects'?{projects:[project]}:p==='/api/projects/'+project.id?{project}:p==='/api/tasks'?{tasks:[task]}
      :p==='/api/tasks/'+task.id?{task,project,graph:null,messages,runs:{},chatRevision:messages.length}
      :p==='/api/tasks/'+task.id+'/messages'?{messages,revision:messages.length}
      :p==='/api/providers'?{providers:[]}:p==='/api/providers/presets'?{presets:[]}:p==='/api/models'?{models:[]}:{}});
   });
   await page.goto(url,{waitUntil:'domcontentloaded'});
   const sidebar=page.locator('#workbench-sidebar'),taskRow=btn(sidebar,task.title),expand=btn(page,zh?'展开侧边栏':'Expand sidebar');
   if(await expand.isVisible())await expand.click();if(!await taskRow.isVisible())await btn(sidebar,project.name).click();await taskRow.click();
   const first=page.getByRole('table').first();await first.waitFor();
   const owner=first.locator('xpath=ancestor::*[@data-context-actions][1]');
   const header=()=>first.locator('thead th').allTextContents(),rows=loc=>loc.locator('tbody tr').evaluateAll(tr=>tr.map(row=>Array.from(row.cells,c=>c.textContent)));
   const capture=async(label)=>{if(output)await page.screenshot({path:output+'/'+locale+'-'+width+'-'+label+'.png'});};
   const actual=await rows(first),ax=await first.ariaSnapshot();
   if(legacy){
    assert.deepEqual(await header(),['Filter','Owner']);assert.deepEqual(actual,[['`draft\\','ready`','Dana']]);
    await capture('red-three-cells');console.log('RED table',locale,width,JSON.stringify({headers:await header(),actual,ax}));
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);continue;
   }
   assert.deepEqual(await header(),['Filter','Owner']);assert.deepEqual(actual,[['draft|ready','Dana']]);
   assert.deepEqual(await first.getByRole('columnheader').allTextContents(),['Filter','Owner']);
   const firstRow=first.locator('tbody tr').first(),cells=firstRow.getByRole('cell');assert.equal(await cells.count(),2);
   assert.equal(await cells.nth(0).locator('code').textContent(),'draft|ready');
   assert.equal(await cells.nth(1).textContent(),'Dana');
   assert.deepEqual(await first.locator('thead th').evaluateAll(th=>th.map(el=>[el.scope,el.cellIndex])),[['col',0],['col',1]]);
   assert(ax.includes('columnheader "Filter"')&&ax.includes('columnheader "Owner"')&&ax.includes('draft|ready')&&ax.includes('Dana'),ax);
   // Real table text selection proves native code text itself contains the
   // literal pipe, without writing to the operating system clipboard.
   const codeText=await cells.nth(0).locator('code').evaluate(el=>{
    const selection=getSelection(),r=document.createRange();r.selectNodeContents(el);selection.removeAllRanges();selection.addRange(r);
    const result=selection.toString();selection.removeAllRanges();return result;
   });assert.equal(codeText,'draft|ready');
   const history=owner.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
   const reveal=async target=>{
    let hit=await hitSamples(target);
    for(let i=0;i<12&&!hit.center;i++){
      const read=await history.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.left+r.width*.04,y=r.top+r.height*.3;
       return{top:el.scrollTop,x,y,mid:r.top+r.height*.40,hit:el.contains(document.elementFromPoint(x,y))};});
      assert(read.hit,'no exposed reading history wheel surface');
      await page.mouse.move(read.x,read.y);await page.mouse.wheel(0,(hit.rect.top+hit.rect.bottom)/2-read.mid);await page.waitForTimeout(100);
      const next=await history.evaluate(el=>el.scrollTop);hit=await hitSamples(target);if(Math.abs(next-read.top)<.5)break;
    }return hit;
   };
   const actualCopy=async(target,expected)=>{
    const geometry=await reveal(target);assert(geometry.center,'actual copy target obscured '+JSON.stringify(geometry));
    const n=await page.evaluate(()=>window.qaTableCopies.length);
    await page.mouse.click((geometry.rect.left+geometry.rect.right)/2,(geometry.rect.top+geometry.rect.bottom)/2);
    await page.waitForFunction(n=>window.qaTableCopies.length===n+1,n);assert.equal(await page.evaluate(()=>window.qaTableCopies.at(-1)),expected);
   };
   await reveal(first);await owner.hover();await capture('green-two-cells');
   await actualCopy(btn(owner,zh?'复制第 1 条回复':'Copy reply 1'),input);

   const second=page.getByText('More table cases',{exact:true}).locator('xpath=ancestor::*[@data-context-actions][1]'),table=second.getByRole('table');
   assert.equal(await table.count(),1,'mismatched header must remain ordinary text');
   assert.deepEqual(await table.getByRole('columnheader').allTextContents(),['Source|Kind','Owner']);
   assert.deepEqual(await rows(table),expectedRows);
   assert.deepEqual(await table.locator('thead th').evaluateAll(els=>els.map(el=>getComputedStyle(el).textAlign)),['left','right']);
   assert.deepEqual(await table.locator('tbody tr').first().locator('td').evaluateAll(els=>els.map(el=>getComputedStyle(el).textAlign)),['left','right']);
   assert.equal(await table.locator('tbody tr').nth(0).locator('code').textContent(),'a|b');
   assert.equal(await table.locator('tbody tr').nth(0).locator('strong').textContent(),'A|B');
   assert.equal(await table.locator('tbody tr').last().locator('code').textContent(),'a`b|c');
   assert.equal(await second.getByRole('heading',{name:'After table',level:1}).count(),1);
   assert.equal(await second.getByText(/Mismatch \| Still text/).count(),1);
   await reveal(table);await capture('green-escaped-aligned-table');
   const last=page.getByText('Fenced example',{exact:true}).locator('xpath=ancestor::*[@data-context-actions][1]');
   assert.equal(await last.getByRole('table').count(),0);assert.equal(await last.locator('pre > code').textContent(),input);
   const copy=btn(last,zh?'复制第 3 条回复中的第 1 个代码块':'Copy code block 1 in reply 3'),handle=await copy.elementHandle();
   await actualCopy(copy,input);
   await focused(page,btn(last,zh?'已复制第 3 条回复中的第 1 个代码块':'Copied code block 1 in reply 3'));
   assert(await page.evaluate(el=>el.isConnected&&document.activeElement===el,handle));
   assert.deepEqual(await page.evaluate(()=>window.qaTableCopies),[input,input]);
   assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   console.log('GREEN table',locale,width,JSON.stringify({headers:await header(),actual,ax,complex:await rows(table),clipboard:await page.evaluate(()=>window.qaTableCopies)}));
  }finally{await page.close();}
 }
}
