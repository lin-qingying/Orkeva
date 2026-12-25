import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const nodeId = kind => 'qa-control-node-' + kind;
const positionOf = target => target.evaluate(node => {
  const transform = new DOMMatrixReadOnly(getComputedStyle(node).transform);
  return { x: transform.m41, y: transform.m42 };
});
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function useSyntheticCanvas(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1480, height: 940 } });
  const now = Date.now();
  const task = { id: 'qa-canvas-control-task', projectId: 'qa-canvas-control-project', title: 'Synthetic canvas controls',
    status: 'idle', archived: false, pinned: false, model: '', nodeCount: 3, hasGraph: true, createdAt: now, updatedAt: now };
  const project = { id: task.projectId, name: 'Canvas controls fixture', repoPath: projectRoot, description: '',
    instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 1, createdAt: now, updatedAt: now };
  const shared = { userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0, status: 'pending',
    prompt: 'Synthetic controls only', config: { model: '', reasoningEffort: '', inheritGoal: true,
      toolPermissions: 'read-only', budgetTokens: 16000 } };
  const docRevisions = [1, 2].map(version => ({ id: 'qa-control-revision-' + version, version, createdAt: now + version,
    content: 'Synthetic document contents ' + version, editedBy: 'ai' }));
  const graph = { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Never run local tools',
    repoPath: projectRoot, status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes: [
      { ...shared, id: nodeId('decision'), title: 'Decision fixture', type: 'decision', nodeKind: 'decision',
        position: { x: 60, y: 90 }, decisionState: { question: 'Synthetic prompt', allowCustom: true,
          options: [{ id: 'synthetic-option', label: 'Inspect later' }] } },
      { ...shared, id: nodeId('artifact'), title: 'Document fixture', type: 'artifact', nodeKind: 'artifact',
        position: { x: 470, y: 90 }, status: 'completed', artifactEntity: { kind: 'document',
          activeVersion: 2, content: docRevisions[1].content, revisions: docRevisions } },
      { ...shared, id: nodeId('tool'), title: 'Preview fixture', type: 'tool', nodeKind: 'tool',
        position: { x: 60, y: 375 }, toolConfig: { toolKind: 'live_preview' }, toolSnapshot: { status: 'idle' } },
    ] };
  const initial = await page.request.get(url + '/api/settings');
  assert(initial.ok(), await initial.text());
  const { settings } = await initial.json();
  const moves = [], runs = [], unexpected = [], errors = [], pending = new Set();
  let expectedRun;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method === 'GET') {
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
      return route.continue();
    }
    const write = { method, pathname, body: request.postDataJSON() };
    if (method === 'PATCH' && pathname === '/api/tasks/' + task.id + '/graph/positions') {
      moves.push(write.body.positions);
      return route.fulfill({ json: { ok: true } });
    }
    if (method === 'POST' && pathname === '/api/tasks/' + task.id + '/nodes/' + nodeId('tool') + '/tool/run') {
      runs.push(write);
      const holder = expectedRun;
      expectedRun = undefined;
      if (holder) {
        holder.arrived.resolve(write);
        await holder.released.promise.then(result => route.fulfill(result));
        pending.delete(holder);
        return;
      }
      // Keep accidental requests isolated and observable; never forward a tool execution.
      return route.fulfill({ status: 409, json: { error: 'Unexpected synthetic tool run' } });
    }
    unexpected.push(write);
    return route.fulfill({ status: 409, json: { error: 'Unplanned synthetic canvas write' } });
  });
  const expectRun = () => {
    assert(!expectedRun);
    const holder = { arrived: Promise.withResolvers(), released: Promise.withResolvers() };
    pending.add(holder);
    expectedRun = holder;
    return holder;
  };
  const card = kind => page.getByTestId('rf__node-' + nodeId(kind));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const row = btn(sidebar, task.title);
    if (!(await row.isVisible())) await btn(sidebar, project.name).click();
    await row.click();
    await card('decision').waitFor();
    await card('artifact').waitFor();
    await card('tool').waitFor();
    await paint(page);
  } catch (error) {
    await page.close();
    throw error;
  }
  return { page, card, moves, runs, unexpected, errors, expectRun, close: async () => {
    for (const holder of pending) holder.released.resolve({ status: 409, json: { error: 'Synthetic fixture closed' } });
    await page.close();
  } };
}

