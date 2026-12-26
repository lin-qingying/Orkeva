import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
const a={id:'qa-mcp-alpha',name:'Alpha',command:'synthetic-never-start-alpha',args:[],env:{},enabled:true};
const b={id:'qa-mcp-beta',name:'Beta',command:'synthetic-never-start-beta',args:[],env:{},enabled:true};

export async function exerciseMcpSettingsRebase(browser,{url},{legacy=false}={}){
  for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
    const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:850},hasTouch:zh});
    const settings=(await(await page.request.get(url+'/api/settings')).json()).settings;
    assert.deepEqual(settings.mcpServers,[],'fixture must never inspect actual configured MCP');
    const base={...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}};
    let authority=[a,b], failRead=true, reads=0;
    const armed=[],phases=[],writes=[],reconnects=[],unexpected=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.routeWebSocket('**/*',()=>{});
    await page.route('**/api/**',async route=>{
      const req=route.request(),path=new URL(req.url()).pathname;
      if(req.method()==='GET'){
        if(path==='/api/settings')return route.fulfill({json:{settings:{...base,mcpServers:authority}}});
        if(path==='/api/tools'){
          reads++; if(failRead){failRead=false;return route.fulfill({status:503,json:{error:'Synthetic GET failure'}});}
          return route.fulfill({json:{tools:[],mcpServers:authority.map(server=>({id:server.id,name:server.name,enabled:server.enabled,status:'disconnected',toolCount:0,tools:[]}))}});
        }
        if(path==='/api/projects')return route.fulfill({json:{projects:[]}});
        if(path==='/api/tasks')return route.fulfill({json:{tasks:[]}});
        return route.fulfill({json:{}});
      }
      if(req.method()==='POST'&&path==='/api/tools/mcp/reload'){reconnects.push(path);return route.fulfill({status:409,json:{}});}
      if(req.method()==='PATCH'&&path==='/api/settings'){
        const body=req.postDataJSON();writes.push(body);const phase=armed.shift();
        if(!phase){unexpected.push(body);return route.fulfill({status:409,json:{}});}
        phase.arrive.resolve(body);const {status,weak}=await phase.release.promise;
        if(status===200&&!weak)authority=body.mcpServers;
        return route.fulfill({status,json:status===200?{settings:{...base,mcpServers:authority}}:{error:'Synthetic rejection'}});
      }
      unexpected.push([req.method(),path]);return route.fulfill({status:409,json:{}});
    });
    const dialog=page.getByRole('dialog',{name:zh?'设置':'Settings',exact:true}),mcp=btn(dialog,zh?'工具与 MCP':'Tools & MCP'),general=btn(dialog,zh?'通用与外观':'General & Appearance');
    const row=name=>dialog.getByRole('group',{name,exact:true}),toggle=name=>row(name).getByRole('switch');
    const reconnect=btn(dialog,zh?'重新连接':'Reconnect'), add=btn(dialog,zh?'添加':'Add');
    const remove=name=>row(name).getByRole('button',{name:zh?`移除 MCP 服务：${name}`:`Remove MCP server: ${name}`,exact:true});
    const nameField=dialog.getByRole('textbox',{name:zh?'服务名称':'Server name',exact:true}),commandField=dialog.getByRole('textbox',{name:zh?'启动命令':'Command',exact:true});
    const toggleError=name=>row(name).getByRole('alert').filter({hasText:zh?'无法更改 MCP 服务状态，请重试。':'Could not change the MCP server. Try again.'});
    const checked=async(name,desired)=>page.waitForFunction(({el,value})=>el.getAttribute('aria-checked')===String(value),{el:await toggle(name).elementHandle(),value:desired});
    const arm=()=>{
      const phase={arrive:Promise.withResolvers(),release:Promise.withResolvers()};
      armed.push(phase);phases.push(phase);return phase;
    };
    const body=async phase=>{
      let timer;
      try{return await Promise.race([phase.arrive.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Expected intercepted settings request did not arrive')),10000)})]);}
      finally{clearTimeout(timer);}
    };
    const settle=async(phase,status=200,weak=false)=>{
      const response=page.waitForResponse(r=>r.url().endsWith('/api/settings')&&r.request().method()==='PATCH');
      phase.release.resolve({status,weak});assert.equal((await response).status(),status);await paint(page);
    };
    const open=async()=>{await btn(page,zh?'设置':'Settings').click();await mcp.click();await toggle('Alpha').waitFor();};
    const remount=async()=>{await general.click();await row('Alpha').waitFor({state:'hidden'});await mcp.click();await toggle('Alpha').waitFor();};
    try{
      await page.goto(url);await open();
      const retry=btn(dialog,zh?'重试工具列表':'Retry tool catalog');await retry.waitFor();await retry.click();
      await retry.waitFor({state:'hidden'});assert.equal(reconnects.length,0);
      const pa=arm(),pb=arm();
      await toggle('Alpha').click();assert.deepEqual(await body(pa),{mcpServers:[{...a,enabled:false},b]});
      await toggle('Beta').click();await checked('Beta',false);assert.equal(writes.length,1,'full-list configuration writes must be serial');
      assert(await reconnect.isDisabled());await settle(pa,503);
      const second=await body(pb);
      if(legacy){
        assert.deepEqual(second,{mcpServers:[{...a,enabled:false},{...b,enabled:false}]});
        await settle(pb);await page.reload();await open();await checked('Alpha',false);await checked('Beta',false);
        console.log('RED',locale,width,'failed Alpha resurrected inside Beta whole-array PATCH and after reload');continue;
      }
      assert.deepEqual(second,{mcpServers:[a,{...b,enabled:false}]});
      await checked('Alpha',true);await checked('Beta',false);await toggleError('Alpha').waitFor();
      await remount();await checked('Alpha',true);await checked('Beta',false);await toggleError('Alpha').waitFor();assert(await reconnect.isDisabled());
      await settle(pb);await checked('Alpha',true);await checked('Beta',false);await toggleError('Alpha').waitFor();
      await page.reload();await open();await checked('Alpha',true);await checked('Beta',false);
      // Same-target later undo: if the first write rejects, the confirmed value
      // already satisfies the last intention, so it must not restart MCP.
      const undo=arm();await toggle('Alpha').click();await body(undo);await toggle('Alpha').click();await checked('Alpha',true);
      const before=writes.length;await settle(undo,503);
      await page.waitForFunction(el=>!el.disabled,await reconnect.elementHandle());
      assert.equal(writes.length,before);assert.equal(await toggleError('Alpha').count(),0);
      // Add is also an exact queued intent; hold earlier toggle then queue add,
      // preserve pending/draft on remount and edits made after submission.
      const pToggle=arm(),pAdd=arm();
      await toggle('Alpha').click();await body(pToggle);
      await nameField.fill('Gamma');await commandField.fill('synthetic-never-start-gamma');await add.click();
      await settle(pToggle,503);
      const addBody=await body(pAdd);
      assert.equal(addBody.mcpServers.length,3);assert.deepEqual(addBody.mcpServers.slice(0,2),authority);
      const gamma=addBody.mcpServers[2];assert.equal(gamma.name,'Gamma');assert.equal(gamma.command,'synthetic-never-start-gamma');
      await remount();assert(await add.isDisabled());assert.equal(await nameField.inputValue(),'Gamma');
      await nameField.fill('Next draft');await commandField.fill('synthetic-next-draft');
      await settle(pAdd);await row('Gamma').waitFor();
      assert.equal(await nameField.inputValue(),'Next draft');assert.equal(await commandField.inputValue(),'synthetic-next-draft');
      // Remove while a toggle is pending: exact row intent; remount during
      // removal retains pending ghost but may not duplicate its write.
      const pToggle2=arm(),pRemove=arm();
      await toggle('Alpha').click();await body(pToggle2);
      await remove('Gamma').click();await settle(pToggle2,503);
      assert.deepEqual(await body(pRemove),{mcpServers:authority.filter(server=>server.id!==gamma.id)});
      await remount();await row('Gamma').waitFor();assert.equal(await remove('Gamma').getAttribute('aria-disabled'),'true');
      await settle(pRemove);await row('Gamma').waitFor({state:'hidden'});
      await checked('Alpha',true);await checked('Beta',false);
      // Weak 200 is a rejected requested intent, not confirmation that a new
      // value was stored. The committed list still owns the rendered state.
      const weak=arm();await toggle('Beta').click();await body(weak);await settle(weak,200,true);await checked('Beta',false);await toggleError('Beta').waitFor();
      const rejectedAdd=arm();await nameField.fill('Rejected add');await commandField.fill('synthetic-rejected-add');
      await add.click();await body(rejectedAdd);await remount();assert(await add.isDisabled());
      await nameField.fill('Retained later draft');await commandField.fill('synthetic-retained-later');
      await settle(rejectedAdd,503);await row('Rejected add').waitFor({state:'hidden'});
      const addError=dialog.getByRole('alert').filter({hasText:zh?'无法添加 MCP 服务，已保留填写内容。请重试。':'Could not add the MCP server. Your draft was kept. Try again.'});
      await addError.waitFor();await remount();await addError.waitFor();
      assert.equal(await nameField.inputValue(),'Retained later draft');assert.equal(await commandField.inputValue(),'synthetic-retained-later');
      const rejectedRemove=arm();await remove('Beta').click();await body(rejectedRemove);await remount();await settle(rejectedRemove,503);
      const removeError=row('Beta').getByRole('alert').filter({hasText:zh?'无法移除 MCP 服务，请重试。':'Could not remove the MCP server. Try again.'});
      await removeError.waitFor();await remount();await removeError.waitFor();await checked('Beta',false);
      assert.equal(reconnects.length,0);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
      console.log('GREEN',locale,width,'confirmed list intent replay, remount, add/remove, newer edit, retry and weak receipt, zero reconnects');
    }finally{for(const phase of phases)phase.release.resolve({status:409});await page.close();}
  }
}
