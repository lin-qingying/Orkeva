import assert from 'node:assert/strict';
import { focused, makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const join=(...lines)=>lines.join('\n');
const before='Before the example',after='After the example';
const readme=join('a real readme','```ts','const answer = 42;','```','closing text');
const first=join(before,'','````markdown',readme,'````','',after);
const five=join('A second literal example','','````ts','  const text = "<example>";  ','````',
  '~~~~~~~','````` not a closer','    `````','### literal heading','[literal link](https://fixture.invalid)','');
const tilt=join('  relative indent  ','~~~','```ts','```','~~~~ text','');
const multiple=join('Multiple examples','`````markdown title="README.md"',five,'``````\t','Paragraph between',
  '  ~~~~text title="sample"',...tilt.split('\n').map(line=>'  '+line),'  ~~~~','Short example','```txt','another body','```');
const unclosed=join('Streaming-style example','','~~~js','const pending = 1;  ','~~~ still literal','');
const expectations=[readme,five,tilt,'another body',join('const pending = 1;  ','~~~ still literal','')];

export async function exerciseMarkdownFences(browser,{url,projectRoot},{legacy=false,output}={}){
  for(const [locale,width] of [['en-US',1280],['zh-CN',392]]){
    const zh=locale==='zh-CN',page=await makeIsolatedPage(browser,url,{locale,viewport:{width,height:850},deviceScaleFactor:1});
    const now=Date.now(),project={id:'qa-fence-project',name:'Synthetic fence project',repoPath:projectRoot,description:'',instructions:'',
      defaultModel:'',pinnedFiles:[],detectedDocs:[],taskCount:1,createdAt:now,updatedAt:now};
    const task={id:'qa-fence-task',title:'Synthetic Markdown fence chat',projectId:project.id,status:'idle',archived:false,pinned:false,
      model:'',nodeCount:0,hasGraph:false,createdAt:now,updatedAt:now};
    const messages=(legacy?[first]:[first,multiple,unclosed]).map((content,i)=>({id:'qa-fence-message-'+i,taskId:task.id,role:'assistant',content,
      eventKind:'message',toolSteps:[],attachments:[],actionCards:[],createdAt:now+i}));
    const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
    try{
      const {settings}=await(await page.request.get(url+'/api/settings')).json();
      await page.addInitScript(()=>{
        window.qaFenceClipboard=[];
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(text){window.qaFenceClipboard.push(text);}}});
      });
      await page.routeWebSocket('**/ws',socket=>socket.onMessage(()=>{}));
      await page.route('**/api/**',route=>{
        const req=route.request(),p=new URL(req.url()).pathname;
        if(req.method()!=='GET'){writes.push([req.method(),p]);return route.fulfill({status:409,json:{error:'Synthetic fixture prohibits mutations'}});}
        const json=p==='/api/settings'?{settings:{...settings,locale,appearance:{...settings.appearance,reduceMotion:true,startupBehavior:'new_task'}}}
          :p==='/api/projects'?{projects:[project]}:p==='/api/projects/'+project.id?{project}
          :p==='/api/tasks'?{tasks:[task]}:p==='/api/tasks/'+task.id?{task,project,graph:null,messages,runs:{},chatRevision:messages.length}
          :p==='/api/tasks/'+task.id+'/messages'?{messages,revision:messages.length}
          :p==='/api/providers'?{providers:[]}:p==='/api/providers/presets'?{presets:[]}:p==='/api/models'?{models:[]}:{};
        return route.fulfill({json});
      });
      await page.goto(url,{waitUntil:'domcontentloaded'});
      const sidebar=page.locator('#workbench-sidebar'),row=button(sidebar,task.title),expand=button(page,zh?'展开侧边栏':'Expand sidebar');
      if(await expand.isVisible())await expand.click();
      if(!await row.isVisible())await button(sidebar,project.name).click();
      await row.click();
      const owner=page.getByText(before,{exact:true}).locator('xpath=ancestor::*[@data-context-actions][1]');await owner.waitFor();
      const copyLabel=(reply,n,copied=false)=>zh?(copied?'已复制':'复制')+`第 ${reply} 条回复中的第 ${n} 个代码块`
        :(copied?'Copied':'Copy')+` code block ${n} in reply ${reply}`;
      const readLabel=(reply,n)=>zh?`阅读第 ${reply} 条回复中的第 ${n} 个代码块`:`Read code block ${n} in reply ${reply}`;
      const capture=async(label)=>{if(output)await page.screenshot({path:output+'/'+locale+'-'+width+'-'+label+'.png'});};
      // Use actual wheel input in the history's own scrollport. A target
      // inside the viewport can nevertheless lie under the floating composer.
      const history=owner.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
      const scrollState=()=>history.evaluate(el=>{
        const r=el.getBoundingClientRect();
        const points=[.035,.065,.15,.5].flatMap(x=>[.22,.38,.5,.65].map(y=>{
          const px=r.left+x*r.width,py=r.top+y*r.height,hit=document.elementFromPoint(px,py);
          return {x:px,y:py,hit:el.contains(hit)&&!hit?.closest('[data-reading-scroll-region]')};
        }));
        return{top:el.scrollTop,max:el.scrollHeight-el.clientHeight,rect:r.toJSON(),point:points.find(p=>p.hit)};
      });
      const wheel=async(delta)=>{
        const before=await scrollState();
        assert(before.point,'no exposed history scroll surface');
        await page.mouse.move(before.point.x,before.point.y);
        await page.mouse.wheel(0,delta);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await page.waitForTimeout(80);
        return scrollState();
      };
      const revealByWheel=async(trigger)=>{
        let hit=await hitSamples(trigger);
        for(let attempt=0;!hit.center&&attempt<12;attempt++){
          const state=await scrollState(),desired=state.rect.top+state.rect.height*.40;
          const delta=(hit.rect.top+hit.rect.bottom)/2-desired;
          if(Math.abs(delta)<1)break;
          const next=await wheel(delta);
          hit=await hitSamples(trigger);
          if(Math.abs(next.top-state.top)<.5)break;
        }
        return hit;
      };
      const actualCopy=async(scope,reply,n,expected)=>{
        const trigger=button(scope,copyLabel(reply,n)),handle=await trigger.elementHandle();
        const hit=await revealByWheel(trigger);assert(hit.center,'actual code copy control obscured after real wheel: '+JSON.stringify({reply,n,hit,history:await scrollState()}));
        const count=await page.evaluate(()=>window.qaFenceClipboard.length);
        await page.mouse.click((hit.rect.left+hit.rect.right)/2,(hit.rect.top+hit.rect.bottom)/2);
        await page.waitForFunction(n=>window.qaFenceClipboard.length===n+1,count);
        assert.equal(await page.evaluate(()=>window.qaFenceClipboard.at(-1)),expected);
        const copied=button(scope,copyLabel(reply,n,true));await focused(page,copied);
        assert(await page.evaluate(node=>node.isConnected&&node===document.activeElement,handle),'copy feedback replaced the trigger/focus');
      };
      const actual=await owner.locator('pre > code').allTextContents(),ax=await owner.ariaSnapshot();
      if(legacy){
        assert.equal(actual.length,2,'baseline must exhibit the exact accidental split');
        assert.equal(actual[0],'a real readme');
        await actualCopy(owner,1,1,'a real readme');
        await capture('red-split');
        assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
        console.log('RED',locale,width,JSON.stringify({actual,ax,clipboard:await page.evaluate(()=>window.qaFenceClipboard)}));
        continue;
      }
      assert.deepEqual(actual,[readme],'nested Markdown example must remain one complete literal code block');
      assert.equal(await owner.getByText(after,{exact:true}).count(),1);
      assert.equal(await owner.getByRole('button',{name:copyLabel(1,2),exact:true}).count(),0);
      assert(ax.includes(readLabel(1,1))&&ax.includes(copyLabel(1,1))&&ax.includes('const answer = 42;')&&ax.includes('closing text')&&ax.includes('```ts'),ax);
      const only=owner.getByRole('region',{name:readLabel(1,1),exact:true});
      assert.equal(await only.locator('pre > code').textContent(),readme);
      assert.equal(await owner.getByText('markdown',{exact:true}).count(),1);
      await revealByWheel(button(owner,copyLabel(1,1)));await capture('green-single-readme');
      await actualCopy(owner,1,1,readme);

      const second=page.getByText('Multiple examples',{exact:true}).locator('xpath=ancestor::*[@data-context-actions][1]');
      const third=page.getByText('Streaming-style example',{exact:true}).locator('xpath=ancestor::*[@data-context-actions][1]');
      assert.deepEqual(await second.locator('pre > code').allTextContents(),[five,tilt,'another body']);
      assert.deepEqual(await third.locator('pre > code').allTextContents(),[expectations[4]]);
      assert.equal(await second.getByRole('heading',{name:'literal heading'}).count(),0);
      assert.equal(await second.getByRole('link',{name:'literal link'}).count(),0);
      assert.equal(await second.getByText('Paragraph between',{exact:true}).count(),1);
      assert.equal(await second.getByText('Short example',{exact:true}).count(),1);
      for(const [index,body] of expectations.slice(1,4).entries()){
        const region=second.getByRole('region',{name:readLabel(2,index+1),exact:true});
        assert.equal(await region.locator('pre > code').textContent(),body);
        await actualCopy(second,2,index+1,body);
      }
      // Independently verify the final reply at the natural scroll end, not
      // with a locator auto-scroll that can hide an unreachable last target.
      let bottom=await scrollState();
      for(let n=0;bottom.top<bottom.max-2&&n<8;n++) bottom=await wheel(Math.max(400,bottom.max-bottom.top));
      assert(bottom.top>=bottom.max-2,'real wheel could not reach history bottom');
      const finalCopy=button(third,copyLabel(3,1)),finalParagraph=third.getByText('Streaming-style example',{exact:true});
      const finalCode=third.getByRole('region',{name:readLabel(3,1),exact:true});
      const bottomHits={copy:await hitSamples(finalCopy),paragraph:await hitSamples(finalParagraph),code:await hitSamples(finalCode)};
      console.log('BOTTOM',locale,width,JSON.stringify({bottom,bottomHits}));
      assert(bottomHits.copy.center&&bottomHits.paragraph.center,'final reply at scroll end is occluded');
      await actualCopy(third,3,1,expectations[4]);
      await capture('green-unclosed-tail');
      assert.deepEqual(await page.evaluate(()=>window.qaFenceClipboard),expectations);
      assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
      console.log('GREEN',locale,width,JSON.stringify({actual,second:await second.locator('pre > code').allTextContents(),clipboard:await page.evaluate(()=>window.qaFenceClipboard),ax}));
    }finally{await page.close();}
  }
}
