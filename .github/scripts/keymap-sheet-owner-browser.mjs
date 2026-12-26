import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const labels = {
  'en-US': { settings:'Settings', bindings:'Keybindings', more:'More shortcut actions', options:'Shortcut options',
    trace:'Shortcut diagnostics', interval:'Multi-tap interval (ms)', save:'Save', retry:'Retry save: Multi-tap interval (ms)',
    notice:'Earlier changes saved. Your newer draft has not been saved.' },
  'zh-CN': { settings:'设置', bindings:'快捷键', more:'更多快捷键操作', options:'快捷键选项',
    trace:'快捷键诊断', interval:'连击判定间隔 (ms)', save:'保存', retry:'重试保存：连击判定间隔 (ms)',
    notice:'此前修改已保存，当前较新的草稿尚未保存。' },
};
export async function exerciseKeymapSheetOwner(browser, {url}, {legacy=false}={}) {
  for(const locale of Object.keys(labels)) {
    const zh=locale==='zh-CN', l=labels[locale];
    const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh});
    const initial=await page.request.get(url+'/api/settings');
    assert(initial.ok());
    let {settings:current}=await initial.json();
    current={...current,locale,appearance:{...current.appearance,startupBehavior:'new_task',reduceMotion:true},keybindingTapIntervalMs:400};
    const writes=[], denied=[], errors=[], held=new Set();
    let next;
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',socket=>socket.close());
    await page.route('**/api/**',async route=>{
      const req=route.request(), path=new URL(req.url()).pathname;
      if(path==='/api/settings'&&req.method()==='GET')return route.fulfill({json:{settings:current}});
      if(path==='/api/settings'&&req.method()==='PATCH'&&next){
        const ticket=next;next=undefined;
        const body=req.postDataJSON();writes.push(body);ticket.seen.resolve(body);
        const status=await ticket.reply.promise;held.delete(ticket);
        if(status!==200)return route.fulfill({status,json:{error:'Synthetic refusal'}});
        current={...current,...body};return route.fulfill({json:{settings:current}});
      }
      if(req.method()!=='GET'){denied.push([req.method(),path]);return route.fulfill({status:409,json:{error:'No real writes allowed'}});}
      if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
      if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      return route.continue();
    });
    const outer=page.getByRole('dialog',{name:l.settings,exact:true});
    const options=page.getByRole('dialog',{name:l.options,exact:true});
    const diag=page.getByRole('dialog',{name:l.trace,exact:true});
    const delay=options.getByRole('spinbutton',{name:l.interval,exact:true});
    const show=async kind=>{
      await button(outer,l.more).click();
      await page.getByRole('menuitem',{name:kind,exact:true}).click();
      await page.getByRole('dialog',{name:kind,exact:true}).waitFor();
    };
    const close=async dialog=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});};
    const start=async(value, action=()=>button(options,l.save).click())=>{
      const ticket={seen:Promise.withResolvers(),reply:Promise.withResolvers()};
      assert.equal(next,undefined);next=ticket;held.add(ticket);
      const response=page.waitForResponse(r=>r.url().endsWith('/api/settings')&&r.request().method()==='PATCH');
      await action();assert.deepEqual(await ticket.seen.promise,{keybindingTapIntervalMs:value});
      return async status=>{ticket.reply.resolve(status);assert.equal((await response).status(),status);await paint(page);};
    };
    try{
      await page.goto(url,{waitUntil:'domcontentloaded'});
      await button(page,l.settings).click();await button(outer,l.bindings).click();
      await show(l.options);await delay.fill('712');const late=await start(712);
      await close(options);await show(l.trace);
      const target=diag.getByRole('button',{name:zh?'启用诊断':'Enable diagnostics',exact:true});
      await target.focus();await late(200);
      if(legacy){
        await diag.waitFor({state:'hidden'});
        await show(l.options);assert.equal(await delay.inputValue(),'712');
        await delay.fill('800');const same=await start(800);
        await delay.fill('834');await same(200);await options.waitFor({state:'hidden'});
        await show(l.options);assert.equal(await delay.inputValue(),'800');
        console.log(locale+' R79 RED: retired success closes new diagnostics; same-owner later raw 834 discarded');
        continue;
      }
      await diag.waitFor();await focused(page,target);
      assert.equal(await options.count(),0);
      await close(diag);await show(l.options);assert.equal(await delay.inputValue(),'712');

      // Same visit, newer raw text while a deliberate save is pending.
      await delay.fill('800');const older=await start(800);
      await delay.fill('834');await focused(page,delay);await older(200);
      assert.equal(await delay.inputValue(),'834');await focused(page,delay);
      await options.getByRole('status').filter({hasText:l.notice}).waitFor();
      const latest=await start(834);await latest(200);await options.waitFor({state:'hidden'});

      // ABA: previous options visit fails after a new options visit is entered.
      await show(l.options);await delay.fill('900');const previous=await start(900);
      await close(options);await show(l.options);await delay.fill('950');await focused(page,delay);
      await previous(503);assert.equal(await delay.inputValue(),'950');await focused(page,delay);
      assert.equal(await options.getByRole('alert').count(),0,'old error leaked into newer modal');
      await close(options);
      const retry=button(outer,l.retry);await retry.waitFor();
      const retried=await start(900,()=>retry.click());await retried(200);await retry.waitFor({state:'hidden'});
      await show(l.options);assert.equal(await delay.inputValue(),'900');
      const final=async()=>{await delay.fill('950');const save=await start(950);await save(200);await options.waitFor({state:'hidden'});};
      await final();
      // ABA success and a still-owned rejection with exact explicit retry.
      await show(l.options);await delay.fill('1000');const aba=await start(1000);
      await close(options);await show(l.options);await delay.fill('1050');await focused(page,delay);
      await aba(200);assert.equal(await delay.inputValue(),'1050');await focused(page,delay);
      const newer=await start(1050);await newer(200);await options.waitFor({state:'hidden'});
      await show(l.options);await delay.fill('1100');const refused=await start(1100);
      await delay.focus();await refused(503);await options.getByRole('alert').waitFor();
      assert.equal(await delay.inputValue(),'1100');await focused(page,delay);
      const explicit=await start(1100);await explicit(200);await options.waitFor({state:'hidden'});

      // Entire Keybindings component retires, not merely its child sheet.
      await show(l.options);await delay.fill('1125');const teardown=await start(1125);
      await close(options);await close(outer);
      await button(page,l.settings).click();await button(outer,l.bindings).click();await show(l.trace);
      await target.focus();await teardown(200);await focused(page,target);await close(diag);
      await show(l.options);assert.equal(await delay.inputValue(),'1125');await close(options);
      // Closing the entire settings surface cannot cancel a sent request.
      // A rejection remains visible in the global settings failure state;
      // reopening shows confirmed authority and requires a new explicit edit.
      await show(l.options);await delay.fill('1200');const closedFailure=await start(1200);
      await close(options);await close(outer);await closedFailure(503);
      await button(page,l.settings).click();await button(outer,l.bindings).click();
      await outer.getByText(zh?'保存失败':'Save failed',{exact:true}).waitFor();
      await show(l.options);assert.equal(await delay.inputValue(),'1125');
      await delay.fill('1200');const explicitAfterClose=await start(1200);
      await explicitAfterClose(200);await options.waitFor({state:'hidden'});
      // A pristine ABA editor may initially show the older optimistic
      // value, but its failure must restore the last confirmed interval.
      await show(l.options);await delay.fill('1250');const pristine=await start(1250);
      await close(options);await show(l.options);await delay.focus();
      await pristine(503);await page.waitForFunction(el=>el.value==='1200',await delay.elementHandle());
      await focused(page,delay);assert.equal(await options.getByRole('alert').count(),0);
      // Explicit no-op Save joins the confirmed transaction contract and
      // does not create a redundant PATCH.
      await button(options,l.save).click();await options.waitFor({state:'hidden'});
      assert.deepEqual(writes.map(w=>w.keybindingTapIntervalMs),[712,800,834,900,900,950,1000,1050,1100,1100,1125,1200,1200,1250]);
      assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
      console.log(locale+' GREEN: late success/retired failure, same-opening newer input, ABA/new diagnostics focus, exact retry and same-owner close');
    }finally{for(const ticket of held)ticket.reply.resolve(503);await page.close();}
  }
}
