import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const btn = (scope,name) => scope.getByRole('button',{name,exact:true});
const textFile = i=>({name:'fixture-'+i+'.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic '+i)});
const imageFile = i=>({name:'image-'+i+'.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=','base64')});
export async function exerciseComposerAttachmentCapacity(browser,{url}, {legacy=false}={}) {
  for (const [locale,width] of [['en-US',1280],['zh-CN',392]]) {
    const zh=locale==='zh-CN', page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:830},hasTouch:zh});
    const settings=AppSettingsSchema.parse({locale,filePickerProvider:'system',roleModels:{assistant:'fixture/bravo'},appearance:{startupBehavior:'new_task',reduceMotion:true}});
    const project={id:'capacity-project',name:'Capacity project',repoPath:'/synthetic',pinnedFiles:[],detectedDocs:[],createdAt:1,updatedAt:1,taskCount:1};
    const task={id:'capacity-task',title:'Capacity task',model:'fixture/bravo',projectId:project.id,status:'idle',archived:false,pinned:false,hasGraph:false,nodeCount:0,createdAt:1,updatedAt:1};
    const provider=ProviderConfigSchema.parse({id:'fixture',name:'Synthetic provider',enabled:true,endpoints:{chat:url+'/never'},models:[{id:'bravo',displayName:'Bravo',picked:true,source:'manual',modalities:{input:['text','image']}}]});
    const sends=[],unexpected=[],uploads=[],errors=[],release=Promise.withResolvers(),arrived=Promise.withResolvers();
    page.on('pageerror',err=>errors.push(err.message));await page.routeWebSocket('**/*',()=>{});
    await page.route('**/api/**',async route=>{
      const req=route.request(),path=new URL(req.url()).pathname;
      if(req.method()==='POST'&&path==='/api/assets/'+task.id){
        const data=req.postDataJSON();uploads.push(data.fileName);if(data.fileName==='image-0.png'){arrived.resolve();await release.promise;}
        return route.fulfill({json:{asset:{fileName:data.fileName,mimeType:'image/png',assetUrl:data.dataUrl}}});
      }
      if(req.method()==='POST'&&path==='/api/tasks/'+task.id+'/messages'){sends.push(req.postDataJSON());return route.fulfill({status:503,json:{error:'Synthetic failure, no dispatch'}});}
      if(req.method()==='POST'&&path==='/api/workspace/picker')return route.fulfill({json:{status:'selected',kind:'file',relativePath:'repo-fixture.txt'}});
      if(req.method()!=='GET'){unexpected.push([path,req.method()]);return route.fulfill({status:409,json:{}});}
      const json=path==='/api/settings'?{settings}:path==='/api/projects'?{projects:[project]}:path==='/api/tasks'?{tasks:[task]}
       :path==='/api/providers'?{providers:[provider]}:path==='/api/projects/'+project.id+'/files'?{files:['repo-fixture.txt']}
       :path==='/api/tasks/'+task.id?{task,project,graph:null,runs:{},messages:[],chatRevision:0}
       :path==='/api/tasks/'+task.id+'/messages'?{messages:[],revision:0}:{};
      return route.fulfill({json});
    });
    const chip=name=>btn(page,(zh?'移除附件：':'Remove attachment: ')+name);
    const send=()=>btn(page,zh?'发送':'Send');
    const editor=()=>page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
    const add=async(files,images=false)=>{
      await btn(page,zh?'添加素材或工具':'Add items').click();
      const chooser=page.waitForEvent('filechooser');
      await page.getByText(images?(zh?'添加图片':'Add image'):(zh?'添加文件':'Add file'),{exact:true}).click();
      await (await chooser).setFiles(files);
      await paint(page);
    };
    const limit=()=>page.getByText(zh?/每条消息最多可添加/:/Each message supports up to/).first();
    try {
      await page.goto(url);await btn(page,'Bravo').waitFor();
      const sidebar=page.locator('#workbench-sidebar'),row=btn(sidebar,task.title);
      if(!await row.isVisible())await btn(sidebar,project.name).click();
      await row.click();await editor().waitFor();
      await editor().fill('synthetic attachment send');
      await add(Array.from({length:6},(_,i)=>textFile(i)));
      for(let i=0;i<6;i++)await chip(textFile(i).name).waitFor();
      await add([textFile(6)]);
      if(legacy){await chip(textFile(6).name).waitFor();const redResponse=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');await send().click();await redResponse;assert.equal(sends[0]?.attachments.length,7);console.log('RED',locale,width);continue;}
      await limit().waitFor();assert.equal(await chip(textFile(6).name).count(),0);
      // @ selections consume file slots, and cannot exceed existing local files.
      await editor().fill('synthetic attachment send ');await editor().press('End');await editor().press('@');
      const pickerResponse = page.waitForResponse(r=>r.url().endsWith('/workspace/picker'));
      await page.getByRole('listbox',{name:zh?'项目文件':'Project files',exact:true}).getByRole('option',{name:'repo-fixture.txt',exact:true}).click();
      await pickerResponse; await paint(page);
      assert.equal(await chip('repo-fixture.txt').count(),0);
      await chip('fixture-5.txt').click();
      await add([textFile(7),textFile(8)]);await limit().waitFor();
      assert.equal(await chip('fixture-7.txt').count(),0);assert.equal(await chip('fixture-8.txt').count(),0);
      await add([textFile(7)]);await chip('fixture-7.txt').waitFor();
      // A full image reservation is admitted before reads; a competing paste
      // while one image upload is held must reject without uploading the fifth.
      await add(Array.from({length:4},(_,i)=>imageFile(i)),true);await arrived.promise;
      await page.getByText(zh?'正在准备附件…':'Preparing attachments…',{exact:true}).waitFor();
      assert(await send().isDisabled());
      await editor().evaluate(el=>{
        const data=new DataTransfer();data.items.add(new File(['synthetic'], 'never-upload.png',{type:'image/png'}));
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
      });
      await limit().waitFor();await paint(page);release.resolve();
      for(let i=0;i<4;i++)await chip(imageFile(i).name).waitFor();
      assert.equal(uploads.length,4);assert(!uploads.includes('never-upload.png'));
      let extraChooser = false;
      const sawChooser = () => { extraChooser = true; };
      page.on('filechooser', sawChooser);
      await btn(page,zh?'添加素材或工具':'Add items').click();
      await page.getByText(zh?'添加图片':'Add image',{exact:true}).click();
      await limit().waitFor();
      page.off('filechooser', sawChooser);
      assert(!extraChooser, 'full image capacity should not open a chooser');
      await editor().evaluate(el=>{
        const data=new DataTransfer();data.items.add(new File(['synthetic'], 'never-drop.txt',{type:'text/plain'}));
        el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
      });
      await limit().waitFor();
      assert.equal(await chip('never-drop.txt').count(),0);
      // Explicitly submit the exact accepted boundary, then verify rejected
      // server response preserves all ten chips and the same payload on retry.
      await editor().fill('synthetic attachment send');
      let response=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');
      await send().click();assert.equal((await response).status(),503);
      await send().waitFor();await page.waitForFunction(el=>!el.disabled,await send().elementHandle());
      for(let i=0;i<4;i++)assert(await chip(imageFile(i).name).isVisible());
      response=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');
      await send().click();assert.equal((await response).status(),503);
      for(const body of sends){
        assert.equal(body.attachments.filter(a=>a.kind==='file').length,6);
        assert.equal(body.attachments.filter(a=>a.kind==='image').length,4);
      }
      assert.equal(sends.length,2);assert.deepEqual(sends[0]?.attachments,sends[1]?.attachments);
      assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);console.log('GREEN',locale,width);
    }finally{release.resolve();await page.close();}
  }
}
