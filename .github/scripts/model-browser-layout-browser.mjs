import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:typeof name==='string'});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const model=(id,maker,capabilities={})=>({id,displayName:id,maker,source:'fetched',metadataSource:'upstream',userEdited:false,picked:false,
  modalities:{input:['text',...(capabilities.vision?['image']:[])],output:['text']},capabilities:{reasoning:!!capabilities.reasoning,toolCall:!!capabilities.toolCall},
  reasoningConfig:{supportedEfforts:[],defaultEffort:''},limit:{}});

export async function exerciseModelBrowserLayout(browser,{url},{locale='zh-CN',width=392,height=820,legacy=false,output}={}){
  const zh=locale==='zh-CN',coarse=width<500||height<500;
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:height<500?820:height},hasTouch:coarse,isMobile:coarse,deviceScaleFactor:1});
  const names=zh?{settings:'设置',providers:'供应商与模型',fetch:'拉取并选择上游模型',catalog:/^选择上游模型 ·/,search:/^输入关键字快速搜索模型/,refresh:'重新拉取',refreshing:'拉取中…',status:'模型添加状态筛选',capability:'模型能力筛选',maker:'模型厂商筛选',done:'完成',added:'已添加 (1)',available:'未添加',all:'全部 (2)',vision:'视觉',reasoning:'深度思考',tool:'工具调用',image:'生图',allMakers:'全部厂商'}:
    {settings:'Settings',providers:'Providers & Models',fetch:'Fetch & pick models',catalog:/^Browse Models ·/,search:/^Search model ID or name/,refresh:'Refresh',refreshing:'Fetching…',status:'Model addition status filter',capability:'Model capability filter',maker:'Model maker filter',done:'Done',added:'Added (1)',available:'Available',all:'All (2)',vision:'Vision',reasoning:'Reasoning',tool:'Tools',image:'Image Gen',allMakers:'All'};
  const provider=ProviderConfigSchema.parse({id:'qa-layout-provider',name:'Synthetic layout provider',enabled:true,primaryProtocol:'chat',endpoints:{chat:'https://nonexistent.invalid/never-dispatch'},models:[]});
  const models=[model('model-alpha','Maker A',{vision:true}),model('model-beta','Maker B',{reasoning:true,toolCall:true})];
  const settings=AppSettingsSchema.parse({locale,appearance:{reduceMotion:true,startupBehavior:'new_task'}});
  const requests=[],denied=[],errors=[];
  const reply=returnError=>({result:{ok:!returnError,protocol:'chat',endpointTested:'',latencyMs:7,
    message:returnError?'Synthetic discovery unavailable':'Synthetic catalog only',fetchedModels:returnError?[]:models}});
  let nextError=false,pendingRefresh;
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(path==='/api/settings')return route.fulfill({json:{settings}});
      if(path==='/api/providers')return route.fulfill({json:{providers:[provider]}});
      if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
      if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      return route.continue();
    }
    if(req.method()==='POST'&&path==='/api/providers/'+provider.id+'/fetch-models'){
      requests.push(req.postDataJSON());
      if(pendingRefresh)await pendingRefresh.promise;
      const answer=reply(nextError);nextError=false;return route.fulfill({json:answer});
    }
    denied.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Synthetic fixture blocks external execution and all mutations'}});
  });
  const tap=target=>coarse?target.tap():target.click();
  const geometry=target=>target.evaluate(el=>{
    const r=el.getBoundingClientRect(),s=getComputedStyle(el);
    const ctx=document.createElement('canvas').getContext('2d');ctx.font=s.font;
    return {width:r.width,height:r.height,x:r.x,y:r.y,contentWidth:Math.max(0,el.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)),
      queryWidth:ctx.measureText(el.value||'').width,scrollLeft:el.scrollLeft,focus:el.ownerDocument.activeElement===el,
      selection:[el.selectionStart,el.selectionEnd]};
  });
  const panelGeometry=target=>target.evaluate(el=>{
    const r=el.getBoundingClientRect(), html=el.ownerDocument.documentElement;
    return {rect:r.toJSON(),scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,viewport:{width:html.clientWidth,height:html.clientHeight},
      overflowChildren:[...el.querySelectorAll('*')].filter(c=>c.scrollWidth>c.clientWidth+2&&['auto','scroll','hidden','clip'].includes(getComputedStyle(c).overflowX)===false).filter(c=>c.getBoundingClientRect().width>0).map(c=>({class:c.className.toString().slice(0,120),w:c.clientWidth,scroll:c.scrollWidth})).slice(0,20)};
  });
  const record={locale,width,height};
  try{
    await page.goto(url);
    await tap(button(page,names.settings));
    const settingsDialog=page.getByRole('dialog',{name:names.settings,exact:true});
    await tap(button(settingsDialog,names.providers));await tap(button(settingsDialog,new RegExp('^'+provider.name)));
    await tap(button(settingsDialog,names.fetch));
    const catalog=page.getByRole('dialog',{name:names.catalog});
    const search=catalog.getByPlaceholder(names.search);
    const row=id=>button(catalog,new RegExp('^'+id+'(?:\\s|$)'));
    await row('model-alpha').waitFor();await row('model-beta').waitFor();
    if(height<500)await page.setViewportSize({width,height});
    await focused(page,search);await paint(page);
    record.initial=await geometry(search);
    await page.keyboard.type('model-beta');
    await row('model-beta').waitFor();await row('model-alpha').waitFor({state:'hidden'});
    assert.equal(await search.inputValue(),'model-beta');await paint(page);
    record.query=await geometry(search);record.panel=await panelGeometry(catalog);
    if(output)await catalog.screenshot({path:output+'/'+locale+'-'+width+'x'+height+'-query.png',animations:'disabled'});
    if(legacy){
      record.capability=await hitSamples(button(catalog,names.reasoning));
      if(width<500)assert(record.query.contentWidth<record.query.queryWidth,'expected original narrow search to clip query');
      else if(height>=640)assert(record.query.contentWidth>record.query.queryWidth,'original desktop search should be readable');
      console.log('MODEL BROWSER BASELINE',JSON.stringify(record));return;
    }
    assert.equal(await catalog.getByRole('textbox',{name:zh?'搜索模型':'Search models',exact:true}).count(),1);
    assert(record.query.contentWidth>=Math.max(160,record.query.queryWidth+12),'query/caret has inadequate usable width: '+JSON.stringify(record.query));
    assert(record.query.focus&&record.query.selection[0]===10&&record.query.selection[1]===10&&record.query.scrollLeft<=1,'caret or search focus was lost');
    assert(record.panel.scrollWidth<=record.panel.clientWidth+1&&record.panel.rect.left>=0&&record.panel.rect.right<=width+1
      &&record.panel.rect.top>=0&&record.panel.rect.bottom<=height+1,'catalog exceeds viewport: '+JSON.stringify(record.panel));
    await search.press('Home');await search.press('Shift+ArrowRight');
    assert.deepEqual((await geometry(search)).selection,[0,1]);await search.fill('');
    await row('model-alpha').waitFor();
    const status=catalog.getByRole('group',{name:names.status,exact:true}), capability=catalog.getByRole('group',{name:names.capability,exact:true}),
      maker=catalog.getByRole('group',{name:names.maker,exact:true}),refresh=button(catalog,names.refresh);
    await focused(page,search);
    await page.keyboard.press('Tab');await focused(page,button(status,names.all));await paint(page);
    assert((await hitSamples(button(status,names.all))).center,'Tab focused a clipped status filter');
    await page.keyboard.press('Shift+Tab');await focused(page,search);
    assert((await hitSamples(search)).center,'Shift+Tab did not return to visible search');
    const filters=[...await status.getByRole('button').all(),...await capability.getByRole('button').all(),...await maker.getByRole('button').all(),refresh,button(catalog,names.done)];
    record.hit=[];
    for(const control of filters){
      await control.scrollIntoViewIfNeeded();await paint(page);
      const hit=await hitSamples(control);
      assert.equal(hit.hits,9,'clipped or overlapping control '+await control.innerText()+': '+JSON.stringify(hit));
      if(coarse)assert(hit.width>=31.5&&hit.height>=31.5,'touch target not comfortable '+await control.innerText()+': '+JSON.stringify(hit));
      record.hit.push({text:await control.innerText(),width:hit.width,height:hit.height,hits:hit.hits});
    }
    // Exercise the real actions, not just presence or computed size.
    const vision=button(capability,names.vision),reasoning=button(capability,names.reasoning);
    await tap(vision);assert.equal(await vision.getAttribute('aria-pressed'),'true');await row('model-beta').waitFor({state:'hidden'});
    await tap(vision);await row('model-beta').waitFor();
    await tap(reasoning);assert.equal(await reasoning.getAttribute('aria-pressed'),'true');await row('model-alpha').waitFor({state:'hidden'});
    await tap(reasoning);await row('model-alpha').waitFor();
    const tools=button(capability,names.tool),image=button(capability,names.image);
    await tap(tools);assert.equal(await tools.getAttribute('aria-pressed'),'true');await row('model-alpha').waitFor({state:'hidden'});await row('model-beta').waitFor();
    await tap(tools);await row('model-alpha').waitFor();
    await tap(image);assert.equal(await image.getAttribute('aria-pressed'),'true');await row('model-alpha').waitFor({state:'hidden'});await row('model-beta').waitFor({state:'hidden'});
    await catalog.getByText(zh?'没有匹配当前搜索或筛选条件的模型。':'No models match your search or filters.',{exact:true}).waitFor();
    await tap(image);await row('model-alpha').waitFor();
    await tap(button(maker,'Maker B (1)'));await row('model-alpha').waitFor({state:'hidden'});
    assert.equal(await button(maker,'Maker B (1)').getAttribute('aria-pressed'),'true');
    await tap(button(maker,names.allMakers));await row('model-alpha').waitFor();
    await tap(row('model-beta'));assert.equal(await row('model-beta').getAttribute('aria-pressed'),'true');
    await tap(button(status,names.added));await row('model-alpha').waitFor({state:'hidden'});await row('model-beta').waitFor();
    await tap(button(status,names.available));await row('model-beta').waitFor({state:'hidden'});await row('model-alpha').waitFor();
    await tap(button(status,names.all));await row('model-beta').waitFor();
    assert.equal(await status.locator('[aria-pressed=true]').count(),1);
    assert.equal(await maker.locator('[aria-pressed=true]').count(),1);
    // A refresh keeps query/focus behavior, disables duplicate activation
    // and shows genuine failure rather than implying a successful fetch.
    await search.fill('model-beta');await row('model-alpha').waitFor({state:'hidden'});
    pendingRefresh=Promise.withResolvers();nextError=true;
    await tap(refresh);
    const loading=button(catalog,names.refreshing);await loading.waitFor();assert(await loading.isDisabled());
    pendingRefresh.resolve();pendingRefresh=undefined;
    await catalog.getByRole('alert').filter({hasText:'Synthetic discovery unavailable'}).waitFor();
    assert.equal(await search.inputValue(),'model-beta');
    await tap(button(catalog,names.refresh));await row('model-beta').waitFor();
    await catalog.getByRole('alert').filter({hasText:'Synthetic discovery unavailable'}).waitFor({state:'hidden'});
    assert.equal(await search.inputValue(),'model-beta');assert.equal(requests.length,3);
    await tap(button(catalog,names.done));await catalog.waitFor({state:'hidden'});
    assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    console.log('MODEL BROWSER RESPONSIVE GREEN',JSON.stringify(record));return record;
  }finally{pendingRefresh?.resolve();await page.close();}
}
