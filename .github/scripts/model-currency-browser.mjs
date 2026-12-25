import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const providerId='currency-display-audit';
const providerName='QA Currency Fixtures';
const endpoint='http://127.0.0.1:1/synthetic-never-dispatch';
const cnyId='fetched-cny-price';
const usdId='fetched-usd-price';
const storedCny='stored-cny-price';
const storedUsd='stored-usd-price';
const labels={
  'en-US':{settings:'Settings',providers:'Providers & Models',pricing:'Model Pricing',fetch:'Fetch & pick models',catalog:/^Browse Models ·/,
    model:'Model Configuration',close:'Close',configure:id=>'Configure model: '+id,inLabel:'In',outLabel:'Out'},
  'zh-CN':{settings:'设置',providers:'供应商与模型',pricing:'模型定价',fetch:'拉取并选择上游模型',catalog:/^选择上游模型 ·/,
    model:'模型参数与能力配置',close:'关闭',configure:id=>'配置模型：'+id,inLabel:'输入',outLabel:'输出'},
};
const model=(id,input,output,currency)=>({id,displayName:id,maker:'Synthetic',source:'manual',metadataSource:'manual',userEdited:false,picked:true,
  modalities:{input:['text'],output:['text']},capabilities:{},reasoningConfig:{supportedEfforts:[],defaultEffort:''},limit:{},
  pricing:{input,output,currency,source:'manual',overridden:false}});
const provider={id:providerId,name:providerName,enabled:true,primaryProtocol:'chat',endpoints:{chat:endpoint},keys:[],
  keyRoutingStrategy:'priority',authHeader:'auto',customHeaders:{},extraBody:'',proxyMode:'direct',proxyUrl:'',timeoutMs:60000,maxConcurrency:4,
  maxRetries:2,streamEnabled:true,priceRate:1,models:[model(storedCny,2,8,'CNY'),model(storedUsd,3,9,'USD')]};
export async function exerciseModelCurrency(browser,{url}){
  for(const locale of ['en-US','zh-CN']){
    const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:locale==='zh-CN'?392:1280,height:820},
      ...(locale==='zh-CN'?{hasTouch:true,isMobile:true}:{})});
    const actual=await page.request.get(url+'/api/settings'); assert(actual.ok(),await actual.text());
    const {settings:original}=await actual.json();
    const settings={...original,locale,filePickerProvider:'orkeva',appearance:{...original.appearance,reduceMotion:true}};
    const writes=[],denied=[],errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.route(candidate=>new URL(candidate).origin===url&&new URL(candidate).pathname.startsWith('/api/'),async route=>{
      const req=route.request(),pathname=new URL(req.url()).pathname;
      if(req.method()==='GET'){
        if(pathname==='/api/settings')return route.fulfill({json:{settings}});
        if(pathname==='/api/providers')return route.fulfill({json:{providers:[provider]}});
        return route.continue();
      }
      if(req.method()==='POST'&&pathname==='/api/providers/'+providerId+'/fetch-models'){
        writes.push(pathname);
        return route.fulfill({json:{result:{ok:true,protocol:'chat',endpointTested:endpoint,latencyMs:4,message:'synthetic discovery',
          fetchedModels:[model(cnyId,2,8,'CNY'),model(usdId,3,9,'USD')]}}});
      }
      denied.push([req.method(),pathname]);return route.fulfill({status:409,json:{error:'All real operations blocked'}});
    });
    try{
      const a=labels[locale];
      await page.goto(url,{waitUntil:'domcontentloaded'}); await button(page,a.settings).click();
      const settingsDialog=page.getByRole('dialog',{name:a.settings,exact:true});
      await button(settingsDialog,a.pricing).click();
      const storedCnyRow=settingsDialog.getByRole('row').filter({hasText:storedCny});
      const storedUsdRow=settingsDialog.getByRole('row').filter({hasText:storedUsd});
      await storedCnyRow.waitFor();
      assert.equal(await storedCnyRow.getByText('¥2.00',{exact:true}).count(),1);
      assert.equal(await storedCnyRow.getByText('¥8.00',{exact:true}).count(),1);
      assert.equal(await storedUsdRow.getByText('$3.00',{exact:true}).count(),1);
      assert.equal(await storedUsdRow.getByText('$9.00',{exact:true}).count(),1);

      await button(settingsDialog,a.providers).click();
      await settingsDialog.getByRole('button',{name:/^QA Currency Fixtures/}).click();
      await button(settingsDialog,a.fetch).click();
      const catalog=page.getByRole('dialog',{name:a.catalog});
      await catalog.waitFor();
      const row=id=>catalog.getByRole('button',{name:new RegExp('^'+id+'(?:\\s|$)')});
      await row(cnyId).waitFor();
      assert.match(await row(cnyId).innerText(),/¥2\s*\/\s*¥8/);
      assert.match(await row(usdId).innerText(),/\$3\s*\/\s*\$9/);
      assert.equal(await row(cnyId).isVisible(),true);
      assert.equal(await row(usdId).isVisible(),true);
      await row(cnyId).click(); await row(usdId).click();
      await button(catalog,a.close).click();
      for(const [id,input,output] of [[cnyId,'¥2','¥8'],[usdId,'$3','$9']]){
        const group=settingsDialog.getByRole('group',{name:id,exact:true});
        await button(group,a.configure(id)).click();
        const detail=page.getByRole('dialog',{name:a.model,exact:true});
        await detail.waitFor();
        const line=detail.getByText(a.inLabel+' '+input+' · '+a.outLabel+' '+output+' / 1M',{exact:true});
        await line.waitFor();
        await button(detail,a.close).click();
        await detail.waitFor({state:'hidden'});
      }
      assert.deepEqual(writes,['/api/providers/'+providerId+'/fetch-models']);
      assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
      assert.deepEqual((await (await page.request.get(url+'/api/settings')).json()).settings,original);
      console.log(locale,'catalog CNY ¥2 / ¥8 and USD $3 / $9; same raw currency in configured details and priced table, no real external writes');
    }finally{await page.close();}
  }
}
