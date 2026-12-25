import assert from 'node:assert/strict';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const routePath = route => new URL(route.request().url()).pathname;

async function caseFor(page, {url, project, zh, cold, slash}) {
  const action = zh ? 'tap' : 'click';
  const plan = zh ? '先审图再执行' : 'Plan first';
  const auto = zh ? '自动执行' : 'Autopilot';
  const modeName = zh ? '执行模式' : 'Execution mode';
  const retry = zh ? '重试执行模式' : 'Retry execution mode';
  const send = button(page, zh ? '发送' : 'Send');
  const taskResponse = await page.request.post(url + '/api/tasks', { data: {
    projectId: project.id, title: 'Synthetic execution mode fixture ' + (zh?'ZH':'EN') + (cold?' read':slash?' slash':' menu'), model: 'local-ui-model-fixture/bravo',
  }});
  assert(taskResponse.ok(), await taskResponse.text());
  const task = await taskResponse.json();
  const selected = await page.request.patch(url + '/api/settings', { data: {
    locale: zh ? 'zh-CN' : 'en-US', appearance: { startupBehavior: 'new_task' },
    canvas: { executionMode: cold ? 'plan_first' : 'autopilot' },
    roleModels: { defaultModel: 'local-ui-model-fixture/bravo' },
  } });
  assert(selected.ok(), await selected.text());
  const tasks = [], sends = [], modeWrites = [];
  const received = deferred(), released = deferred(), sent = deferred();
  let reads = 0;
  await page.route('**/api/settings', async route => {
    if (new URL(route.request().url()).origin !== url) return route.abort('blockedbyclient');
    if (route.request().method() === 'GET') {
      reads += 1;
      if (cold && reads === 1) return route.fulfill({ status: 503, json: { error: 'Synthetic settings read failure' } });
      return route.continue();
    }
    const body = route.request().postDataJSON();
    if (route.request().method() === 'PATCH' && body?.canvas?.executionMode) {
      modeWrites.push(body.canvas.executionMode);
      if (!cold && modeWrites.length === 1) {
        received.resolve();
        await released.promise;
        return route.fulfill({ status: 503, json: { error: 'Synthetic execution mode save failure' } });
      }
    }
    return route.continue();
  });
  await page.route('**/api/tasks', route => {
    if (route.request().method() !== 'POST') return route.continue();
    tasks.push(route.request().postDataJSON());
    return route.fulfill({ json: task });
  });
  await page.route(/\/api\/tasks\/[^/?]+\/messages$/, route => {
    if (route.request().method() !== 'POST') return route.continue();
    sends.push(route.request().postDataJSON());
    sent.resolve();
    return route.fulfill({status: 409, json: {error: 'Synthetic send intercepted before dispatch'}});
  });
  try {
    await page.goto(url, {waitUntil: 'domcontentloaded'});
    const draft = page.getByPlaceholder(zh ? /描述目标/ : /Describe your goal/);
    await draft.waitFor();
    const projectName = zh ? '选择项目' : 'Select project';
    await button(page, projectName)[action]();
    const picker = page.getByRole('dialog', {name: projectName, exact: true});
    await picker.getByRole('option').filter({has: page.getByText(project.name, {exact:true})})[action]();
    await picker.waitFor({state:'hidden'});
    if (cold) {
      await button(page, zh ? '请选择模型' : 'Select model')[action]();
      const modelDialog = page.getByRole('dialog', {name:zh?'选择模型':'Select model',exact:true});
      await modelDialog.getByRole('option', {name:'Bravo',exact:true})[action]();
      await modelDialog.waitFor({state:'hidden'});
    }
    await button(page, 'Bravo').waitFor();
    const prompt = zh ? '草稿只在收到确认后发送' : 'Send this draft only after mode receipt';
    await draft.fill(prompt);
    const noSend = async () => {
      assert(await send.isDisabled(), 'unknown or rejected mode enabled Send');
      await draft.focus();
      await page.keyboard.press('Enter');
      await paint(page);
      assert.deepEqual(tasks, []);
      assert.deepEqual(sends, []);
      assert.equal(await draft.inputValue(), prompt);
    };
    if (cold) {
      await page.getByRole('alert').filter({hasText: zh ? '无法确认执行模式' : 'Unable to confirm execution mode'}).waitFor();
      assert.equal(await button(page, auto).count(), 0, 'cold GET failure fabricated Autopilot');
      await noSend();
      await button(page, retry)[action]();
      await button(page, plan).waitFor();
      assert.equal(reads, 2, 'explicit retry did not perform exactly one new GET');
    } else {
      if (slash) {
        await draft.fill('/plan');
        await draft.focus();
        await page.keyboard.press('Enter');
      } else {
        await button(page, auto)[action]();
        await page.getByRole('menu', {name: modeName, exact:true}).getByRole('menuitemradio', {name: plan, exact:true})[action]();
      }
      await received.promise;
      await button(page, plan).waitFor();
      if (slash) await draft.fill(prompt);
      await noSend();
      released.resolve();
      await page.getByRole('alert').filter({hasText: zh ? '执行模式未保存' : 'Execution mode was not saved'}).waitFor();
      assert.equal(await button(page, auto).count(), 0, 'failed plan first silently reverted to autopilot');
      await noSend();
      await button(page, retry)[action]();
      await page.waitForFunction(label => !document.querySelector('button[aria-label="' + label + '"]')?.disabled &&
        !!document.querySelector('button[aria-label="' + label + '"]'), zh ? '发送' : 'Send');
      assert.deepEqual(modeWrites, ['plan_first', 'plan_first']);
    }
    await button(page, plan).waitFor();
    await page.waitForFunction(label => [...document.querySelectorAll('button')].some(el => el.getAttribute('aria-label') === label && !el.disabled), zh ? '发送' : 'Send');
    assert.equal(await draft.inputValue(), prompt);
    assert.deepEqual(tasks, []);
    assert.deepEqual(sends, []);
    await send[action]();
    await sent.promise;
    assert.equal(tasks.length, 1);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].executionMode, 'plan_first', 'confirmed plan-first intent not used');
    assert.equal(sends[0].content, prompt);
    if (cold) assert.deepEqual(modeWrites, []);
    console.log('Execution mode receipt:', zh ? 'ZH 392 touch' : 'EN 1280 keyboard', cold ? 'cold GET' : slash ? 'slash held PATCH503' : 'menu held PATCH503', 'verified no premature dispatch and exact plan-first on retry');
  } finally { released.resolve(); }
}

export async function exerciseComposerModeReceipt(browser, {url, project, usePage}) {
  // The synthetic local fixture provider is installed by transactional-controls.
  let original;
  await usePage(browser,url,{viewport:{width:1280,height:820}}, async page => {
    const result = await page.request.get(url+'/api/settings');
    assert(result.ok());
    ({settings:original} = await result.json());
  });
  try {
    for (const zh of [false,true]) for (const kind of ['menu','slash','cold']) {
      await usePage(browser,url,{locale:zh?'zh-CN':'en-US',viewport:zh?{width:392,height:760}:{width:1280,height:820},
        ...(zh?{isMobile:true,hasTouch:true}:{})}, page=>caseFor(page,{url,project,zh,cold:kind==='cold',slash:kind==='slash'}));
    }
  } finally {
    await usePage(browser,url,{viewport:{width:1280,height:820}}, async page => {
      const result = await page.request.patch(url+'/api/settings',{data:{
        locale:original.locale, canvas:{executionMode:original.canvas.executionMode},
        appearance:{startupBehavior:original.appearance.startupBehavior}, roleModels:original.roleModels,
      }});
      assert(result.ok(), await result.text());
    });
  }
}
