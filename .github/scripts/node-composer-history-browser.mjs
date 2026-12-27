import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const basePath = '/api/tasks/';
const fixtureProject = 'qa-history-project';
const config = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };

const passiveNode = (id, title, position) => ({
  id, title, position, type: 'decision', nodeKind: 'decision', prompt: 'Isolated QA only', status: 'pending',
  userPositioned: true, config, activeTools: [], completedTools: [], tokensUsed: 0,
  decisionState: { question: 'Isolated QA only', options: [], allowCustom: true },
});

async function fixture(page, { url, projectRoot }) {
  const now = Date.now();
  const project = {
    id: fixtureProject, name: 'Isolated composer history project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2,
    createdAt: now, updatedAt: now,
  };
  const details = Object.fromEntries(['a', 'b'].map((suffix, index) => {
    const id = 'qa-history-' + suffix;
    const title = 'Isolated composer history task ' + suffix.toUpperCase();
    const task = { id, title, projectId: fixtureProject, status: 'idle', pinned: false,
      archived: false, nodeCount: 1, hasGraph: true, model: '', createdAt: now + index, updatedAt: now + index };
    const node = passiveNode('qa-existing-' + suffix, 'Keep selected node ' + suffix.toUpperCase(), { x: 100, y: 100 });
    return [suffix, { task, project, messages: [], chatRevision: 0, runs: {}, graph: {
      id: 'qa-history-graph-' + suffix, taskId: id, title, repoPath: projectRoot, rootGoal: title,
      status: 'idle', nodes: [node], edges: [], createdAt: now + index, updatedAt: now + index,
    } }];
  }));
  const sockets = new Map();
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
    sockets.set(socket, null);
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.type === 'subscribe') sockets.set(socket, request.taskId);
    });
    socket.onClose(() => sockets.delete(socket));
  });
  const sendPatch = (detail, patch) => {
    const message = JSON.stringify({ type: 'graph.patched', taskId: detail.task.id,
      graphId: detail.graph.id, timestamp: Date.now(), ...patch });
    for (const [socket, taskId] of sockets) if (taskId === detail.task.id) socket.send(message);
  };

  // Mark the next task after the real response body was decoded. This does not
  // access or alter the app store. A response-headers-only wait can race the
  // awaiting production continuation and accidentally test Undo before it runs.
  await page.addInitScript(() => {
    const json = Response.prototype.json;
    window.__nodeComposerQASeen = [];
    window.__nodeComposerQAUndoRepeat = [];
    window.addEventListener('keydown', event => {
      if (event.code === 'KeyZ' && event.ctrlKey && event.repeat) {
        window.__nodeComposerQAUndoRepeat.push(event.isTrusted);
      }
    }, true);
    Response.prototype.json = function (...args) {
      const result = json.apply(this, args);
      if (this.url.includes('/api/tasks/qa-history-')) void result.then(body => {
        const id = body?.node?.id;
        if (typeof id === 'string' && id.startsWith('qa-created-')) {
          setTimeout(() => window.__nodeComposerQASeen.push(id), 0);
        }
      }, () => {});
      return result;
    };
  });

  const writes = [], unexpected = [];
  let pendingNode, pendingUndo, sequence = 0;
  const tasks = () => Object.values(details);
  const settingsUrl = url + '/api/settings';
  const preferences = await page.request.get(settingsUrl);
  assert(preferences.ok(), await preferences.text());
  const { settings } = await preferences.json();

  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const parsed = new URL(request.url());
    const path = parsed.pathname;
    const method = request.method();
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
        keybindings: {}, keymap: { version: 1, user: [], profiles: [], workspaces: [], macros: [] }, appearance: { ...settings.appearance, reduceMotion: true } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (path.startsWith('/api/projects/' + project.id + '/')) return route.fulfill({ json: { changes: [], entries: [] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: parsed.searchParams.get('archived') ? [] : tasks().map(d => d.task) } });
      const detail = tasks().find(d => path === basePath + d.task.id);
      if (detail) return route.fulfill({ json: detail });
      if (path.startsWith(basePath + 'qa-history-')) return route.fulfill({ json: { messages: [], revision: 0 } });
      return route.continue();
    }

    const body = request.postDataJSON();
    writes.push({ method, path, body });
    if (method === 'POST' && pendingNode?.path === path && !pendingNode.started) {
      const submission = pendingNode;
      submission.started = true;
      submission.arrived.resolve(body);
      await submission.release.promise;
      const detail = details[submission.suffix];
      const added = passiveNode(submission.id, body.title, {
        x: body.position?.x ?? 420 + sequence * 24, y: body.position?.y ?? 150,
      });
      detail.graph.nodes.push(added);
      detail.task.nodeCount = detail.graph.nodes.length;
      sendPatch(detail, { upsertNodes: [added] });
      return route.fulfill({ status: 201, json: { node: added } });
    }
    if (method === 'DELETE' && /^\/api\/tasks\/qa-history-[ab]\/nodes\/qa-created-[0-9]+$/.test(path)) {
      const detail = tasks().find(d => path.startsWith(basePath + d.task.id + '/nodes/'));
      const nodeId = path.split('/').at(-1);
      const undo = pendingUndo?.path === path ? pendingUndo : null;
      if (undo) {
        undo.arrived.resolve();
        await undo.release.promise;
      }
      detail.graph.nodes = detail.graph.nodes.filter(n => n.id !== nodeId);
      detail.task.nodeCount = detail.graph.nodes.length;
      sendPatch(detail, { removeNodeIds: [nodeId] });
      return route.fulfill({ json: { ok: true } }); // Always synthetic; never forwarded.
    }
    unexpected.push({ method, path });
    return route.fulfill({ status: 409, json: { error: 'Composer history QA blocks all unplanned local mutations' } });
  });

  return {
    details, writes, unexpected,
    waitSubscribed: suffix => page.waitForFunction(() => true).then(async () => {
      // The UI's initial HTTP load already completed. Wait for this browser's
      // actual subscription before a positive mocked graph event can be sent.
      assert([...sockets.values()].includes(details[suffix].task.id), 'fixture browser did not subscribe to the actual active task');
    }),
    async hold(suffix, append, title) {
      assert(!pendingNode);
      const detail = details[suffix];
      const path = basePath + detail.task.id + '/nodes' + (append ? '/' + detail.graph.nodes[0].id + '/append' : '');
      const request = { id: 'qa-created-' + (++sequence), path, suffix, title, started: false,
        arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      pendingNode = request;
      return request;
    },
    async complete(request) {
      const response = page.waitForResponse(r => new URL(r.url()).pathname === request.path && r.request().method() === 'POST');
      request.release.resolve();
      assert.equal((await response).status(), 201);
      await page.waitForFunction(id => window.__nodeComposerQASeen.includes(id), request.id);
      pendingNode = undefined;
      await paint(page);
    },
    holdUndo(request) {
      const path = basePath + details[request.suffix].task.id + '/nodes/' + request.id;
      pendingUndo = { path, arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      return pendingUndo;
    },
    releaseAll() {
      pendingNode?.release.resolve();
      pendingUndo?.release.resolve();
    },
  };
}

export async function exerciseNodeComposerHistory(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const test = await fixture(page, { url, projectRoot });
  try {
    const canvas = page.getByRole('region', { name: 'Canvas', exact: true });
    const sidebar = page.locator('#workbench-sidebar');
    const create = page.getByRole('dialog', { name: 'Create canvas node', exact: true });
    const details = page.getByRole('region', { name: 'Node details', exact: true });
    const taskNode = suffix => canvas.getByTestId('rf__node-qa-existing-' + suffix);
    const minted = request => canvas.getByTestId('rf__node-' + request.id);
    const nodePath = request => basePath + test.details[request.suffix].task.id + '/nodes/' + request.id;
    const deletes = () => test.writes.filter(write => write.method === 'DELETE').map(write => write.path);
    const visit = async suffix => {
      const row = button(sidebar, test.details[suffix].task.title);
      if (!(await row.isVisible())) {
        const project = button(sidebar, test.details[suffix].project.name);
        await project.waitFor();
        if (!(await row.isVisible())) await project.click();
      }
      await row.click();
      await taskNode(suffix).waitFor();
      await test.waitSubscribed(suffix);
    };
    const assertSelected = async suffix => {
      assert(await taskNode(suffix).evaluate(element => element.classList.contains('selected')),
        'active task ' + suffix.toUpperCase() + ' lost its actual selected graph node');
    };
    const select = async suffix => {
      await taskNode(suffix).getByText('Keep selected node ' + suffix.toUpperCase(), { exact: true }).click();
      await page.waitForFunction(element => element.classList.contains('selected'), await taskNode(suffix).elementHandle());
    };
    const openCreate = async () => {
      const pane = canvas.locator('.react-flow__pane');
      const position = await pane.evaluate(element => {
        const box = element.getBoundingClientRect();
        for (const y of [.21, .37, .54, .72]) for (const x of [.38, .55, .69, .24]) {
          const point = { x: box.left + box.width * x, y: box.top + box.height * y };
          if (document.elementFromPoint(point.x, point.y) === element) return point;
        }
      });
      assert(position, 'fixture has no genuinely hittable blank point for Canvas context menu');
      await page.mouse.click(position.x, position.y, { button: 'right' });
      const menu = page.getByRole('menu', { name: 'Create node here', exact: true });
      await menu.getByRole('menuitem', { name: 'Decision', exact: true }).click();
      await create.waitFor();
      return create;
    };
    const openAppend = async suffix => {
      await select(suffix);
      await button(details, 'Append').click();
      await page.getByRole('menu', { name: 'Append', exact: true }).getByRole('menuitem', { name: 'Decision', exact: true }).click();
      const child = page.getByRole('dialog', {
        name: 'Append downstream node (from Keep selected node ' + suffix.toUpperCase() + ')', exact: true,
      });
      await child.waitFor();
      return child;
    };
    const draftTitle = dialog => dialog.getByRole('textbox', { name: 'Title', exact: true });
    const submit = async (suffix, append, title) => {
      const dialog = append ? await openAppend(suffix) : await openCreate();
      await draftTitle(dialog).fill(title);
      const requested = await test.hold(suffix, append, title);
      await Promise.all([
        page.waitForRequest(r => new URL(r.url()).pathname === requested.path && r.method() === 'POST'),
        button(dialog, 'Create node').click(),
      ]);
      const body = await requested.arrived.promise;
      assert.deepEqual([body.title, body.type, body.autoRun], [title, 'decision', false]);
      return { requested, dialog };
    };
    const undo = async () => {
      await canvas.focus(); // Native Ctrl+Z is aimed at the current canvas, not a textbox's own undo.
      await page.keyboard.press('Control+z');
      await paint(page);
    };
    const cancel = async dialog => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    };

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await visit('a');
    const cross = await submit('a', false, 'A pending create, never real');
    await cancel(cross.dialog);
    await visit('b');
    await select('b');
    await undo();
    assert.deepEqual(deletes(), [], 'B had existing undo before the delayed A operation settled');
    // Keep a distinct real B draft open during the delayed A completion.
    const bDraft = await openCreate();
    const bTitle = draftTitle(bDraft);
    await bTitle.fill('Do not replace this independent B draft');
    await assertSelected('b');
    const bInput = await bTitle.elementHandle();
    await test.complete(cross.requested);
    assert(await bDraft.isVisible());
    assert.equal(await bTitle.inputValue(), 'Do not replace this independent B draft');
    await page.waitForFunction(element => element === document.activeElement, bInput);
    await cancel(bDraft);
    const stillB = await taskNode('b').evaluate(element => element.classList.contains('selected'));
    await undo();
    assert.deepEqual(deletes(), [], 'B Ctrl+Z targeted a completed create in A');
    assert(stillB, 'the completed A request also cleared B selection');
    await visit('a');
    await minted(cross.requested).waitFor(); // Server fixture succeeded; it is not an undo entry for a fresh visit.
    await undo();
    assert.deepEqual(deletes(), [], 'a new visit to A reacquired stale undo history');

    const oldAppend = await submit('a', true, 'A earlier-visit append, never real');
    await cancel(oldAppend.dialog);
    await visit('b');
    await visit('a');
    await select('a');
    await test.complete(oldAppend.requested);
    await minted(oldAppend.requested).waitFor();
    await assertSelected('a');
    await undo();
    assert.deepEqual(deletes(), [], 'same task ID but a fresh canvas visit inherited earlier append history');

    const replaced = await submit('a', false, 'Same-visit completed draft, never real');
    await cancel(replaced.dialog);
    await select('a');
    const better = await openCreate();
    const betterTitle = draftTitle(better);
    const group = button(better.getByRole('group', { name: 'Node type', exact: true }), 'Group');
    await group.click();
    await betterTitle.fill('A different unsaved draft in this same visit');
    const exactDraft = await betterTitle.elementHandle();
    await test.complete(replaced.requested);
    assert(await better.isVisible());
    assert.equal(await betterTitle.inputValue(), 'A different unsaved draft in this same visit');
    assert.equal(await group.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(element => element === document.activeElement, exactDraft);
    await assertSelected('a');
    assert.equal(await minted(replaced.requested).isVisible(), true);
    await cancel(better);
    const sameVisitUndo = page.waitForResponse(r => new URL(r.url()).pathname === nodePath(replaced.requested) && r.request().method() === 'DELETE');
    await undo();
    assert((await sameVisitUndo).ok(), 'same-visit historic create was not undoable within its own canvas');
    assert.deepEqual(deletes(), [nodePath(replaced.requested)]);
    await minted(replaced.requested).waitFor({ state: 'hidden' });

    const normal = await submit('a', false, 'Ordinary confirmed local create, never real');
    await test.complete(normal.requested);
    await normal.dialog.waitFor({ state: 'hidden' });
    const actualNewNode = minted(normal.requested);
    await actualNewNode.waitFor();
    await page.waitForFunction(el => el.classList.contains('selected'), await actualNewNode.elementHandle());
    const held = test.holdUndo(normal.requested);
    await canvas.focus();
    await page.keyboard.down('Control');
    try {
      await Promise.all([
        page.waitForRequest(r => new URL(r.url()).pathname === held.path && r.method() === 'DELETE'),
        page.keyboard.down('z'),
      ]);
      await held.arrived.promise;
      await page.keyboard.down('z'); // Trusted auto-repeat from the same held physical key.
      await paint(page);
      assert.deepEqual(await page.evaluate(() => window.__nodeComposerQAUndoRepeat), [true]);
      assert.deepEqual(deletes(), [nodePath(replaced.requested), nodePath(normal.requested)]);
      await page.keyboard.up('z');
      const removed = page.waitForResponse(r => new URL(r.url()).pathname === nodePath(normal.requested) && r.request().method() === 'DELETE');
      held.release.resolve();
      assert((await removed).ok());
    } finally { await page.keyboard.up('Control'); }
    await actualNewNode.waitFor({ state: 'hidden' });
    await undo();
    assert.deepEqual(deletes(), [nodePath(replaced.requested), nodePath(normal.requested)]);
    assert.deepEqual(test.unexpected, []);
    assert.equal(test.writes.filter(write => write.method === 'POST').length, 4);
    assert.deepEqual(errors, []);
    console.log('Node composer history: actual delayed create/append cannot export undo across tasks/visits, preserves another real draft and selection, and allows exactly one synthetic undo for each legitimate local response');
  } finally {
    test.releaseAll();
    await page.close();
  }
}
