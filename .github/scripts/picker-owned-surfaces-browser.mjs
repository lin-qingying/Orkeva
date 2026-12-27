import assert from 'node:assert/strict';
import { AppSettingsSchema, WorkspacePickerResponseSchema } from '../../packages/shared/dist/index.js';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const deferred=()=>Promise.withResolvers();
const labels={
  'en-US':{add:'Add local project',cancel:'Cancel',close:'Close',choose:'Choose folder…',path:'Directory path',
    name:'Display name',description:'Description',folder:'Select folder',places:'Places',home:'Home',root:'Root',
    waiting:'Waiting for the Windows folder picker…'},
  'zh-CN':{add:'添加本地项目',cancel:'取消',close:'关闭',choose:'选择文件夹…',path:'仓库目录路径',
    name:'项目名称',description:'备注',folder:'选择文件夹',places:'常用位置',home:'主目录',root:'根目录',
    waiting:'正在等待 Windows 文件夹选择窗口…'},
};
async function fixture(browser,{url},locale,provider){
  const zh=locale==='zh-CN';
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:760},
    hasTouch:zh,isMobile:zh,deviceScaleFactor:1});
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:provider,
    appearance:{startupBehavior:'new_task',reduceMotion:true}});
  const l=labels[locale];
  const writes=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const click=el=>zh?el.tap():el.click();
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',()=>{});
  return {page,l,zh,settings,writes,errors,click,add:button(page.locator('#workbench-sidebar'),l.add)};
}
const initialPath='C:\\Synthetic Workspaces\\原始项目';
const changedPath='D:\\Synthetic Workspaces\\新项目';
const stalePath='C:\\Synthetic Workspaces\\Never apply stale';
const nativeEndpoint='/api/workspace/native-picker';
const selected=path=>({status:'selected',kind:'directory',path});