async function tabTo(page, control, key = 'Tab') {
  for (let count = 0; count < 12; count++) {
    if (await control.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  assert.fail('Actual ' + key + ' did not reach ' + await control.evaluate(node => node.getAttribute('aria-label') ?? node.textContent));
}

export async function exerciseCanvasNodeKeyboardBoundary(browser, fixtures) {
  const { page, card, moves, runs, unexpected, errors, close } = await useSyntheticCanvas(browser, fixtures);
  try {
    const decision = card('decision'), artifact = card('artifact'), tool = card('tool');
    const firstChoice = decision.getByRole('button', { name: /^Inspect later/ });
    const cases = [
      [decision, 'Decision fixture', firstChoice, 'ArrowRight'],
      [artifact, 'Document fixture', btn(artifact, 'Edit content: Document fixture'), 'ArrowDown'],
      [tool, 'Preview fixture', btn(tool, 'Run tool: Preview fixture'), 'ArrowRight'],
    ];
    const opening = await Promise.all(cases.map(([target]) => positionOf(target)));
    await page.evaluate(() => { window.qaCanvasControlKeys = [];
      window.addEventListener('keydown', event => {
        if (event.isTrusted && event.key.startsWith('Arrow') && event.target instanceof HTMLElement) {
          window.qaCanvasControlKeys.push({ key: event.key, tag: event.target.tagName, prevented: event.defaultPrevented });
        }
      });
    });
    const closeDetails = btn(page.getByRole('region', { name: 'Node details', exact: true }), 'Close node details');
    for (const [index, [target, title, control, key]] of cases.entries()) {
      if (await closeDetails.isVisible()) await closeDetails.click();
      await target.getByText(title, { exact: true }).click();
      await tabTo(page, control);
      await page.keyboard.press(key);
      await paint(page);
      await focused(page, control);
      assert.deepEqual(await positionOf(target), opening[index], title + ' moved while focused on the inner action');
      const observed = await page.evaluate(() => window.qaCanvasControlKeys.at(-1));
      assert.deepEqual(observed, { key, tag: 'BUTTON', prevented: false }, 'native key was swallowed before the window');
    }
    await pause(550);  // Flush the real 450ms position debounce if a buggy wrapper moved.
    assert.deepEqual(moves, [], 'inner controls persisted a graph position');

    const settingsDialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await page.keyboard.press('Control+,');
    await settingsDialog.waitFor();
    await page.keyboard.press('Escape');
    await settingsDialog.waitFor({ state: 'hidden' });
    await focused(page, cases[2][2]);

    await decision.getByText('Decision fixture', { exact: true }).click();
    await tabTo(page, firstChoice);
    const editor = decision.getByRole('textbox', { name: 'Custom decision: Decision fixture' });
    await tabTo(page, editor);
    await editor.fill('Synthetic unsent choice');
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await editor.evaluate(node => node.selectionStart), 'Synthetic unsent choice'.length - 1);
    await page.keyboard.press('Shift+Tab');
    await focused(page, firstChoice);
    await page.keyboard.press('Shift+Tab');
    await focused(page, decision);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(({ node, x }) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m41 !== x,
      { node: await decision.elementHandle(), x: opening[0].x });
    await pause(550);
    const moved = await positionOf(decision);
    assert.deepEqual(moved, { x: opening[0].x + 5, y: opening[0].y }, 'actual graph wrapper lost keyboard movement');
    assert.deepEqual(moves, [[{ nodeId: nodeId('decision'), ...moved, userPositioned: true }]]);
    assert.deepEqual(await positionOf(artifact), opening[1]);
    assert.deepEqual(await positionOf(tool), opening[2]);

    // Programmed key focus is not needed: reverse Tab landed on the same real wrapper.
    // A physical title drag still reaches XYFlow and writes only its intended node.
    if (await closeDetails.isVisible()) await closeDetails.click();
    const title = artifact.getByText('Document fixture', { exact: true });
    await title.hover();
    const box = await title.boundingBox();
    assert(box && box.width > 0 && box.height > 0);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try { await page.mouse.move(x + 26, y + 20, { steps: 5 }); }
    finally { await page.mouse.up(); }
    await pause(550);
    assert.notDeepEqual(await positionOf(artifact), opening[1], 'native title drag stopped moving the canvas node');
    assert.deepEqual(moves.at(-1).map(item => item.nodeId), [nodeId('artifact')]);
    assert.deepEqual(await positionOf(decision), moved);
    assert.deepEqual({ runs, unexpected, errors }, { runs: [], unexpected: [], errors: [] });
    console.log('Canvas node input: trusted pointer→Tab on Decision, Artifact and Tool, native caret and Settings shortcut, exact wrapper Arrow + title drag persist only their intended fixture; inner controls never move/write');
  } finally { await close(); }
}

export async function exerciseCanvasToolRunActivation(browser, fixtures) {
  const { page, card, moves, runs, unexpected, errors, expectRun, close } = await useSyntheticCanvas(browser, fixtures);
  try {
    const tool = card('tool');
    const run = btn(tool, 'Run tool: Preview fixture');
    const panel = page.getByRole('dialog', { name: 'Preview fixture', exact: true });
    const requests = expectRun();
    const firstRun = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/tool/run'));
    await run.dblclick();
    await firstRun;
    await requests.arrived.promise;
    assert.equal(runs.length, 1, 'native double-click sent two tool executions while one was pending');
    assert.equal(await panel.count(), 0, 'native button double-click opened the containing workbench');
    await focused(page, run);
    assert.equal(await run.getAttribute('aria-busy'), 'true');
    assert.equal(await run.getAttribute('aria-disabled'), 'true');
    assert.equal(await run.evaluate(node => node.disabled), false);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await paint(page);
    assert.equal(runs.length, 1);
    assert.equal(await panel.count(), 0);
    requests.released.resolve({ status: 503, json: { error: 'Synthetic private tool detail' } });
    await page.getByRole('alert').filter({ hasText: 'Could not run tool: Preview fixture' }).waitFor();
    assert.equal(await page.getByText('Synthetic private tool detail', { exact: true }).count(), 0);
    await focused(page, run);

    const retry = expectRun();
    await page.keyboard.press('Enter');
    await retry.arrived.promise;
    retry.released.resolve({ json: { snapshot: { status: 'ok', updatedAt: Date.now() } } });
    await page.getByRole('status').filter({ hasText: 'Tool run accepted: Preview fixture' }).waitFor();
    await focused(page, run);
    assert.equal(await run.getAttribute('aria-busy'), null);
    assert.equal(runs.length, 2);

    const dedicated = btn(tool.getByRole('group', { name: 'Tool actions: Preview fixture', exact: true }), 'Open workbench: Preview fixture');
    await dedicated.click();
    await panel.waitFor();
    await btn(panel, 'Close').click();
    await panel.waitFor({ state: 'hidden' });
    const title = tool.getByText('Preview fixture', { exact: true });
    await title.click();
    await paint(page);
    await title.dblclick();
    await panel.waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(runs.length, 2, 'opening the workbench dispatched an unintended tool run');
    assert.deepEqual({ moves, unexpected, errors }, { moves: [], unexpected: [], errors: [] });
    console.log('Canvas Run: genuine double-click submits once, no workbench or focus loss; rejected then deliberate native retry; explicit Workbench and settled title double-click open without execution');
  } finally { await close(); }
}
