import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const providerId='audit-synthetic-provider';
const l={
 'en-US':{settings:'Settings',providers:'Providers & Models',roleTitle:'Default models by role',roleEmpty:'Pick models in any enabled provider to assign defaults per node role.',
   default:'Global default',assistant:'Graph assistant',select:'Select model',inherit:'Inherit default',unset:'No global default',unavailable:'Unavailable model:',failure:'Could not save this model assignment. Choose again to retry.'},
 'zh-CN':{settings:'设置',providers:'供应商与模型',roleTitle:'按角色分配默认模型',roleEmpty:'配置供应商并勾选模型后，可在此为全局默认、图助手与各类节点分配专属模型。',
   default:'全局默认模型',assistant:'图助手',select:'选择模型',inherit:'跟随默认',unset:'未设置全局默认模型',unavailable:'不可用模型：',failure:'未能保存此模型分配，请重新选择后重试。'},
};
const model=(id,pricing)=>({id,displayName:id,maker:'Synthetic',source:'manual',metadataSource:'manual',userEdited:false,picked:true,
  modalities:{input:['text'],output:['text']},capabilities:{},reasoningConfig:{supportedEfforts:[],defaultEffort:''},limit:{},...(pricing?{pricing}:{})});
const provider=(id,name,enabled,models)=>({id,name,enabled,primaryProtocol:'chat',endpoints:{chat:'http://127.0.0.1:1/synthetic-never-dispatch'},keys:[],
  keyRoutingStrategy:'priority',authHeader:'auto',customHeaders:{},extraBody:'',proxyMode:'direct',proxyUrl:'',timeoutMs:60000,maxConcurrency:4,
  maxRetries:2,streamEnabled:true,priceRate:1,models});
const selectedId='disabled-model-id';
const deletedId='deleted-provider/deleted-model-id';
const configured=provider(providerId,'QA synthetic provider',false,[model(selectedId)]);
const other=provider('other-qa-provider','QA configured other provider',true,[model('available-model-id')]);

async function scenario(browser,url,locale,mode){
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:locale==='zh-CN'?392:1280,height:820},
    ...(locale==='zh-CN'?{hasTouch:true,isMobile:true}:{})});
  const actual=await page.request.get(url+'/api/settings');
  const {settings:original}=await actual.json();
  let settings={...original,locale,filePickerProvider:'orkeva',appearance:{...original.appearance,reduceMotion:true},
    roleModels:{...original.roleModels,defaultModel:providerId+'/'+selectedId,assistant:deletedId}};
  const providers=mode==='empty'?[configured]:[configured,other];
  const writes=[],denied=[],errors=[];
  let rejectNext=true;
  page.on('pageerror',err=>errors.push(err.message));
  await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
    const req=route.request(),pathname=new URL(req.url()).pathname;
    if(req.method()==='GET'){
      if(pathname==='/api/settings')return route.fulfill({json:{settings}});
      if(pathname==='/api/providers')return route.fulfill({json:{providers}});
      return route.continue();
    }
    if(req.method()==='PATCH'&&pathname==='/api/settings'){
      const patch=req.postDataJSON(); writes.push(patch);
      if(rejectNext){ // a weak HTTP 200 that did not accept the selected leaf
        rejectNext=false;
        return route.fulfill({json:{settings}});
      }
      settings={...settings,roleModels:{...settings.roleModels,...patch.roleModels}};
      return route.fulfill({json:{settings}});
    }
    denied.push([req.method(),pathname]);return route.fulfill({status:409,json:{error:'All real operations blocked'}});
  });
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const a=l[locale]; await button(page,a.settings).click();
    const dialog=page.getByRole('dialog',{name:a.settings,exact:true});
    await button(dialog,a.providers).click();
    const roleDefault=button(dialog,a.default),roleAssistant=button(dialog,a.assistant);
    await roleDefault.waitFor(); await roleAssistant.waitFor();
    if(mode==='empty') await dialog.getByText(a.roleEmpty,{exact:true}).waitFor();
    assert.match(await roleDefault.innerText(),new RegExp(a.unavailable));
    assert.match(await roleDefault.innerText(),new RegExp(selectedId));
    assert.match(await roleAssistant.innerText(),new RegExp(deletedId));
    const panel=page.getByRole('dialog',{name:a.select,exact:true});
    const list=panel.getByRole('listbox');
    const choose=async(trigger,label,keyboard=false)=>{
      await trigger.click(); await panel.waitFor();
      const row=list.getByRole('option',{name:label,exact:true});
      await row.waitFor();
      if(mode==='empty') assert.equal(await list.getByRole('option').count(),1,'unavailable saved references must not become runnable models');
      if(keyboard) {
        assert.equal(await panel.getByRole('combobox').getAttribute('aria-activedescendant'),await row.getAttribute('id'));
        await page.keyboard.press('Enter');
      } else await row.click();
      await panel.waitFor({state:'hidden'});
    };
    // Reject the initial clear through a weak receipt, then confirm a different
    // role. A later successful write must not clear the owning role error.
    await choose(roleDefault,a.unset);
    const failure=dialog.getByRole('alert').filter({hasText:a.failure});
    await failure.waitFor();
    assert.match(await roleDefault.innerText(),new RegExp(selectedId));
    assert((await roleDefault.getAttribute('aria-describedby')).split(' ').includes(await failure.getAttribute('id')));
    assert(!(await roleAssistant.getAttribute('aria-describedby')).split(' ').includes(await failure.getAttribute('id')));
    await choose(roleAssistant,a.inherit,true);
    await page.waitForFunction(el=>!el.hasAttribute('aria-busy'),await roleAssistant.elementHandle());
    assert.equal((await roleAssistant.innerText()).trim(),a.inherit);
    await failure.waitFor();
    assert.deepEqual(writes,[{roleModels:{defaultModel:''}},{roleModels:{assistant:''}}]);
    const chosen=mode==='empty'?a.unset:'available-model-id';
    await choose(roleDefault,chosen);
    await page.waitForFunction(el=>!el.hasAttribute('aria-busy'),await roleDefault.elementHandle());
    await failure.waitFor({state:'hidden'});
    assert.equal((await roleDefault.innerText()).trim(),chosen);
    const confirmed=mode==='empty'?'':'other-qa-provider/available-model-id';
    assert.deepEqual(writes,[{roleModels:{defaultModel:''}},{roleModels:{assistant:''}},{roleModels:{defaultModel:confirmed}}]);
    assert.equal(settings.roleModels.defaultModel,confirmed);
    assert.equal(settings.roleModels.assistant,'');
    // Refresh the actual page: no optimistic-only value or identity is enough.
    await page.reload({waitUntil:'domcontentloaded'});
    await button(page,a.settings).click(); await button(dialog,a.providers).click();
    await roleDefault.waitFor();
    assert.equal((await roleDefault.innerText()).trim(),chosen);
    assert.equal((await roleAssistant.innerText()).trim(),a.inherit);
    assert.equal(await dialog.getByRole('alert').filter({hasText:a.failure}).count(),0);
    assert.equal(writes.length,3);
    console.log(locale,mode,'role references truthful; one rejected weak receipt retained exact field feedback; independent clear and retry persisted across reload, no unavailable models offered');
    assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
    assert.deepEqual((await (await page.request.get(url+'/api/settings')).json()).settings,original);
  } finally {await page.close();}
}

export async function exerciseRoleModelRecovery(browser,{url}){
  for(const locale of ['en-US','zh-CN']){
    for(const mode of ['empty','partial'])await scenario(browser,url,locale,mode);
  }
}