export async function exerciseNativePickerOwnership(browser,config,locale='en-US'){
  const {url}=config;
  const {page,l,zh,settings,writes,errors,click,add}=await fixture(browser,config,locale,'system');
  const calls=[],arrivals=Array.from({length:10},deferred),abortEvents=[],cancelledBodies=[];
  const pending=page.locator('[data-workspace-native-picker-pending]');
  const parent=page.getByRole('dialog',{name:l.add,exact:true});
  const choose=button(parent,l.choose),pathField=parent.getByRole('textbox',{name:l.path,exact:true});
  const name=parent.getByRole('textbox',{name:l.name,exact:true});
  const description=parent.getByRole('textbox',{name:l.description,exact:true});
  page.on('requestfailed',req=>{
    if(new URL(req.url()).pathname===nativeEndpoint)abortEvents.push(req.postDataJSON());
  });
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path===nativeEndpoint&&req.method()==='POST'){
      const call={body:req.postDataJSON(),release:deferred(),done:deferred()};
      calls.push(call);arrivals[calls.length-1]?.resolve();
      const response=await call.release.promise;
      try{await route.fulfill({json:response});}catch{/* browser abort can retire a held mock */}
      finally{call.done.resolve();}
      return;
    }
    if(req.method()!=='GET'){
      writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Native picker fixture forbids every other write'}});
    }
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
    return route.continue();
  });
  const checkDraft=async(expected=initialPath)=>{
    await parent.waitFor();
    assert.equal(await pathField.inputValue(),expected);
    assert.equal(await name.inputValue(),'Unsubmitted project draft');
    assert.equal(await description.inputValue(),'Preserve this description');
    await focused(page,choose);
  };
  const begin=async(index,opener,keyboard=false)=>{
    if(keyboard){await opener.focus();await page.keyboard.press('Enter');}
    else await click(opener);
    await arrivals[index].promise;await pending.waitFor();
    assert.equal(calls.length,index+1);
    assert.equal(calls[index].body.action,'pick');assert.equal(calls[index].body.mode,'directory');
    return calls[index];
  };
  const finish=async(call,result)=>{
    call.release.resolve(result);await call.done.promise;
  };
  const cancelHit=async()=>{
    const nativeButton=pending.locator('button').filter({hasText:l.cancel});
    const b=await nativeButton.boundingBox();assert(b);
    const hit=await nativeButton.evaluate(el=>{
      const r=el.getBoundingClientRect(),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {center:el.contains(target),inert:Boolean(el.closest('[inert]')),target:target?.tagName,
        targetClass:target?.className?.toString().slice(0,200)};
    });
    return {nativeButton,b,hit};
  };
  const pendingWait=()=>page.getByRole('dialog',{name:l.waiting,exact:true});
  const nativeCancelAx=async()=>{
    const cdp=await page.context().newCDPSession(page);
    try {
      const {root}=await cdp.send('DOM.getDocument');
      const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'[data-workspace-native-picker-pending] button'});
      const {node}=await cdp.send('DOM.describeNode',{nodeId});
      const tree=await cdp.send('Accessibility.getPartialAXTree',{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const target=tree.nodes.find(item=>item.backendDOMNodeId===node.backendNodeId);
      return {ignored:target?.ignored,name:target?.name?.value,reason:target?.ignoredReasons};
    } finally {await cdp.detach();}
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await add.waitFor();
    let index=0;
    {
      // The system dialog normally owns OS focus. Preserve the original
      // workbench anchor in the nonnested wait; the browser Escape path
      // must still deliberately cancel while the mock host is pending.
      const first=await begin(index++,add,true);
      assert.equal(await parent.count(),0);
      assert.equal(await pendingWait().count(),0,'ordinary wait should not become a focus-stealing dialog');
      await focused(page,add);
      assert.equal((await cancelHit()).hit.center,true);
      const ordinaryAx=await nativeCancelAx();assert.equal(ordinaryAx.ignored,false);assert.equal(ordinaryAx.name,l.cancel);
      cancelledBodies.push(first.body);
      await page.keyboard.press('Escape');
      await pending.waitFor({state:'hidden'});
      await focused(page,add);
      await finish(first,selected(stalePath));await paint(page);
      assert.equal(await parent.count(),0,'ordinary cancelled request reopened project form');

      // Ordinary nonmodal waiting retains normal tab navigation as well as
      // Escape. A trusted Enter on its actual button returns the opener.
      const keyboardCancel=await begin(index++,add,true);
      const ordinaryCancel=button(pending,l.cancel);
      await focused(page,add);
      for(let n=0;n<40&&!await ordinaryCancel.evaluate(el=>el===document.activeElement);n++)await page.keyboard.press('Tab');
      await focused(page,ordinaryCancel);
      cancelledBodies.push(keyboardCancel.body);
      await page.keyboard.press('Enter');await pending.waitFor({state:'hidden'});
      await focused(page,add);
      await finish(keyboardCancel,selected(stalePath));await paint(page);
      assert.equal(await parent.count(),0);
    }
    const start=await begin(index++,add);await finish(start,selected(initialPath));
    await pending.waitFor({state:'hidden'});await parent.waitFor();
    assert.equal(await pathField.inputValue(),initialPath);
    await name.fill('Unsubmitted project draft');
    await description.fill('Preserve this description');
    const old=await begin(index++,choose);
    assert.equal(old.body.initialPath,initialPath);
    const {b,hit}=await cancelHit();
    const accessibleCount=await button(pending,l.cancel).count();
    assert.equal(accessibleCount,1);
    const ax=await nativeCancelAx();assert.equal(ax.ignored,false);assert.equal(ax.name,l.cancel);
    assert.deepEqual({center:hit.center,inert:hit.inert},{center:true,inert:false});
    const waitDialog=pendingWait();await waitDialog.waitFor();
    const cancel=button(waitDialog,l.cancel);
    await focused(page,cancel);
    assert.equal((await hitSamples(cancel)).center,true);
    await page.keyboard.press('Tab');await focused(page,cancel);
    await page.keyboard.press('Shift+Tab');await focused(page,cancel);
    // Real pointer coordinates hit the accessible Cancel, not an outer
    // modal backdrop that happens to abort the chooser.
    await cancel.evaluate(el=>el.addEventListener('pointerdown',e=>{
      window.qaNativeCancelTarget={trusted:e.isTrusted,kind:e.pointerType,target:el.contains(e.target)};
    },{once:true}));
    cancelledBodies.push(old.body);
    if(zh)await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);else await page.mouse.click(b.x+b.width/2,b.y+b.height/2);
    await pending.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.qaNativeCancelTarget),{trusted:true,kind:zh?'touch':'mouse',target:true});
    await checkDraft();

    // A late old selection cannot interfere with a new owned wait.
    const second=await begin(index++,choose,true);
    assert.equal(second.body.initialPath,initialPath);
    await finish(old,selected(stalePath));await paint(page);
    await pendingWait().waitFor();await focused(page,button(pendingWait(),l.cancel));
    assert.equal(await pathField.inputValue(),initialPath);
    // Held Escape must not close the now-visible parent on repeat.
    cancelledBodies.push(second.body);
    await page.keyboard.down('Escape');await pending.waitFor({state:'hidden'});
    await page.keyboard.down('Escape');await page.keyboard.up('Escape');
    await checkDraft();await finish(second,selected(stalePath));await paint(page);await checkDraft();

    const third=await begin(index++,choose);
    await finish(third,selected(changedPath));await pending.waitFor({state:'hidden'});
    await checkDraft(changedPath);
    const osCancelled=await begin(index++,choose);
    assert.equal(osCancelled.body.initialPath,changedPath);
    await finish(osCancelled,{status:'cancelled'});await pending.waitFor({state:'hidden'});await checkDraft(changedPath);
    assert.equal(calls.length,index);
    assert.deepEqual(abortEvents,cancelledBodies,'each deliberate browser cancellation must abort exactly its one pending native request');
    assert.deepEqual({writes,errors},{writes:[],errors:[]});
    console.log(locale+' native pending: ordinary anchor+Escape, genuine nested pointer/keyboard focus/cancel/repeat, late receipts isolated, success and native cancel preserve parent draft; '+JSON.stringify({calls:calls.map(c=>c.body),abortEvents}));
    await click(button(parent,l.close));await parent.waitFor({state:'hidden'});await focused(page,add);
  }finally{
    for(const call of calls)call.release.resolve({status:'cancelled'});
    await page.close();
  }
}

