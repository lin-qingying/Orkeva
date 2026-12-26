import assert from 'node:assert/strict';
import { AppSettingsSchema, WorkspacePickerResponseSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const badge=(scope,command)=>scope.locator('[data-shortcut-command="'+command+'"][data-shortcut-visible=true]');
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

// Use browser-computed sRGB and opacity, not design-token literals or
// screenshots inferred from a theme name. On an active grouped badge the
// nearest opaque background is the shared <kbd>. Individual editor keycaps
// each provide their own opaque background.
export async function measureKeycapText(target){
  return target.evaluate(root=>{
    const rgb=s=>{
      const m=s.match(/^rgba?\(([^)]+)\)$/);
      if(!m)throw Error('Unsupported color '+s);
      const c=m[1].split(/[, ]+/).map(Number);
      return [c[0],c[1],c[2],c[3]??1];
    };
    const luminosity=c=>c.slice(0,3).reduce((sum,channel,i)=>{
      const s=channel/255,linear=s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4;
      return sum+linear*[0.2126,0.7152,0.0722][i];
    },0);
    const composite=(fg,bg,opacity)=>fg.slice(0,3).map((v,i)=>v*opacity+bg[i]*(1-opacity));
    const nodes=[...root.querySelectorAll('kbd')].filter(kbd=>getComputedStyle(kbd).visibility==='visible'&&kbd.getClientRects().length);
    return nodes.flatMap(kbd=>{
      const bg=rgb(getComputedStyle(kbd).backgroundColor);
      if(bg[3]!==1)throw Error('Keycap background must be opaque');
      // Direct text in an individual keycap, or leaf tokens in a grouped one.
      const walker=document.createTreeWalker(kbd,NodeFilter.SHOW_TEXT);
      const records=[];
      while(walker.nextNode()){
        const text=walker.currentNode, el=text.parentElement;
        if(!el||!text.textContent.trim())continue;
        let opacity=1;
        // For a painted, active affordance, no containing element should
        // attenuate the keycap. Hidden/semantically disabled actions are not
        // passed to this assertion.
        for(let p=el;p;p=p.parentElement)opacity*=Number(getComputedStyle(p).opacity);
        const style=getComputedStyle(el), fg=rgb(style.color);
        const effective=composite(fg,bg,opacity*fg[3]);
        const light=[luminosity(effective),luminosity(bg)].sort((a,b)=>b-a);
        const range=document.createRange();range.selectNode(text);
        const r=range.getBoundingClientRect();
        records.push({text:text.textContent,foreground:fg,background:bg,effective,opacity,weight:Number(style.fontWeight),
          size:parseFloat(style.fontSize),contrast:(light[0]+.05)/(light[1]+.05),rect:r.toJSON()});
      }
      return records;
    });
  });
}

export async function assertReadableHeldBadge(target,held,expected){
  const facts=await measureKeycapText(target);
  assert.deepEqual(facts.filter(row=>row.text!=='+').map(row=>row.text),expected);
  for(const item of facts){
    assert(item.contrast>=4.5, 'Enabled shortcut text below 4.5:1: '+JSON.stringify(item));
    assert.equal(item.weight>=600,held.includes(item.text),'only the held token is emphasized');
    assert(item.opacity>=.99,'a painted active shortcut lost effective opacity');
    assert(item.rect.width>0&&item.rect.height>0,'active token was not laid out');
  }
  const strong=Math.min(...facts.filter(row=>held.includes(row.text)).map(row=>row.contrast));
  const remaining=Math.max(...facts.filter(row=>!held.includes(row.text)).map(row=>row.contrast));
  assert(strong>remaining,'held token no longer has stronger contrast than remaining instructions');
  return facts;
}

