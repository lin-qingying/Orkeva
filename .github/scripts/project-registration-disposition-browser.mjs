import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const paint=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const labels={
  'en-US':{add:'Add local project',name:'Display name',desc:'Description',path:'Directory path',choose:'Choose folder…',create:'Create',cancel:'Cancel',existing:'This folder is already registered.',use:'Use existing project',unconfirmed:'Project registration could not be confirmed. Your draft is still here.'},
  'zh-CN':{add:'添加本地项目',name:'项目名称',desc:'备注',path:'仓库目录路径',choose:'选择文件夹…',create:'创建',cancel:'取消',existing:'此文件夹已添加为项目。',use:'使用已有项目',unconfirmed:'无法确认项目添加结果，已保留你的草稿。'},
};
const existingAlias='C:\\Synthetic\\EXISTING';
const existingCanonical='C:\\Synthetic\\Existing';
const racedAlias='C:\\Synthetic\\Race alias';
const racedCanonical='C:\\Synthetic\\Race actual';
const freshAlias='C:\\Synthetic\\Fresh alias';
const freshCanonical='C:\\Synthetic\\Fresh actual';
const makeProject=(id,name,repoPath,description='')=>({id,name,repoPath,description,instructions:'',defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:0,createdAt:1,updatedAt:1});
const existing=makeProject('qa-reg-existing','Original registered project',existingCanonical,'Original description');
const raced=makeProject('qa-reg-race','Concurrent registered project',racedCanonical,'Concurrent description');