export async function exercisePickerPlacesActions(browser,config,locale='en-US'){
  const {url}=config;
  const {page,l,zh,settings,writes,errors,click,add}=await fixture(browser,config,locale,'orkeva');
  const home='/synthetic home/文档/complete location';
  const root='/';
  const calls=[];
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/api/workspace/picker'&&req.method()==='POST'){
      const body=req.postDataJSON();calls.push(body);
      assert.equal(body.action,'browse');
      const location=body.path??home;
      const result=WorkspacePickerResponseSchema.parse({status:'listing',path:location,parentPath:location===root?null:root,
        breadcrumbs:[],locations:[{kind:'home',path:home},{kind:'root',path:root}],
        entries:[{kind:'directory',name:'Synthetic child',path:location===root?'/Synthetic child':location+'/Synthetic child',hidden:false}],
        nextOffset:null,truncated:false});
      return route.fulfill({json:result});
    }
    if(req.method()!=='GET'){
      writes.push([req.method(),path]);return route.fulfill({status:409,json:{error:'Places fixture blocks writes'}});
    }
    if(path==='/api/settings')return route.fulfill({json:{settings}});
    if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
    if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
    return route.continue();
  });
  const picker=page.getByRole('dialog',{name:l.folder,exact:true});
  const places=picker.getByRole('navigation',{name:l.places,exact:true});
  const homeAction=button(places,l.home),rootAction=button(places,l.root);
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await click(add);
    await picker.waitFor();await homeAction.waitFor();await rootAction.waitFor();
    const check=async(action,label,path)=>{
      assert(await action.evaluate(el=>el.classList.contains('orkeva-action-button')));
      assert.equal(await action.getAttribute('title'),null);
      assert.equal(await action.getAttribute('aria-description'),path);
      assert.equal(await action.getAttribute('aria-keyshortcuts'),null);
      assert.equal(await action.locator('kbd').count(),0);
      assert.equal((await action.innerText()).trim(),label);
      assert.equal(await action.getAttribute('data-tooltip-content'),label+' · '+path);
      assert(await action.locator('svg').evaluate(svg=>Boolean(svg.closest('[aria-hidden=true]'))));
      if(!zh)await action.hover();
      else {
        // The same native button is keyboard-reachable on the coarse layout.
        for(let n=0;n<30&&!await action.evaluate(el=>el===document.activeElement);n++)await page.keyboard.press('Tab');
        await focused(page,action);
      }
      const tooltip=page.locator('[role=tooltip]').filter({hasText:label+' · '+path});
      await tooltip.waitFor();
      assert.equal(await tooltip.getAttribute('aria-hidden'),'true','tooltip duplicated accessible name/description');
      assert.equal(await tooltip.textContent(),label+' · '+path);
      const visible=await tooltip.evaluate(el=>{
        const r=el.getBoundingClientRect(),range=document.createRange();
        range.selectNodeContents(el);
        return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&[...range.getClientRects()].every(c=>
          c.left>=r.left-1&&c.right<=r.right+1&&c.top>=r.top-1&&c.bottom<=r.bottom+1);
      });assert(visible,'full location path was clipped');
    };
    assert.equal(await homeAction.getAttribute('aria-current'),'location');
    assert.equal(await rootAction.getAttribute('aria-current'),null);
    await check(homeAction,l.home,home);await check(rootAction,l.root,root);
    const firstCount=calls.length;
    if(zh) await click(rootAction); else {await rootAction.focus();await page.keyboard.press('Enter');}
    const address=picker.getByRole('textbox',{name:zh?'位置':'Location',exact:true});
    await page.waitForFunction(({el,path})=>el.value===path,{el:await address.elementHandle(),path:root});
    await page.waitForFunction(el=>el.getAttribute('aria-current')==='location',await rootAction.elementHandle());
    assert.equal(await rootAction.getAttribute('aria-current'),'location');
    assert.equal(await homeAction.getAttribute('aria-current'),null);
    assert.deepEqual(calls.slice(firstCount).map(c=>c.path),[root]);
    const secondCount=calls.length;
    if(zh){await homeAction.focus();await page.keyboard.press('Enter');}else await click(homeAction);
    await page.waitForFunction(({el,path})=>el.value===path,{el:await address.elementHandle(),path:home});
    await page.waitForFunction(el=>el.getAttribute('aria-current')==='location',await homeAction.elementHandle());
    assert.equal(await homeAction.getAttribute('aria-current'),'location');
    assert.equal(await rootAction.getAttribute('aria-current'),null);
    assert.deepEqual(calls.slice(secondCount).map(c=>c.path),[home]);
    await click(button(picker,l.cancel));await picker.waitFor({state:'hidden'});
    await focused(page,add);
    assert.deepEqual({writes,errors},{writes:[],errors:[]});
    console.log(locale+' Places: shared native controls, exact path tooltip+AX details, truthful selected state, real touch/keyboard navigation and one request per gesture');
  }finally{await page.close();}
}
