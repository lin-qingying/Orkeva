import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const providerId='qa-number-editor';
const modelId='synthetic-number-model';
const model={
  id:modelId, displayName:modelId, maker:'Synthetic', source:'manual', metadataSource:'manual', userEdited:false, picked:true,
  modalities:{input:['text'],output:['text']}, capabilities:{reasoning:true},
  reasoningConfig:{supportedEfforts:[], defaultEffort:'', budgetTokens:16000},
  limit:{context:200000,input:180000,output:16384},
};
const provider={
  id:providerId,name:'QA number editor',enabled:true,primaryProtocol:'chat',
  endpoints:{chat:'http://127.0.0.1:1/never-dispatch'},keys:[],
  keyRoutingStrategy:'priority',authHeader:'auto',customHeaders:{},extraBody:'',proxyMode:'direct',proxyUrl:'',
  timeoutMs:60000,maxConcurrency:4,maxRetries:2,streamEnabled:true,priceRate:1,models:[model],
};
const labels={
 'en-US':{settings:'Settings',network:'Network & Proxy',providers:'Providers & Models',timeout:'Default timeout (ms)',retries:'Automatic retries',
   configure:'Configure model: '+modelId, model:'Model Configuration', context:'Context window',input:'Max input',output:'Max output',budget:'Thinking budget tokens (optional)',apply:'Apply',save:'Save provider',test:'Test model'},
 'zh-CN':{settings:'设置',network:'网络与出站代理',providers:'供应商与模型',timeout:'全局请求超时 (ms)',retries:'失败自动重试次数',
   configure:'配置模型：'+modelId,model:'模型参数与能力配置',context:'总上下文窗口',input:'最大输入 Token',output:'最大输出 Token',budget:'思考 Token 预算（可选）',apply:'应用配置',save:'保存此供应商',test:'测试此模型'},
};

async function fixture(browser,url,locale,touch){
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:touch?392:1280,height:820},...(touch?{hasTouch:true,isMobile:true}: {})});
  const initial=await page.request.get(url+'/api/settings');
  assert(initial.ok(),await initial.text());
  const {settings:original}=await initial.json();
  let current={...original,locale,filePickerProvider:'orkeva',appearance:{...original.appearance,reduceMotion:true},
    network:{...original.network,defaultTimeoutMs:60000,maxRetries:2}};
  let currentProvider=structuredClone(provider);
  const settingsWrites=[],providerWrites=[],denied=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
    if(method==='GET'){
      if(path==='/api/settings')return route.fulfill({json:{settings:current}});
      if(path==='/api/providers')return route.fulfill({json:{providers:[currentProvider]}});
      return route.continue();
    }
    if(method==='PATCH'&&path==='/api/settings'){
      const body=request.postDataJSON(); settingsWrites.push(body);
      current={...current,...body,network:{...current.network,...body.network}};
      return route.fulfill({json:{settings:current}});
    }
    if(method==='PATCH'&&path==='/api/providers/'+providerId){
      const body=request.postDataJSON(); providerWrites.push(body);
      currentProvider={...currentProvider,...body};
      return route.fulfill({json:{provider:currentProvider}});
    }
    denied.push([method,path]); return route.fulfill({status:409,json:{error:'No real actions allowed'}});
  });
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const l=labels[locale];
  await button(page,l.settings).click();
  const settings=page.getByRole('dialog',{name:l.settings,exact:true});
  await button(settings,l.network).click();
  const spin=(scope,name)=>scope.getByRole('spinbutton',{name,exact:true});
  const timeout=spin(settings,l.timeout),retries=spin(settings,l.retries);
  const openModel=async()=>{
    await button(settings,l.providers).click();
    await settings.getByRole('button',{name:/^QA number editor/}).click();
    const row=settings.getByRole('group',{name:modelId,exact:true});
    await button(row,l.configure).click();
    const dialog=page.getByRole('dialog',{name:l.model,exact:true});
    await dialog.waitFor();
    return dialog;
  };
  return {page,l,settings,timeout,retries,openModel,spin,settingsWrites,providerWrites,
    async close(){try{
      assert.deepEqual(denied,[]); assert.deepEqual(errors,[]);
      assert.deepEqual((await (await page.request.get(url+'/api/settings')).json()).settings,original);
    }finally{await page.close();}}
  };
}

