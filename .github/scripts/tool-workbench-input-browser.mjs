import assert from 'node:assert/strict';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const requestPath = request => new URL(request.url()).pathname;
const frames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const isolatedUrl = 'http://127.0.0.1:1/orkeva-workbench-fixture';
const harmlessCommand = 'never-execute-local-browser-fixture';

export async function exerciseToolWorkbenchInputs(page, { url, project }) {
  const post = async (route, data) => {
    const result = await page.request.post(url + route, { data });
    assert(result.ok(), await result.text());
    return result.json();
  };
  const taskTitle = 'Workbench input QA task';
  const { task } = await post('/api/tasks', { projectId: project.id, title: taskTitle });
  const nodesPath = '/api/tasks/' + task.id + '/nodes';
  const fixtures = [
    { title: 'Terminal composition QA', config: { toolKind: 'terminal', command: harmlessCommand } },
    { title: 'Browser composition QA', config: { toolKind: 'browser', url: 'about:blank' } },
    { title: 'HTTP accessible controls QA', config: { toolKind: 'http_client', url: isolatedUrl, method: 'POST' } },
  ];
  const byTitle = new Map();
  const runPaths = new Map();
  for (let i = 0; i < fixtures.length; i++) {
    const { title, config } = fixtures[i];
    const { node } = await post(nodesPath, {
      title, type: 'tool', nodeKind: 'tool', autoRun: false,
      position: { x: 100 + i * 350, y: 100 }, toolConfig: config,
    });
    byTitle.set(title, node.id);
    runPaths.set(nodesPath + '/' + node.id + '/tool/run', []);
  }
  // Intercept each exact tool invocation before the server can start a
  // terminal or probe. The iframe URL is also blocked at the renderer.
  for (const [routePath, calls] of runPaths) {
    await page.route(url + routePath, route => {
      assert.equal(new URL(route.request().url()).origin, url);
      assert.equal(route.request().method(), 'POST');
      calls.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, json: { snapshot: { status: 'idle', updatedAt: 1 } } });
    });
  }
  await page.route('http://127.0.0.1:1/**', route => route.abort('blockedbyclient'));
  const writes = [];
  const onRequest = request => {
    if (request.method() === 'PATCH' && requestPath(request).startsWith(nodesPath + '/')) {
      writes.push({ path: requestPath(request), data: request.postDataJSON() });
    }
  };
  page.on('request', onRequest);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const taskRow = button(page, taskTitle);
    if (!(await taskRow.isVisible())) await button(page, project.name).click();
    await taskRow.click();
    await button(page, 'Fit view').click();
    const open = async title => {
      const node = page.locator('.react-flow__node[data-id="' + byTitle.get(title) + '"]');
      const launch = button(node, 'Open workbench: ' + title).filter({ hasText: /^Open workbench$/ });
      await launch.click();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await dialog.waitFor();
      return { dialog, launch };
    };
    const close = async (dialog, launch) => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(el => el === document.activeElement, await launch.elementHandle());
    };
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const { title, config } of fixtures.slice(0, 2)) {
        const { dialog, launch } = await open(title);
        const terminal = config.toolKind === 'terminal';
        const label = terminal ? 'Terminal command' : 'Browser address';
        const input = dialog.getByRole('textbox', { name: label, exact: true });
        const buttonName = terminal ? 'Run' : 'Reload';
        if (terminal) {
          const stdin = dialog.getByRole('textbox', { name: 'Terminal input', exact: true });
          await stdin.waitFor();
          assert(await stdin.isDisabled(), 'dormant fixture unexpectedly enabled terminal input');
        }
        const path = nodesPath + '/' + byTitle.get(title);
        const runPath = path + '/tool/run';
        const calls = runPaths.get(runPath);
        const seed = terminal ? harmlessCommand : isolatedUrl;
        const initialSrc = terminal ? '' : await dialog.locator('iframe').getAttribute('src');
        for (const composingKey of ['Enter', 'Escape']) {
          await input.fill(seed);
          await input.press('End');
          await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
          assert.equal(await input.inputValue(), seed + '中', label + ' lacks genuine Chromium composition text');
          await page.keyboard.press(composingKey);
          await frames(page);
          assert(await dialog.isVisible(), label + ' composition ' + composingKey + ' dismissed its workbench');
          assert.equal(writes.filter(write => write.path === path).length, 0, label + ' composed candidate wrote its tool node');
          assert.deepEqual(calls, [], label + ' composed candidate dispatched the tool');
          if (!terminal) assert.equal(await dialog.locator('iframe').getAttribute('src'), initialSrc);
          await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
        }

        await input.fill(seed);
        const expectedBody = terminal ? { command: seed } : { url: seed, viewport: 'desktop' };
        // Deliberate native Enter and deliberate pointer activation each
        // traverse the real update + intercepted run once.
        const activation = [() => input.press('Enter'), () => button(dialog, buttonName).click()];
        for (const act of activation) {
          const [response] = await Promise.all([
            page.waitForResponse(res => requestPath(res) === runPath && res.request().method() === 'POST'),
            act(),
          ]);
          assert(response.ok(), await response.text());
        }
        assert.deepEqual(calls, [expectedBody, expectedBody]);
        assert.equal(writes.filter(write => write.path === path).length, 2);
        await close(dialog, launch);
      }

      const { dialog, launch } = await open(fixtures[2].title);
      const method = dialog.getByRole('combobox', { name: 'HTTP method', exact: true });
      const address = dialog.getByRole('textbox', { name: 'Request URL', exact: true });
      const headers = dialog.getByRole('textbox', { name: 'Headers (JSON)', exact: true });
      const body = dialog.getByRole('textbox', { name: 'Request body', exact: true });
      for (const control of [method, address, headers, body, button(dialog, 'Send')]) await control.waitFor();
      assert.match(await method.innerText(), /POST/);
      assert.equal(await address.inputValue(), isolatedUrl);
      assert.deepEqual(runPaths.get(nodesPath + '/' + byTitle.get(fixtures[2].title) + '/tool/run'), []);
      await close(dialog, launch);
    } finally { await cdp.detach(); }
  } finally {
    page.off('request', onRequest);
    for (const [routePath] of runPaths) await page.unroute(url + routePath);
    await page.unroute('http://127.0.0.1:1/**');
  }
  console.log('Workbench: actual Terminal/Browser IME candidates and Escape without PATCH/dispatch, deliberate Enter and pointer once each intercepted before any execution, named HTTP fields');
}