export async function exerciseShortcutContrast(browser,{url}, {theme='dark',width=1280,legacy=false,output}={}){
  const locale='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:width<500?692:820},hasTouch:width<500,deviceScaleFactor:1});
  const path='/synthetic/shortcut-colors',child=path+'/workspace';
  const settings=AppSettingsSchema.parse({locale,filePickerProvider:'orkeva',
    appearance:{theme,startupBehavior:'new_task',reduceMotion:true},
    keymap:{version:1,user:[{op:'bind',binding:{id:'toggleSidebar',commandId:'toggleSidebar',scope:'global',combo:'Shift+Alt+F8'}}]}});
  const writes=[],errors=[],result={theme,width};
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/ws',()=>{});
  await page.route('**/api/**',route=>{
    const req=route.request(),pathname=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(pathname==='/api/settings')return route.fulfill({json:{settings}});
      if(pathname==='/api/projects')return route.fulfill({json:{projects:[]}});
      if(pathname==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      if(pathname==='/api/providers')return route.fulfill({json:{providers:[]}});
      if(pathname==='/api/providers/presets')return route.fulfill({json:{presets:[]}});
      return route.continue();
    }
    if(pathname==='/api/workspace/picker'&&req.method()==='POST'){
      const b=req.postDataJSON();
      if(b.action==='browse'){
        const dir=b.path??path;
        return route.fulfill({json:WorkspacePickerResponseSchema.parse({status:'listing',path:dir,parentPath:dir===child?path:null,
          breadcrumbs:[],locations:[],truncated:false,nextOffset:null,
          entries:[{name:dir===child?'内容':'workspace',path:dir===child?dir+'/内容':child,kind:'directory',hidden:false}]})});
      }
    }
    writes.push([req.method(),pathname]);return route.fulfill({status:409,json:{error:'Synthetic fixture prevents actual mutations'}});
  });
  const capture=async (locator,label)=>{
    if(output)await locator.screenshot({path:output+'/'+theme+'-'+width+'-'+label+'.png',animations:'disabled'});
  };
  try{
    await page.goto(url);
    const sidebar=page.locator('#workbench-sidebar');
    const collapse=button(sidebar,'收起侧边栏');
    await collapse.waitFor();
    // Default keycap size/variant, ordinary workbench action.
    await page.keyboard.down('Shift');
    const ordinary=badge(collapse,'toggleSidebar');
    // The badge can be adjacent to the native button, not nested in it.
    const defaultBadge=await ordinary.count()?ordinary:badge(page,'toggleSidebar');
    await defaultBadge.waitFor();await paint(page);
    result.default=await measureKeycapText(defaultBadge);
    assert(result.default.every(row=>row.size===10),'default keycap text geometry changed');
    if(!legacy)await assertReadableHeldBadge(defaultBadge,['Shift'],['Shift','Alt','F8']);
    await capture(defaultBadge,'default');
    await page.keyboard.up('Shift');await defaultBadge.waitFor({state:'detached'});
    await button(sidebar,'添加本地项目').click();
    const dialog=page.getByRole('dialog',{name:'选择文件夹',exact:true}),list=dialog.getByRole('listbox',{name:'文件夹',exact:true});
    const addr=dialog.getByRole('textbox',{name:'位置',exact:true}),go=button(dialog,'前往'),back=button(dialog,'后退'),forward=button(dialog,'前进');
    await list.getByRole('option',{name:'workspace',exact:true}).waitFor();await focused(page,list);
    assert(await back.isDisabled()&&await forward.isDisabled());
    await page.keyboard.down('Shift');await paint(page);
    assert.equal(await badge(dialog,'filePicker.back').count(),0,'disabled Back revealed a shortcut');
    await page.keyboard.up('Shift');
    await addr.click();await addr.fill(child);await go.click();
    await list.getByRole('option',{name:'内容',exact:true}).waitFor();await focused(page,list);
    const before=await back.boundingBox();
    await page.keyboard.down('Shift');
    const compact=badge(dialog,'filePicker.back');await compact.waitFor();await paint(page);
    result.compact=await measureKeycapText(compact);
    assert(result.compact.every(row=>row.size===9),'compact keycap text geometry changed');
    await capture(dialog,'compact-dialog');await capture(compact,'compact');
    if(legacy){
      for(const data of [result.default,result.compact]){
        assert(data.find(x=>x.text==='Shift').contrast>=4.5);
        assert(data.some(x=>x.text==='Alt'&&x.contrast<4.5),'expected production baseline to fail contrast');
      }
    }else{
      await assertReadableHeldBadge(compact,['Shift'],['Shift','Alt','ArrowLeft']);
    }
    assert.deepEqual(await back.boundingBox(),before,'held hints changed action geometry');
    assert.equal(await badge(dialog,'filePicker.forward').count(),0);
    assert.equal(await forward.getAttribute('aria-keyshortcuts'),null);
    await page.keyboard.up('Shift');await compact.waitFor({state:'detached'});
    await button(dialog,'取消').click();
    // Always-visible editor individual keycaps are not attenuated, even
    // when a gesture is not currently being pressed.
    await button(page,'设置').click();await button(page,'快捷键').click();
    const query=page.getByRole('textbox',{name:'按命令、快捷键、作用域、条件或来源搜索',exact:true});
    await query.fill('F8');
    const row=page.locator('[data-keymap-command="toggleSidebar"]');await row.waitFor();
    result.individual=await measureKeycapText(row);
    assert(result.individual.some(r=>r.text==='F8'));
    assert(result.individual.every(r=>r.contrast>=4.5&&r.opacity>=.99&&r.weight===400&&r.size===10));
    await capture(row,'individual');
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
    console.log('KEYCAP CONTRAST',legacy?'RED':'GREEN',JSON.stringify(result));
    return result;
  }finally{await page.close();}
}
