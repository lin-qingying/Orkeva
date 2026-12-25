import assert from 'node:assert/strict';
import { AppSettingsSchema, GraphSchema, RunSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const taskId='raw-action-task', nodeId='archive-node';
const content='Synthetic archived summary for a local review only';
const label=(zh,en,cn)=>zh?cn:en;

async function exercise(browser,{url,projectRoot,locale,legacy}){
 const zh=locale==='zh-CN',t=(a,b)=>label(zh,a,b);
 const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:1480,height:950}});
 const settings=AppSettingsSchema.parse({locale,appearance:{startupBehavior:'new_task',reduceMotion:true}});
 const project={id:'raw-action-project',name:'Synthetic read-only inspector project',repoPath:projectRoot,pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:1};
 const node=(id,type,title,x,y)=>({id,type,title,nodeKind:'process',prompt:'Synthetic never execute',status:'pending',position:{x,y},userPositioned:true});
 const nodes=[
  node('summary-source','goal','Recorded source',30,60),
  {...node(nodeId,'code','Archived history target',470,60),status:'completed',latestRunId:'archive-current'},
  node('verify-node','verify','Synthetic verification',30,410),
  {...node('review-node','review','Synthetic review target',470,410),reviewDocumentBindingRevision:1,reviewDocumentInput:{contract:'review-document-revision-v1',port:'required-document',edgeId:'doc-edge',sourceNodeId:'doc-node',revisionId:'doc-v1',revisionVersion:1,materialIdentity:'a'.repeat(64)}},
  {...node('doc-node','artifact','Synthetic document',860,410),nodeKind:'artifact',artifactEntity:{kind:'document',activeVersion:1,revisions:[{id:'doc-v1',version:1,createdAt:1,editedBy:'user',content:'Synthetic saved document'}]}},
 ];
 const graph=GraphSchema.parse({id:'raw-action-graph',taskId,title:'Synthetic read-only inspector task',rootGoal:'Never execute',repoPath:projectRoot,status:'idle',nodes,createdAt:1,updatedAt:1,edges:[
   {id:'archive-edge',source:'summary-source',target:nodeId,payloadMode:'summary'},
   {id:'shadow-edge',source:'verify-node',target:'review-node',payloadMode:'summary'},
   {id:'doc-edge',source:'doc-node',target:'review-node',payloadMode:'full'},
 ]});
 const task={id:taskId,projectId:project.id,title:graph.title,status:'idle',pinned:false,archived:false,nodeCount:nodes.length,hasGraph:true,model:'',createdAt:1,updatedAt:1};
 const manifest={version:1,declared:{nodeInstruction:true,inheritGoal:true,edges:[{edgeId:'archive-edge',sourceNodeId:'summary-source',requestedMode:'summary',kind:'context',enabled:true,consideredByCompiler:true}]},
   resolved:[{edgeId:'archive-edge',projection:'summary',compiler:'included'}],observations:[],handoffs:[],unlistedObservationCount:0,sent:'not-instrumented'};
 const run=(id,at)=>RunSchema.parse({id,nodeId,status:'completed',startedAt:at,endedAt:at+1,inputManifest:manifest,output:'Synthetic archived output never disclose',
   steps:[{id:id+'-s1',kind:'text',content:'Synthetic hidden step content',timestamp:at+1}],
   usage:{promptTokens:0,completionTokens:0,totalTokens:0},compiledContext:{nodeId,rootGoal:'Synthetic archived goal',budgetTokens:1200,totalTokens:10,compiledAt:at,
     slices:[{edgeId:'archive-edge',sourceNodeId:'summary-source',sourceTitle:'Recorded source',mode:'summary',tokens:10,truncated:false,content}]}});
 const runs={'archive-current':run('archive-current',100),'archive-previous':run('archive-previous',90)};
 // Selecting the actual edge action card is an independent native canvas entry,
 // and avoids relying on thin SVG path coordinates.
 const message={id:'shadow-card-message',taskId,role:'assistant',content:'Synthetic graph link',toolSteps:[],attachments:[],actionCards:[{id:'shadow-card',kind:'edge_updated',title:'Locate synthetic shadow link',detail:'Local selection only',targetNodeIds:['review-node'],targetEdgeIds:['shadow-edge']}],eventKind:'message',createdAt:1};
 const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.routeWebSocket('**/*',()=>{});
 await page.addInitScript(()=>{
   window.qaExcerpts=[];
   // The browser clipboard is completely replaced before the page runs.
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.qaExcerpts.push(text);}}});
 });
 await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()!=='GET'){
     writes.push({path:p,method:req.method()});
     if(p==='/api/tasks/'+taskId+'/nodes/review-node/rerun')return route.fulfill({status:409,json:{code:'review-document-input-unavailable',nodeId:'review-node',reason:'revision-unavailable',error:'Synthetic preflight refusal'}});
     return route.fulfill({status:409,json:{error:'Read-only synthetic inspector fixture blocks every write'}});
   }
   if(p==='/api/settings')return route.fulfill({json:{settings}});
   if(p==='/api/tasks')return route.fulfill({json:{tasks:[task]}});
   if(p==='/api/projects')return route.fulfill({json:{projects:[project]}});
   if(p==='/api/tasks/'+taskId)return route.fulfill({json:{task,project,graph,runs,messages:[message],chatRevision:1}});
   if(p==='/api/providers')return route.fulfill({json:{providers:[]}});
   if(p==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
   if(p==='/api/catalog/status')return route.fulfill({json:{status:null}});
   return route.fulfill({status:404,json:{}});
 });
 const observed=[];
 const action=async(control,name)=>{
   await control.waitFor();
   const evidence=await control.evaluate(el=>({shared:el.classList.contains('orkeva-action-button'),shortcut:el.getAttribute('aria-keyshortcuts'),title:el.getAttribute('title')}));
   observed.push({name,...evidence});
   if(!legacy)assert.deepEqual(evidence,{shared:true,shortcut:null,title:null},locale+' '+name+' not a shared honest action');
 };
 const activate=async control=>{await control.focus();await page.keyboard.press('Enter');await paint(page);};
 const expand=async(control,open)=>{
   await activate(control);assert.equal(await control.getAttribute('aria-expanded'),String(open));
 };
 try{
   await page.goto(url);
   const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title);
   if(!await row.isVisible())await btn(sidebar,project.name).click();await row.click();
   const target=page.getByTestId('rf__node-'+nodeId);
   await target.waitFor();await btn(page,t('Fit view','适应视图')).click();await target.click();
   const inspector=page.locator('[data-node-inspector-region="'+nodeId+'"]');await inspector.waitFor();
   await inspector.getByRole('tab',{name:zh?/^上下文/:/^Context/}).click();
   const evidenceRegion=inspector.getByRole('region',{name:t('Selected run · Saved input evidence','所选执行 · 已保存的输入记录'),exact:true});
   await evidenceRegion.waitFor();
   const viewSteps=()=>btn(evidenceRegion,t('View saved steps for this run','查看这次执行的已存步骤'));
   const hideSteps=()=>btn(evidenceRegion,t('Hide saved steps for this run','收起这次执行的已存步骤'));
   await action(viewSteps(),'archived steps');
   await activate(viewSteps());
   await hideSteps().waitFor();
   assert.equal(await hideSteps().getAttribute('aria-expanded'),'true');
   assert.equal(await evidenceRegion.getByRole('region',{name:t('Saved steps for this run','这次执行的已存步骤'),exact:true}).getByText(t('Text step','文本步骤'),{exact:true}).count(),1);
   await hideSteps().focus();await page.keyboard.press('Escape');await viewSteps().waitFor();await focused(page,viewSteps());

   const evidenceClose=()=>btn(evidenceRegion,t('View evidence scope for run archive-current (read-only)','查看执行 archive-current 的证据范围（只读）'));
   const evidenceOpen=()=>btn(evidenceRegion,t('Hide evidence scope for run archive-current (read-only)','收起执行 archive-current 的证据范围（只读）'));
   await evidenceClose().waitFor();
   const controlId=await evidenceClose().getAttribute('aria-controls');observed.push({name:'evidence disclosure',collapsedControlId:Boolean(controlId)});
   if(!legacy){assert(controlId);assert.equal(await page.locator('[id="'+controlId+'"]').count(),1);}
   await activate(evidenceClose());await evidenceOpen().waitFor();assert.equal(await evidenceOpen().getAttribute('aria-expanded'),'true');
   const evidence=evidenceRegion.getByRole('region',{name:t('Evidence scope for this run','此执行的证据范围'),exact:true});
   await activate(evidence.getByText(t('Prepare excerpts from this run','整理这次执行的历史摘录'),{exact:true}));
   const review=btn(evidence,t('Review excerpt','审阅摘录'));
   await action(review,'review excerpt');
   assert.equal(await review.getAttribute('aria-disabled'),'true');
   await evidence.getByLabel(t('Choose an archived summary source','选择历史摘要来源'),{exact:true}).selectOption('archive-edge');
   await activate(review);
   const quote=evidence.getByRole('textbox',{name:t('Exact quotation','确切引文'),exact:true});await quote.waitFor();
   const text=await quote.inputValue();assert(text.includes(content));assert(!text.includes('hidden step'));
   const copy=btn(evidence,t('Copy this quotation','复制这段引文'));await action(copy,'copy excerpt');
   await activate(copy);await page.waitForFunction(()=>window.qaExcerpts.length===1);
   assert.deepEqual(await page.evaluate(()=>window.qaExcerpts),[text]);
   await activate(evidenceOpen());await evidenceClose().waitFor();
   if(!legacy)assert.equal(await evidenceClose().getAttribute('aria-controls'),controlId);
   await activate(evidenceRegion.getByText(t('Compare two runs’ saved inputs (read-only)','比较两次历史执行的已存输入（只读）'),{exact:true}));
   const comparison=evidenceRegion.getByLabel(t('Choose another recorded run','明确选择另一条历史执行'),{exact:true});
   await comparison.selectOption('archive-previous');
   const compare=btn(evidenceRegion,t('Compare archive-current and archive-previous','比较 archive-current 和 archive-previous'));
   await action(compare,'compare runs');await activate(compare);
   const hideCompare=btn(evidenceRegion,t('Hide comparison of archive-current and archive-previous','收起比较 archive-current 和 archive-previous'));
   await hideCompare.waitFor();assert.equal(await hideCompare.getAttribute('aria-expanded'),'true');
   await activate(hideCompare);assert.equal(await compare.getAttribute('aria-expanded'),'false');
   assert.deepEqual(writes,[],'read-only historical controls must not write');

   // Enter the exact shadow edge through its ordinary visible action card.
   const chat=btn(page,t('Chat','对话'));if(await chat.getAttribute('aria-pressed')!=='true')await chat.click();
   await page.getByRole('button').filter({hasText:'Locate synthetic shadow link'}).click();
   if(await chat.getAttribute('aria-pressed')==='true')await chat.click();
   const shadow=page.getByText(t('Verify and review · Shadow recipe (read-only)','验证与审查 · 影子配方（只读）'),{exact:true});
   await shadow.waitFor();await activate(shadow);
   await page.getByText(t('Existing document','已有文档'),{exact:true}).locator('xpath=ancestor::label[1]').locator('select').selectOption('doc-node');
   await page.getByText(t('Pin a document revision','固定文档版本'),{exact:true}).locator('xpath=ancestor::label[1]').locator('select').selectOption('doc-v1');
   await page.getByText(t('When to release the order gate','何时解除顺序等待'),{exact:true}).locator('xpath=ancestor::label[1]').locator('select').selectOption('success');
   await activate(page.getByText(t('Advanced: check a recipe description','高级：核验配方描述文本'),{exact:true}));
   const shadowInput=page.getByText(t('Paste a description generated by this check','粘贴本工具生成的描述'),{exact:true}).locator('xpath=ancestor::label[1]').locator('textarea');
   const check=btn(page,t('Check description (read-only)','检查描述（只读）'));await action(check,'check shadow recipe');
   assert(await check.isDisabled());await shadowInput.fill('{not valid JSON}');
   await activate(check);await page.getByRole('status').filter({hasText:t('This is not valid JSON.','不是可读取的 JSON。')}).waitFor();
   assert.deepEqual(writes,[]);

   // The only attempted mutation is a preflight request already intercepted to
   // return structured 409; the action must only navigate to the exact input.
   await page.getByTestId('rf__node-review-node').click();
   const reviewInspector=page.locator('[data-node-inspector-region="review-node"]');
   await btn(reviewInspector,t('Run','运行')).click();
   const toastAction=btn(page,t('View fixed document input','查看固定文档输入'));
   await action(toastAction,'notification action');await activate(toastAction);
   await toastAction.waitFor({state:'hidden'});
   await reviewInspector.getByRole('region',{name:t('Required document version','审查所需文档版本'),exact:true}).waitFor();
   assert.deepEqual(writes,[{path:'/api/tasks/'+taskId+'/nodes/review-node/rerun',method:'POST'}]);
   assert.deepEqual(errors,[]);
   console.log(legacy?'LEGACY raw inspector controls':'Shared inspector and evidence actions',locale,JSON.stringify(observed),'keyboard/readonly, mock clipboard, only preflight 409');
 }catch(e){console.error(locale,await page.locator('body').innerText().catch(()=>''),observed,writes);throw e;}
 finally{await page.close();}
}
export async function exerciseArchivedInspectorActions(browser,{url,projectRoot},{legacy=false}={}){
 for(const locale of ['en-US','zh-CN'])await exercise(browser,{url,projectRoot,locale,legacy});
}
