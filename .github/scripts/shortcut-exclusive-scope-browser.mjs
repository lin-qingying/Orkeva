import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const language={
  'en-US':{settings:'Settings',keys:'Keybindings',search:/^Search by command, shortcut/,editor:'Keyboard Shortcut',
    stroke:'First stroke',ok:'OK',cancel:'Cancel',close:'Close',collapse:'Collapse sidebar',expand:'Expand sidebar',
    add:'Add local project',folder:'Select folder',refresh:'Refresh current folder',sidebar:'Toggle sidebar',
    assigned:'Already assigned to:',potential:'Potential conflicts:',conditional:'May overlap in some contexts'},
  'zh-CN':{settings:'设置',keys:'快捷键',search:/^按命令、快捷键/,editor:'键盘快捷键',
    stroke:'第一次按下',ok:'确定',cancel:'取消',close:'关闭',collapse:'收起侧边栏',expand:'展开侧边栏',
    add:'添加本地项目',folder:'选择文件夹',refresh:'刷新当前文件夹',sidebar:'切换侧边栏',
    assigned:'已分配给：',potential:'可能冲突：',conditional:'可能在部分上下文中重叠'},
};

export async function exerciseShortcutExclusiveScope(browser,{url},{legacy=false}={}){
  for(const locale of ['en-US','zh-CN']){
    const zh=locale==='zh-CN', l=language[locale];
    const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh});
    await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{configurable:true,get:()=> 'Win32'}));
    let current=AppSettingsSchema.parse({locale,filePickerProvider:'orkeva',keybindings:{},keymap:{version:1,user:[],profiles:[],workspaces:[]},
      appearance:{startupBehavior:'new_task',reduceMotion:true}});
    const act=target=>zh?target.tap():target.click();
    const writes=[],browse=[],unexpected=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.routeWebSocket('**/*',()=>{});
    await page.route('**/api/**',route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(p==='/api/settings'&&req.method()==='PATCH'){
        const body=req.postDataJSON();writes.push(body);
        current=AppSettingsSchema.parse({...current,...body});
        return route.fulfill({json:{settings:current}});
      }
      if(p==='/api/workspace/picker'&&req.method()==='POST'){
        const body=req.postDataJSON();browse.push(body);
        return route.fulfill({json:{status:'listing',path:'/synthetic-scope-root',parentPath:null,breadcrumbs:[],locations:[],
          entries:[{path:'/synthetic-scope-root/'+(body.refresh?'fresh':'original'),name:body.refresh?'fresh':'original',kind:'directory',hidden:false}],
          nextOffset:null,truncated:false}});
      }
      if(req.method()!=='GET'){
        unexpected.push(req.method()+' '+p);return route.fulfill({status:409,json:{}});
      }
      const json=p==='/api/settings'?{settings:current}:p==='/api/projects'?{projects:[]}:p==='/api/tasks'?{tasks:[]}:
        p==='/api/providers'?{providers:[]}:p==='/api/providers/presets'?{presets:[]}:p==='/api/catalog/status'?{status:null}:{};
      return route.fulfill({json});
    });
    const settings=page.getByRole('dialog',{name:l.settings,exact:true});
    const editor=page.getByRole('dialog',{name:l.editor,exact:true});
    const heading=name=>editor.getByRole('heading',{name,exact:true});
    const conflicts=()=>editor.locator('section[aria-live="polite"] li');
    const row=id=>settings.locator('[data-keymap-command="'+id+'"]');
    const binding=id=>row(id).locator('[data-keymap-binding="'+id+'"]');
    const record=async(id,key)=>{
      await settings.getByRole('textbox',{name:l.search}).fill(id);
      await act(binding(id));await editor.waitFor();
      // The visible capture editor (not an imported keymap or direct setting).
      await act(button(editor,l.stroke));await editor.locator('[data-shortcut-capture="active"]').waitFor();
      await page.keyboard.press(key);await paint(page);
    };
    const cancel=async()=>{await act(button(editor,l.cancel));await editor.waitFor({state:'hidden'});};
    const noConflict=async()=>{
      assert.equal(await conflicts().count(),0);
      assert.equal(await heading(l.assigned).count(),0);
      assert.equal(await heading(l.potential).count(),0);
      await button(editor,l.ok).waitFor();
    };
    const realConflict=async(name,conditional=false)=>{
      await heading(l.assigned).waitFor();
      assert.equal(await conflicts().count(),1);
      assert((await conflicts().innerText()).includes(name));
      assert.equal((await conflicts().innerText()).includes(l.conditional),conditional);
      assert((await editor.ariaSnapshot()).includes(name),'real conflict hidden from accessibility tree');
      await cancel();
    };
    try{
      await page.goto(url);await act(button(page,l.settings));await act(button(settings,l.keys));
      await record('toggleSidebar','F8');
      if(legacy){
        console.log('RED editor actual contents',await editor.innerText());
        await heading(l.assigned).waitFor();
        assert((await conflicts().innerText()).includes(l.refresh));
        assert((await conflicts().innerText()).includes(l.conditional));
        console.log(locale+' RED: separate exclusive picker refresh wrongly listed against workbench sidebar');
      } else await noConflict();
      const saved=page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/settings'&&r.ok());
      await act(button(editor,l.ok));await saved;await editor.waitFor({state:'hidden'});
      await binding('toggleSidebar').getByText('F8',{exact:true}).waitFor();
      assert.equal(writes.length,1);assert.equal(current.keymap.user.length,1);
      assert.equal(current.keymap.user[0].binding.commandId,'toggleSidebar');
      assert.equal(current.keymap.user[0].binding.combo,'F8');
      if(!legacy){
        // Same global scope: exact conflict; same picker scope: exact conflict.
        // Neither should incorrectly include the other exclusive owner.
        await record('openSettings','F8');await realConflict(l.sidebar);
        await record('filePicker.up','F8');await realConflict(l.refresh);
        // A genuinely intersecting global/canvas domain still needs its
        // conditional warning. A blanket cross-scope suppression is wrong.
        await record('autoLayout','F8');await realConflict(l.sidebar,true);
        // A different key rules out a special F8 exception.
        await record('toggleAssistant','F2');await noConflict();await cancel();
      }
      await act(button(settings,l.close));await settings.waitFor({state:'hidden'});
      const collapse=button(page,l.collapse),expand=button(page,l.expand),add=button(page,l.add);
      await collapse.waitFor();await collapse.focus();
      await page.keyboard.press('F8');await expand.waitFor();assert.equal(browse.length,0);
      await page.keyboard.press('F8');await collapse.waitFor();assert.equal(browse.length,0);
      await act(add);
      const picker=page.getByRole('dialog',{name:l.folder,exact:true});
      const list=picker.getByRole('listbox');
      await list.getByRole('option',{name:'original',exact:true}).waitFor();await focused(page,list);
      assert.equal(browse.length,1);
      await page.keyboard.press('F8');
      await list.getByRole('option',{name:'fresh',exact:true}).waitFor();
      await paint(page);
      assert.equal(browse.length,2);assert.equal(browse[1].refresh,true);
      await focused(page,list);assert(await picker.isVisible());
      await page.keyboard.press('Escape');await picker.waitFor({state:'hidden'});await focused(page,add);
      await collapse.waitFor();assert.equal(await expand.count(),0);
      assert.equal(browse.length,2);
      await page.keyboard.press('F8');await expand.waitFor();
      assert.equal(browse.length,2);assert.equal(writes.length,1);
      assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
      console.log(locale+' exclusive scope: saved F8 workbench toggles and picker refreshes once; focus restored; '+(legacy?'known false warning':'only actually overlapping commands reported'));
    }finally{await page.close();}
  }
}
