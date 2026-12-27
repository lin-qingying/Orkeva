import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

const longPath = '/synthetic/storage/' + 'x'.repeat(180) + '  ';
const shortPath = '/synthetic/storage';
const unicodePath = '\\\\synthetic-server\\共享目录\\' + '文'.repeat(90) + ' #资料';
const snapshot = path => {
  const separator = path.startsWith('\\') ? '\\' : '/';
  const categories = [
    { id: 'tasks_data', bytes: 9000000000000, fileCount: 123456789012345, cleanable: false },
    { id: 'cache', bytes: 7500000000000, fileCount: 999999999999999, cleanable: true },
    { id: 'checkpoints', bytes: 910000000000, fileCount: 100000, cleanable: false },
    { id: 'logs', bytes: 230000000000, fileCount: 123456789, cleanable: true },
    { id: 'config', bytes: 100000000000, fileCount: 10, cleanable: false },
  ].map(category => ({ ...category, path: path + separator + category.id }));
  return { rootPath: path, scannedAt: Date.now(), totalBytes: categories.reduce((sum,x)=>sum+x.bytes,0), categories };
};

export async function exerciseStoragePathLayout(browser, { url }, { locale = 'en-US', legacy = false, output } = {}) {
  const zh = locale === 'zh-CN', width = zh ? 392 : 1280;
  const page = await makeIsolatedPage(browser,url,{locale,viewport:{width,height:zh?760:820},hasTouch:zh,deviceScaleFactor:1});
  const settings = AppSettingsSchema.parse({ locale, appearance: { reduceMotion:true, startupBehavior:'new_task' } });
  const l=zh?{settings:'设置',section:'存储空间',region:'本机已占用空间',rescan:'重新扫描',open:'打开数据目录',cache:'清理 模型与执行缓存',logs:'清理 应用运行日志',reset:'恢复默认偏好',confirm:'重置应用偏好',cancel:'取消'}:
    {settings:'Settings',section:'Storage',region:'Local disk usage',rescan:'Rescan',open:'Open data folder',cache:'Clean Model & runtime cache',logs:'Clean Application logs',reset:'Reset preferences',confirm:'Reset preferences',cancel:'Cancel'};
  let nextPath=longPath;
  const reads=[],opens=[],denied=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(path==='/api/settings')return route.fulfill({json:{settings}});
      if(path==='/api/storage/overview'){reads.push(nextPath);return route.fulfill({json:{storage:snapshot(nextPath)}});}
      if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
      if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      if(path==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(path==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      if(path==='/api/catalog/status')return route.fulfill({json:{status:null}});
      return route.fulfill({status:404,json:{}});
    }
    if(req.method()==='POST'&&path==='/api/storage/open-folder'){opens.push(path);return route.fulfill({json:{ok:true}});}
    denied.push([req.method(),path]);return route.fulfill({status:409,json:{error:'No real cleanup, preference reset or file action allowed'}});
  });
  const press=el=>zh?el.tap():el.click();
  const dialog=page.getByRole('dialog',{name:l.settings,exact:true});
  const region=dialog.getByRole('region',{name:l.region,exact:true});
  const rescan=button(region,l.rescan),open=button(region,l.open),cache=button(dialog,l.cache),logs=button(dialog,l.logs),reset=button(dialog,l.reset);
  const measurePane=()=>region.evaluate(node=>{
    let pane=node.parentElement;
    while(pane&&!/^(auto|scroll)$/.test(getComputedStyle(pane).overflowY))pane=pane.parentElement;
    if(!pane)throw Error('Missing settings scroll pane');
    const rect=pane.getBoundingClientRect();
    return {client:pane.clientWidth,scroll:pane.scrollWidth,left:pane.scrollLeft,rect:rect.toJSON()};
  });
  const verifyPath=async(path,tag)=>{
    const display=region.getByText(path.trim(),{exact:true});await display.waitFor();
    await display.scrollIntoViewIfNeeded();await paint(page);
    // Use the actual selectable DOM text and browser Range, not a substituted
    // title/aria-label or a simulated clipboard. No copy command is sent.
    const text=await display.evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      const bounds=el.closest('[role=region]').getBoundingClientRect();
      const rects=Array.from(range.getClientRects()).map(rect=>rect.toJSON());
      const data={raw:el.textContent,selected:selection.toString(),userSelect:getComputedStyle(el).userSelect,
        wrap:getComputedStyle(el).overflowWrap,whiteSpace:getComputedStyle(el).whiteSpace,tabIndex:el.tabIndex,rects,bounds:bounds.toJSON()};
      selection.removeAllRanges();return data;
    });
    const pane=await measurePane();
    const caption=display.locator('xpath=preceding-sibling::*[1]');
    assert.equal(await caption.evaluate(el=>getComputedStyle(el).whiteSpace),'nowrap','localized caption split inside the path');
    if(!zh&&tag==='long'){
      // Actual pointer selection of the first path segment, in addition to
      // the exact full DOM range above. No clipboard is touched.
      const points=await display.evaluate(el=>{
        const start=document.createRange(),end=document.createRange();
        start.setStart(el.firstChild,0);start.collapse(true);
        end.setStart(el.firstChild,15);end.collapse(true);
        const a=start.getBoundingClientRect(),b=end.getBoundingClientRect();
        return {x:a.left,y:a.top+a.height/2,end:b.left};
      });
      await page.mouse.move(points.x,points.y);await page.mouse.down();
      await page.mouse.move(points.end,points.y,{steps:8});await page.mouse.up();
      assert((await page.evaluate(()=>getSelection().toString())).startsWith('/synthetic/'),'pointer selection did not select the displayed path');
      await page.evaluate(()=>getSelection().removeAllRanges());
    }
    assert.equal(text.raw,path,'path text was altered');
    assert.equal(text.selected,path,'the actual selection changed the filesystem value');
    assert.equal(text.userSelect,'text');assert.equal(text.wrap,'anywhere');assert.equal(text.tabIndex,-1);
    assert(text.rects.every(r=>r.left>=text.bounds.left-1&&r.right<=text.bounds.right+1),'text exceeded its own card');
    assert(pane.scroll<=pane.client+1&&pane.left===0,'entire settings pane overflowed horizontally: '+JSON.stringify(pane));
    if(tag!=='short')assert(text.rects.length>1,'long unbroken fixture was not wrapped');
    else assert.equal(text.rects.length,1,'short path unnecessarily wraps');
    if(output)await region.screenshot({path:output+'/'+locale+'-'+tag+'.png',animations:'disabled'});
    return {tag,lines:text.rects.length,rawLength:text.raw.length,selectedExact:text.selected===path,tabIndex:text.tabIndex,pane};
  };
  const checkControl=async control=>{
    await control.scrollIntoViewIfNeeded();await paint(page);
    const hit=await hitSamples(control);
    assert.equal(hit.hits,9,'unreachable control '+await control.innerText()+': '+JSON.stringify(hit));
    if(zh)assert(hit.width>=31.5&&hit.height>=31.5,'touch target too small '+await control.innerText());
    assert(hit.rect.left>=0&&hit.rect.right<=width+1);
    return {label:await control.innerText(),hits:hit.hits,w:hit.width,h:hit.height};
  };
  const tabThroughPath=async()=>{
    await rescan.scrollIntoViewIfNeeded(); await rescan.focus();await focused(page,rescan);
    await page.keyboard.press('Tab');await focused(page,open);
    await page.keyboard.press('Tab');await focused(page,cache);
    await paint(page);
    assert((await hitSamples(cache)).center,'Tab focused clipped cleanup action');
    await page.keyboard.press('Shift+Tab');await focused(page,open);
    assert((await hitSamples(open)).center,'Shift+Tab focused clipped folder opener');
  };
  const result={locale,width,paths:[],controls:[]};
  try{
    await page.goto(url);await press(button(page,l.settings));await press(button(dialog,l.section));
    await region.getByText(longPath.trim(),{exact:false}).first().waitFor();await paint(page);
    if(legacy){
      const pane=await measurePane();
      assert(pane.scroll>pane.client+100,'fixture did not reproduce storage-wide overflow');
      if(output)await dialog.screenshot({path:output+'/'+locale+'-baseline.png',animations:'disabled'});
      console.log('STORAGE PATH RED',locale,pane);return;
    }
    result.paths.push(await verifyPath(longPath,'long'));
    assert(await region.getByText(zh?'位置：':'Location:',{exact:false}).first().count());
    // Test the browser's native Tab order; the path is plain selectable text,
    // not a gratuitous focus stop in an otherwise interactive form.
    await tabThroughPath();
    for(const control of [rescan,open,cache,logs,reset])result.controls.push(await checkControl(control));
    // Actual touch/pointer opens only the intercepted synthetic folder route.
    await press(open);await paint(page);assert.deepEqual(opens,['/api/storage/open-folder']);
    // Dismiss reset confirmation without ever requesting a preference change.
    await press(reset);
    const confirm=page.getByRole('dialog',{name:l.confirm,exact:true});await confirm.waitFor();
    await press(button(confirm,l.cancel));await confirm.waitFor({state:'hidden'});
    nextPath=shortPath;await press(rescan);await region.getByText(shortPath,{exact:true}).waitFor();
    result.paths.push(await verifyPath(shortPath,'short'));await tabThroughPath();
    nextPath=unicodePath;await press(rescan);await region.getByText(unicodePath,{exact:true}).waitFor();
    result.paths.push(await verifyPath(unicodePath,'unicode'));
    for(const control of [rescan,open,cache,logs,reset])await checkControl(control);
    assert.deepEqual(reads,[longPath,shortPath,unicodePath]);assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    console.log('STORAGE PATH GREEN',JSON.stringify(result));
    return result;
  }finally{await page.close();}
}
