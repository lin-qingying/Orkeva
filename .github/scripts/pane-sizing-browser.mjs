import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

export async function exercisePaneSizing(browser, { url, projectRoot }, locale = 'en-US') {
  const zh = locale === 'zh-CN', button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const page = await makeIsolatedPage(browser, url, { locale, viewport: {width:1280, height:820} });
  const writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const initial = await page.request.get(url + '/api/settings');
  const { settings } = await initial.json();
  const now = Date.now();
  const project = { id: 'qa-splitter-project', name: 'Synthetic pane sizing project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 1, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const shared = { userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0, status: 'pending',
    prompt: 'Synthetic names only; never execute', config: { model: '', reasoningEffort: '', inheritGoal: true,
      toolPermissions: 'read-only', budgetTokens: 16000 } };
  const nodes = [{ ...shared, id: 'splitter-node', title: 'Synthetic divider node', type: 'decision', nodeKind: 'decision', position: { x: 32, y: 32 }, decisionState: { question: 'Never answer', options: [{ id: 'later', label: 'Later' }], allowCustom: false } }];
  const task = { id: 'qa-splitter-task', projectId: project.id, title: 'Synthetic pane sizing task',
    status: 'idle', archived: false, pinned: false, model: '', nodeCount: nodes.length, hasGraph: true, createdAt: now, updatedAt: now };
  const graph = { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Never dispatch',
    repoPath: projectRoot, status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes };
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method !== 'GET') {
      writes.push([method, pathname]);
      return route.fulfill({ status: 409, json: { error: 'Synthetic pane sizing forbids all writes' } });
    }
    if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
    if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
    return route.continue();
  });
  await page.addInitScript(() => localStorage.setItem('orkeva.desktop.layout.v3', JSON.stringify({
    sidebarOpen:true, sidebarWidth:252, assistantOpen:true, assistantDocked:true, assistantDockedRatio:0.5
  })));
  try {
    await page.goto(url);
    const sidebar = page.locator('#workbench-sidebar'), projectRow=button(sidebar,project.name);
    await projectRow.waitFor();
    if (await projectRow.getAttribute('aria-expanded') === 'false') await projectRow.click();
    await button(sidebar,task.title).click();
    await page.getByTestId('rf__node-splitter-node').waitFor();
    assert.equal(await page.getByRole('separator', { name: /./ }).count(), 2,
      locale + ' needs named, focusable resizing controls for both visible panes');
    const left = page.getByRole('separator',{name:zh?'侧栏宽度':'Sidebar width',exact:true});
    const right = page.getByRole('separator',{name:zh?'对话宽度':'Chat width',exact:true});
    for (const control of [left,right]) {
      assert.equal(await control.getAttribute('aria-orientation'),'vertical');
      assert.equal(await control.evaluate(n=>n.tabIndex),0);
      assert(await control.evaluate(n=>!!document.getElementById(n.getAttribute('aria-controls'))));
      await control.focus();
      await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await focused(page,control);
    }
    const val=async control=>Number(await control.getAttribute('aria-valuenow'));
    const rendered = control => control.evaluate(n=>document.getElementById(n.getAttribute('aria-controls')).getBoundingClientRect().width);
    // The AX value may commit before Chromium's next painted layout; synchronize on
    // the exact corresponding geometry, not a timeout or a retry of the key press.
    const sized = async (control, value, relative = false) => {
      await page.waitForFunction(({n,value,relative}) => {
        const target=document.getElementById(n.getAttribute('aria-controls'));
        const px=relative ? target.parentElement.clientWidth * value / 100 : value;
        return Number(n.getAttribute('aria-valuenow')) === value &&
          Math.abs(target.getBoundingClientRect().width - px) <= 1;
      }, {n:await control.elementHandle(),value,relative});
    };
    await sized(left,252); await left.press('ArrowRight'); await sized(left,260);
    await left.press('End'); await sized(left,Number(await left.getAttribute('aria-valuemax')));
    await left.press('Home'); await sized(left,Number(await left.getAttribute('aria-valuemin')));
    await right.focus(); await sized(right,50,true);
    await right.press('ArrowLeft'); await sized(right,51,true);
    await right.press('Home'); await sized(right,Number(await right.getAttribute('aria-valuemin')),true);
    await right.press('End'); await sized(right,Number(await right.getAttribute('aria-valuemax')),true);
    await right.press('Enter'); await sized(right,50,true);
    const point=await right.boundingBox(), before=await rendered(right);
    await page.mouse.move(point.x+point.width/2,point.y+point.height/2);
    await page.mouse.down(); await page.mouse.move(point.x-42,point.y+point.height/2,{steps:6}); await page.mouse.up();
    const dragged=await val(right); assert(dragged>50); await sized(right,dragged,true);
    assert(await rendered(right)>before); await right.dblclick(); await sized(right,50,true);
    await page.setViewportSize({width:392,height:700});
    assert.equal(await left.isVisible(),false);
    assert.equal(await right.isVisible(),true); await right.press('ArrowRight'); await sized(right,49,true);
    assert.deepEqual(errors,[]); assert.deepEqual(writes,[]);
    console.log('Pane sizing '+locale+': named focusable sidebar/chat separators, actual geometry with direction and bounds, real keyboard/reset/mouse, narrow hidden-sidebar boundary');
  } finally { await page.close(); }
}