export async function exerciseProjectRegistrationDisposition(browser,{url},locale='en-US',{diagnose=false}={}){
  const zh=locale==='zh-CN',l=labels[locale];
  const page=await makeIsolatedPage(browser,url,{locale,viewport:{width:zh?392:1280,height:820},hasTouch:zh,isMobile:zh});
  const raw=(await (await page.request.get(url+'/api/settings')).json()).settings;
  const settings={...raw,locale,filePickerProvider:'system',appearance:{...raw.appearance,startupBehavior:'new_task',reduceMotion:true}};
  const projects=[existing],pickQueue=[],postQueue=[],reads=[],posts=[],unexpected=[],errors=[];
  const raceRelease=Promise.withResolvers();
  let existingReads=0;
  const revised={...existing,name:'Updated registered project',description:'Updated description',updatedAt:2};
  page.on('pageerror',error=>errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/,'ws:')+'/ws',socket=>socket.onMessage(()=>{}));
  await page.route(u=>u.origin===url&&u.pathname.startsWith('/api/'),async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname,m=req.method();
    if(m==='GET'){
      if(p==='/api/settings')return route.fulfill({json:{settings}});
      if(p==='/api/projects')return route.fulfill({json:{projects}});
      if(p.startsWith('/api/projects/')){
        const id=p.slice('/api/projects/'.length);
        const project=projects.find(item=>item.id===id);
        if(project){
          reads.push(id);
          if(id===existing.id){
            existingReads++;
            if(existingReads===1)return route.fulfill({status:503,json:{error:'Synthetic recheck unavailable'}});
            if(existingReads===2){projects[0]=revised;return route.fulfill({json:{project:revised}});}
          }
          return route.fulfill({json:{project}});
        }
      }
      if(p==='/api/tasks')return route.fulfill({json:{tasks:[]}});
      return route.continue();
    }
    if(m==='POST'&&p==='/api/workspace/native-picker'){
      const body=req.postDataJSON();
      if(body.action==='capability')return route.fulfill({json:{status:'capability',available:true}});
      if(body.action==='pick'&&pickQueue.length){
        const result=pickQueue.shift();
        return route.fulfill({json:result?{status:'selected',kind:'directory',path:result}:{status:'cancelled'}});
      }
    }
    if(m==='POST'&&p==='/api/projects'){
      const body=req.postDataJSON();posts.push(body);
      if(diagnose)return route.fulfill({status:201,json:{project:existing}});
      const mode=postQueue.shift();
      if(mode==='existing'||mode==='existing-race'){
        const record=mode==='existing'?existing:raced;
        return route.fulfill({status:200,json:{disposition:'existing',requestedPath:body.repoPath,resolvedPath:body.repoPath,project:record}});
      }
      if(mode==='race'){
        await raceRelease.promise;projects.push(raced);
        return route.fulfill({status:200,json:{disposition:'existing',requestedPath:body.repoPath,resolvedPath:body.repoPath,project:raced}});
      }
      if(mode==='weak')return route.fulfill({status:201,json:{ok:true}});
      const created=makeProject('qa-reg-created',body.name,body.repoPath,body.description);
      if(mode==='wrong-name')return route.fulfill({status:201,json:{disposition:'created',requestedPath:body.repoPath,resolvedPath:body.repoPath,project:{...created,name:'Wrong name'}}});
      if(mode==='wrong-path')return route.fulfill({status:201,json:{disposition:'created',requestedPath:body.repoPath,resolvedPath:body.repoPath,project:{...created,repoPath:existingCanonical}}});
      if(mode==='wrong-request')return route.fulfill({status:201,json:{disposition:'created',requestedPath:existingAlias,resolvedPath:body.repoPath,project:created}});
      if(mode==='created'){
        projects.push(created);return route.fulfill({status:201,json:{disposition:'created',requestedPath:body.repoPath,resolvedPath:body.repoPath,project:created}});
      }
    }
    unexpected.push([m,p,req.postDataJSON()]);return route.fulfill({status:409,json:{error:'Synthetic project registration blocks unrelated writes'}});
  });
  const form=page.getByRole('dialog',{name:l.add,exact:true});
  const name=form.getByRole('textbox',{name:l.name,exact:true});
  const desc=form.getByRole('textbox',{name:l.desc,exact:true});
  const field=form.getByRole('textbox',{name:l.path,exact:true});
  const choose=btn(form,l.choose),create=btn(form,l.create),use=btn(form,l.use);
  const add=btn(page.locator('#workbench-sidebar'),l.add);
  const gesture=control=>control[zh?'tap':'click']();
  const open=async selected=>{pickQueue.push(selected);await gesture(add);};
  const waitPath=async value=>{await field.waitFor();await page.waitForFunction(({el,value})=>el.value===value,{el:await field.elementHandle(),value});};
  const reselect=async selected=>{pickQueue.push(selected);await gesture(choose);if(selected)await waitPath(selected);else await focused(page,choose);};
  const request=async(mode,action=()=>name.press('Enter'))=>{
    postQueue.push(mode);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects'&&r.request().method()==='POST');
    void response.catch(()=>{});await action();const result=await response;await paint(page);return result;
  };
  const existingNotice=async record=>{
    await form.getByText(l.existing,{exact:true}).waitFor();
    await form.getByText(record.name,{exact:true}).waitFor();
    assert(await use.isEnabled());assert.equal(await create.count(),0);
    assert(await name.evaluate(el=>el.readOnly));assert(await desc.evaluate(el=>el.readOnly));
  };
  const draft=async(n,d)=>{assert.equal(await name.inputValue(),n);assert.equal(await desc.inputValue(),d);};
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});await add.waitFor();
    await open(existingAlias);await waitPath(existingAlias);
    if(diagnose){
      await name.fill('Requested replacement name');await desc.fill('Requested replacement description');
      const result=await request('old');assert.equal(result.status(),201);
      await form.waitFor({state:'hidden'});
      console.log('BASELINE',locale,JSON.stringify({posted:posts,actual:existing,closed:true,lookupCount:reads.length}));return;
    }
    await name.fill('Requested replacement name');await desc.fill('Requested replacement description');
    const duplicate=await request('existing');assert.equal(duplicate.status(),200);
    await existingNotice(existing);await draft('Requested replacement name','Requested replacement description');
    assert.equal(posts.length,1);
    // Native Enter in a read-only draft input is not an explicit choice to discard it.
    await name.press('Enter');await paint(page);assert(await form.isVisible());assert.equal(posts.length,1);
    // Reusing an existing identity is explicit and read-only; a failed or
    // changed GET must not close, discard the draft, or update the project.
    await gesture(use);await form.getByRole('alert').filter({hasText:l.unconfirmed}).waitFor();
    await draft('Requested replacement name','Requested replacement description');
    await gesture(use);await existingNotice(revised);await form.getByRole('alert').waitFor();
    await draft('Requested replacement name','Requested replacement description');
    await gesture(use);await form.waitFor({state:'hidden'});assert.equal(posts.length,1);
    const toasts=page.locator('div.pointer-events-none.fixed.top-14.right-4');
    assert.equal(await toasts.getByText(revised.name,{exact:true}).count(),0,'existing selection fabricated create success');

    await open(racedAlias);await waitPath(racedAlias);await create.waitFor();
    await name.fill('Synthetic requested title');await desc.fill('Synthetic requested memo');
    postQueue.push('race');
    const arrival=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/projects'&&r.method()==='POST');
    const raceResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects'&&r.request().method()==='POST');
    void raceResponse.catch(()=>{});
    await name.press('Enter');await arrival;
    assert(await name.evaluate(el=>el.readOnly));assert(await create.isDisabled());
    raceRelease.resolve();let response=await raceResponse;assert.equal(response.status(),200);await existingNotice(raced);
    await draft('Synthetic requested title','Synthetic requested memo');
    assert.deepEqual(posts.at(-1),{repoPath:racedAlias,name:'Synthetic requested title',description:'Synthetic requested memo'});
    // Cancel reselect leaves both existing discovery and unused draft intact.
    await reselect(null);await existingNotice(raced);await draft('Synthetic requested title','Synthetic requested memo');
    await reselect(freshAlias);await create.waitFor();await draft('Synthetic requested title','Synthetic requested memo');
    assert.equal(await name.evaluate(el=>el.readOnly),false);
    for(const failure of ['weak','wrong-name','wrong-path','wrong-request']){
      await request(failure);await form.getByRole('alert').filter({hasText:l.unconfirmed}).waitFor();
      await draft('Synthetic requested title','Synthetic requested memo');assert(await create.isEnabled());await focused(page,name);
    }
    response=await request('created',()=>gesture(create));assert.equal(response.status(),201);
    await form.waitFor({state:'hidden'});await btn(page.locator('#workbench-sidebar'),'Synthetic requested title').waitFor();
    await toasts.getByText('Synthetic requested title',{exact:true}).waitFor();
    assert.equal(posts.length,7);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    // A duplicate with identical metadata is still explicit reuse, never a new success.
    await open(racedAlias);await waitPath(racedAlias);
    await name.fill(raced.name);await desc.fill(raced.description);
    assert.equal((await request('existing-race')).status(),200);
    await existingNotice(raced);await draft(raced.name,raced.description);
    await gesture(use);await form.waitFor({state:'hidden'});assert.equal(posts.length,8);
    const cancelled=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/workspace/native-picker'&&r.request().postDataJSON()?.action==='pick');
    void cancelled.catch(()=>{});await open(null);await cancelled;await focused(page,add);assert.equal(await form.count(),0);
    assert.deepEqual(reads,[existing.id,existing.id,existing.id,raced.id]);assert.equal(posts.length,8);
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log('Registration disposition:',locale,JSON.stringify({reads,posts:posts.map(p=>p.repoPath),explicitExistingChoices:2,confirmedNew:1,unexpected:unexpected.length}));
  }finally{raceRelease.resolve();await page.close();}
}