async function typeMalformed(page,field,text){
  await field.focus(); await page.keyboard.press('Control+A');
  await page.keyboard.type(text);
  assert.deepEqual(await field.evaluate(el=>({value:el.value,bad:el.validity.badInput})),{value:'',bad:true},'real number input must report native badInput');
  await page.keyboard.press('Tab'); await paint(page);
}
async function assertInvalid(field){
  assert.equal(await field.getAttribute('aria-invalid'),'true');
  const linked=await field.evaluate(el=>(el.getAttribute('aria-describedby')||'').split(' ').map(id=>document.getElementById(id))
    .find(node=>node?.getAttribute('role')==='alert')?.textContent);
  assert(linked?.trim(),'the invalid input must have a linked visible error');
}
async function waitCount(writes,n){
  const deadline=Date.now()+6000;
  while(writes.length<n&&Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
  assert.equal(writes.length,n);
}

export async function exerciseSettingsNumeric(browser,{url},{legacy=false}={}){
 for(const [locale,touch] of [['en-US',false],['zh-CN',true]]){
  const f=await fixture(browser,url,locale,touch);
  const {page,l,settings,timeout,retries,openModel,spin,settingsWrites,providerWrites}=f;
  try{
    await typeMalformed(page,retries,'2e');
    if(legacy) await waitCount(settingsWrites,1);
    await typeMalformed(page,timeout,'6e');
    if(legacy) {
      await waitCount(settingsWrites,2);
      assert.deepEqual(settingsWrites,[{network:{maxRetries:0}},{network:{defaultTimeoutMs:5000}}]);
    } else {
      assert.deepEqual(settingsWrites,[]);
      await assertInvalid(retries);
      await assertInvalid(timeout);
      await timeout.fill(''); await page.keyboard.press('Tab'); await paint(page);
      await assertInvalid(timeout);
      await retries.fill('9'); await page.keyboard.press('Tab'); await paint(page);
      await assertInvalid(retries);
      assert.deepEqual(settingsWrites,[],'blank and out-of-range are not committed');
      await retries.fill('0'); await page.keyboard.press('Tab');
      await waitCount(settingsWrites,1);
      assert.deepEqual(settingsWrites,[{network:{maxRetries:0}}]);
      await timeout.fill('62000'); await timeout.press('Enter');
      await waitCount(settingsWrites,2);
      assert.deepEqual(settingsWrites[1],{network:{defaultTimeoutMs:62000}});
    }
    const dialog=await openModel();
    const context=spin(dialog,l.context);
    const budget=legacy?dialog.getByPlaceholder('16000',{exact:true}):spin(dialog,l.budget);
    await typeMalformed(page,context,'4e');
    await typeMalformed(page,budget,'6e');
    const apply=button(dialog,l.apply);
    if(!legacy){
      await assertInvalid(context);
      await assertInvalid(budget);
      assert(await apply.isDisabled());
      assert(await button(dialog,l.test).isDisabled());
      assert.equal(providerWrites.length,0);
      await context.focus(); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
      await page.keyboard.press('Tab');
      assert.equal(await context.getAttribute('aria-invalid'),null,'native malformed-to-empty is intentional clear');
      await context.fill('240000'); await page.keyboard.press('Tab');
      await budget.fill('0'); await page.keyboard.press('Tab');
      await assertInvalid(budget);
      assert(await apply.isDisabled());
      await typeMalformed(page,budget,'6e');
      await budget.focus(); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
      await page.keyboard.press('Tab');
      assert.equal(await budget.getAttribute('aria-invalid'),null);
      assert(await apply.isEnabled());
    }
    await apply.click(); await dialog.waitFor({state:'hidden'});
    await button(settings,l.save).click();
    await waitCount(providerWrites,1);
    const saved=providerWrites[0].models[0];
    assert.equal(saved.limit.context,legacy?undefined:240000);
    assert.equal(saved.reasoningConfig.budgetTokens,undefined);
    assert.equal(saved.limit.input,180000);
    assert.equal(saved.limit.output,16384);
    console.log(locale,legacy?'RED: 2e→0, 6e→5000 and malformed model context/budget removed on actual Save':'GREEN: native badInput rejected, intentional zero saved, corrections committed, intentional budget clear distinct; unaffected model limits preserved');
  }finally{await f.close();}
 }
}
