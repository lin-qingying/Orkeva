import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const privateFailure = 'Synthetic backend detail must not leak from a tool failure';
const command = 'never-execute-synthetic-workbench-fixture';
const graphConfig = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };
const nodeIds = { a: 'qa-shared-workbench-a', b: 'qa-isolated-workbench-b' };
const inputBody = (node, data, legacy = false) => legacy ? { data } : { sessionId: node.toolSnapshot.sessionId, data };
const fixBody = node => ({
  title: 'Fix · ' + node.title,
  prompt: `根据终端「${node.title}」的最新日志定位报错并修复。`,
  type: 'fix', edgeKind: 'feedback', payloadMode: 'error', placementHint: 'flow', autoRun: true,
});

function terminal(id, title, position, sessionId) {
  return { id, title, type: 'tool', nodeKind: 'tool', status: 'running', prompt: 'Never run this fixture',
    position, config: graphConfig, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    toolConfig: { toolKind: 'terminal', command },
    toolSnapshot: { status: 'running', sessionId, ports: [], logTail: [title + ' synthetic output'],
      consoleErrors: [], networkErrors: [], updatedAt: Date.now() },
  };
}

async function fixture(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1370, height: 900 } });
  const rawSettings = await page.request.get(url + '/api/settings');
  assert(rawSettings.ok(), await rawSettings.text());
  const { settings } = await rawSettings.json();
  const now = Date.now();
  const project = { id: 'qa-isolated-workbench-project', name: 'QA isolated workbench project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2,
    createdAt: now, updatedAt: now };
  const tasks = {
    main: { id: 'qa-workbench-main', title: 'QA workbench originals', nodes: {
      a: terminal(nodeIds.a, 'Terminal Alpine', { x: 110, y: 110 }, 'term_01000000-0000-4000-8000-000000000001'),
      b: terminal(nodeIds.b, 'Terminal Beach', { x: 550, y: 170 }, 'term_02000000-0000-4000-8000-000000000002'),
    } },
    shadow: { id: 'qa-workbench-shadow', title: 'QA workbench replacement task', nodes: {
      a: terminal(nodeIds.a, 'Terminal Harbor', { x: 140, y: 120 }, 'term_03000000-0000-4000-8000-000000000003'),
    } },
  };
  const records = Object.fromEntries(Object.entries(tasks).map(([key, data]) => {
    const task = { id: data.id, title: data.title, projectId: project.id, status: 'idle', hasGraph: true,
      model: '', nodeCount: Object.keys(data.nodes).length, archived: false, pinned: false, createdAt: now, updatedAt: now };
    return [key, { nodes: data.nodes, detail: { task, project, messages: [], chatRevision: 0, runs: {},
      graph: { id: data.id + '-graph', taskId: data.id, title: data.title, repoPath: projectRoot, rootGoal: 'Never execute',
        status: 'idle', nodes: Object.values(data.nodes), edges: [], createdAt: now, updatedAt: now },
    } }];
  }));
  const subscribers = new Map();
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
    subscribers.set(socket, null);
    socket.onMessage(raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'subscribe') subscribers.set(socket, event.taskId);
    });
    socket.onClose(() => subscribers.delete(socket));
  });
  function publish(task, event) {
    for (const [socket, current] of subscribers) if (current === task) socket.send(JSON.stringify(event));
  }
  await page.addInitScript(() => {
    window.qaToolWorkbenchDecoded = 0;
    window.qaToolWorkbenchReceipts = [];
    window.qaToolWorkbenchAnnouncements = [];
    const seen = new WeakSet();
    new MutationObserver(records => {
      for (const { addedNodes } of records) for (const node of addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const item of [node, ...node.querySelectorAll('span,p')]) {
          if (!['SPAN','P'].includes(item.tagName) || seen.has(item)) continue;
          const text = item.textContent?.trim() ?? '';
          if (/^(Spawned fix node|Could not .*fix|Fix node created|Created fix node|Could not .*(terminal|input|stop)|Terminal input (was not sent|sent)|Synthetic backend detail)/i.test(text)) {
            seen.add(item);
            window.qaToolWorkbenchAnnouncements.push({ text, role: item.getAttribute('role') });
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
    const json = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const data = json.apply(this, args);
      if (/\/nodes\/[^/]+\/(?:tool\/(?:input|stop)|append)$/.test(this.url)) {
        const ticket = this.headers.get('X-Orkeva-QA-Workbench');
        void data.then(() => setTimeout(() => {
          window.qaToolWorkbenchDecoded++;
          if (ticket) window.qaToolWorkbenchReceipts.push(ticket);
        }, 0), () => {});
      }
      return data;
    };
  });
  const writes = [], unexpected = [], errors = [], phases = new Set();
  let ticket = 0;
  page.on('pageerror', err => errors.push(err.message));
  const routeFor = (task, node, suffix) => '/api/tasks/' + tasks[task].id + '/nodes/' + node.id + '/' + suffix;
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method === 'GET') {
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: Object.values(records).map(x => x.detail.task) } });
      const record = Object.values(records).find(x => pathname === '/api/tasks/' + x.detail.task.id);
      if (record) return route.fulfill({ json: record.detail });
      if (Object.values(records).some(x => pathname.startsWith('/api/tasks/' + x.detail.task.id + '/'))) {
        return route.fulfill({ json: { messages: [], revision: 0 } });
      }
      return route.continue();
    }
    const seen = { method, pathname, body: request.postDataJSON() };
    writes.push(seen);
    const phase = [...phases].find(item => item.path === pathname && item.seen.length < item.quota);
    if (method !== 'POST' || !phase) {
      unexpected.push(seen);
      return route.fulfill({ status: 409, json: { error: 'QA harness blocks all real terminal, workspace, append and tool mutations' } });
    }
    phase.seen.push(seen);
    if (phase.seen.length === phase.quota) phase.arrived.resolve(phase.seen);
    const result = await phase.release.promise;
    const headers = { 'X-Orkeva-QA-Workbench': phase.ticket };
    if (result.status !== 200) return route.fulfill({ status: result.status, headers, json: { error: privateFailure } });
    if (pathname.endsWith('/tool/input') || pathname.endsWith('/tool/stop')) return route.fulfill({ headers, json: { ok: result.ok } });
    const fake = { ...structuredClone(phase.node), id: 'qa-inert-fix-result-' + writes.length, title: seen.body.title, prompt: seen.body.prompt,
      type: 'fix', nodeKind: 'process', status: 'pending', toolConfig: undefined, toolSnapshot: undefined };
    return route.fulfill({ headers, json: { node: fake } });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const sidebar = page.locator('#workbench-sidebar');
  const dialogFor = node => page.getByRole('dialog', { name: node.title, exact: true });
  const controls = (task, key) => {
    const node = records[task].nodes[key];
    const card = page.getByTestId('rf__node-' + node.id);
    const opener = btn(card, 'Open workbench: ' + node.title).filter({ hasText: /^Open workbench$/ });
    const dialog = dialogFor(node);
    return { node, card, opener, dialog, input: dialog.getByRole('textbox', { name: 'Terminal input', exact: true }),
      commandInput: dialog.getByRole('textbox', { name: 'Terminal command', exact: true }),
      fix: btn(dialog, 'Send to Fix') };
  };
  return { page, records, writes, unexpected, errors, controls, routeFor,
    async visit(task) {
      const entry = btn(sidebar, tasks[task].title);
      if (!(await entry.isVisible())) await btn(sidebar, project.name).click();
      await entry.click();
      await controls(task, 'a').card.getByText(records[task].nodes.a.title, { exact: true }).waitFor();
      for (let step = 0; step < 120 && ![...subscribers.values()].includes(tasks[task].id); step++) await paint(page);
      assert([...subscribers.values()].includes(tasks[task].id), 'real browser did not subscribe to mock task graph');
    },
    async open(task, key) {
      const ui = controls(task, key);
      await ui.opener.click();
      await ui.input.waitFor();
      assert(await ui.dialog.isVisible());
      return ui;
    },
    async close(ui, { restore = true } = {}) {
      await page.keyboard.press('Escape');
      await ui.dialog.waitFor({ state: 'hidden' });
      if (restore) await focused(page, ui.opener);
    },
    async restart(task, key, sessionId, caption) {
      const record = records[task], node = record.nodes[key];
      node.toolSnapshot = { ...node.toolSnapshot, sessionId, status: 'running', logTail: [],
        updatedAt: Date.now() };
      publish(record.detail.task.id, { type: 'graph.patched', taskId: record.detail.task.id,
        graphId: record.detail.graph.id, timestamp: Date.now(), upsertNodes: [node] });
      if (sessionId !== undefined) {
        publish(record.detail.task.id, { type: 'terminal.output', taskId: record.detail.task.id, nodeId: node.id,
          sessionId, timestamp: Date.now(), chunk: caption + '\n', status: 'running', ports: [] });
        await dialogFor(node).getByText(caption, { exact: true }).waitFor();
      }
      await paint(page);
    },
    async hold(task, node, suffix, body, invoke, { quota = 1 } = {}) {
      const path = routeFor(task, node, suffix);
      const phase = { path, node, quota, ticket: String(++ticket), seen: [],
        arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      phases.add(phase);
      const response = page.waitForResponse(res => new URL(res.url()).pathname === path &&
        res.request().method() === 'POST' && res.headers()['x-orkeva-qa-workbench'] === phase.ticket);
      void response.catch(() => {});
      await invoke();
      const arrivals = await Promise.race([phase.arrived.promise, response.then(() => { throw Error('Operation escaped scoped mock hold'); })]);
      assert.deepEqual(arrivals, Array.from({ length: quota }, () => ({ method: 'POST', pathname: path, body })));
      return async (status = 200, ok = true) => {
        phase.release.resolve({ status, ok });
        assert.equal((await response).status(), status);
        await page.waitForFunction(([id, count]) => window.qaToolWorkbenchReceipts.filter(ticket => ticket === id).length === count,
          [phase.ticket, quota]);
        phases.delete(phase);
        await paint(page);
      };
    },
    announcements: () => page.evaluate(() => window.qaToolWorkbenchAnnouncements.slice()),
    async finish() {
      for (const phase of phases) phase.release.resolve({ status: 503, ok: false });
      await page.close();
    },
  };
}

export async function captureLegacyToolWorkbenchOwnership(browser, options) {
  const test = await fixture(browser, options);
  const { page, writes } = test;
  try {
    await test.visit('main');
    let a = await test.open('main', 'a');
    await a.input.fill('Unsent Alpine input fixture');
    await test.close(a);
    let b = await test.open('main', 'b');
    assert.equal(await b.input.inputValue(), 'Unsent Alpine input fixture', 'old did not reproduce cross-workbench stdin carryover');
    const reject = await test.hold('main', b.node, 'tool/input', inputBody(b.node, 'Unsent Alpine input fixture', true),
      () => b.input.press('Enter'));
    assert.equal(await b.input.inputValue(), '', 'old did not reproduce dropping in-flight draft');
    await reject(409);
    assert.equal(await b.input.inputValue(), '');
    assert(test.errors.includes(privateFailure), 'old did not expose a raw unhandled error');
    assert.equal(await page.getByText(privateFailure, { exact: true }).count(), 0, 'old unexpectedly showed targeted error feedback');
    const stop = btn(b.dialog, 'Stop');
    const stopFailed = await test.hold('main', b.node, 'tool/stop', null, async () => {
      await stop.focus();
      await page.keyboard.press('Enter');
    });
    await stopFailed(409);
    assert.equal(test.errors.filter(error => error === privateFailure).length, 2, 'old Stop 409 did not reproduce an unhandled service error');
    assert.equal(await page.getByText('Could not stop tool: ' + b.node.title, { exact: true }).count(), 0);
    await test.close(b);

    a = await test.open('main', 'a');
    const duplicated = await test.hold('main', a.node, 'append', fixBody(a.node), () => a.fix.dblclick(), { quota: 2 });
    await test.close(a);
    b = await test.open('main', 'b');
    assert(await b.dialog.isVisible());
    await duplicated(200);
    await b.dialog.waitFor({ state: 'hidden' });
    assert((await test.announcements()).some(item => item.text === 'Spawned fix node'), 'old did not announce prior workbench completion');
    assert.deepEqual(writes.map(write => write.pathname), [
      test.routeFor('main', b.node, 'tool/input'), test.routeFor('main', b.node, 'tool/stop'),
      test.routeFor('main', a.node, 'append'), test.routeFor('main', a.node, 'append'),
    ]);
    assert.deepEqual(test.unexpected, []);
    console.log('Old exact Chromium: closing Alpine leaks unsent stdin into Beach and a rejected Enter clears it with an unhandled error; keyboard Stop 409 also throws without feedback; double-click Fix sends twice and delayed Alpine success closes the later Beach dialog.');
  } finally { await test.finish(); }
}

const toolMessages = {
  stdinPending: title => 'Sending terminal input: ' + title,
  stdinSuccess: title => 'Terminal input sent: ' + title,
  stdinError: title => 'Could not send terminal input: ' + title,
  fixSuccess: title => 'Created fix node: ' + title,
  fixError: title => 'Could not create a fix node: ' + title,
  stopError: title => 'Could not stop tool: ' + title,
};

async function composeStdin(test, ui) {
  const { page, writes } = test;
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const key of ['Enter', 'Escape']) {
      await ui.input.fill('IME draft ');
      await ui.input.press('End');
      const before = writes.length;
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await ui.input.inputValue(), 'IME draft 中');
      await page.keyboard.press(key);
      await paint(page);
      assert.equal(writes.length, before, 'native IME candidate triggered a synthetic stdin operation');
      assert(await ui.dialog.isVisible(), 'candidate Escape closed the active Workbench');
      await focused(page, ui.input);
      assert((await ui.input.inputValue()).startsWith('IME draft '));
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
  } finally { await cdp.detach(); }
}

export async function exerciseToolWorkbenchStdinOwnership(browser, options) {
  const test = await fixture(browser, options);
  const { page, writes, errors, unexpected } = test;
  try {
    await test.visit('main');
    let a = await test.open('main', 'a');
    await a.input.fill('Unsubmitted Alpine private fixture');
    await test.close(a);
    let b = await test.open('main', 'b');
    assert.equal(await b.input.inputValue(), '', 'unsent text crossed into a different workbench');
    await test.close(b);
    a = await test.open('main', 'a');
    assert.equal(await a.input.inputValue(), '', 'a new opening of the same terminal reused an abandoned draft');
    await test.close(a);
    b = await test.open('main', 'b');
    await composeStdin(test, b);
    assert.deepEqual(writes, []);
    await b.input.press('Tab');
    assert(await b.dialog.evaluate(panel => panel.contains(document.activeElement)), 'native Tab escaped the real workbench');
    assert(!(await b.input.evaluate(input => input === document.activeElement)), 'native Tab remained trapped on the stdin field');
    await page.keyboard.press('Shift+Tab');
    await focused(page, b.input);

    const expected = [];
    const send = async (ui, data, invoke = () => ui.input.press('Enter')) => {
      const body = inputBody(ui.node, data);
      expected.push({ method: 'POST', pathname: test.routeFor('main', ui.node, 'tool/input'), body });
      return test.hold('main', ui.node, 'tool/input', body, invoke);
    };
    const find = (kind, title) => page.getByText(toolMessages[kind](title), { exact: true });
    const countAnnouncements = async text => (await test.announcements()).filter(item => item.text === text).length;
    const retryText = 'Explicit Beach input deliberately retained';
    await b.input.fill(retryText);
    const held = await send(b, retryText, async () => {
      await b.input.focus();
      await page.keyboard.down('Enter');
    });
    await focused(page, b.input);
    assert.equal(await b.input.getAttribute('aria-busy'), 'true');
    await b.dialog.getByText(toolMessages.stdinPending(b.node.title), { exact: true }).waitFor();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(writes.length, 1, 'a native repeat or deliberate Enter during the first write sent a duplicate');
    assert.equal(await b.input.inputValue(), retryText);
    await held(409);
    await find('stdinError', b.node.title).last().waitFor();
    assert.equal(await page.getByText(privateFailure, { exact: true }).count(), 0);
    assert.equal(await b.input.inputValue(), retryText);
    await focused(page, b.input);
    assert.equal(writes.length, 1);
    assert.equal(await countAnnouncements(toolMessages.stdinSuccess(b.node.title)), 0);

    const falseResult = await send(b, retryText);
    await falseResult(200, false);
    await find('stdinError', b.node.title).last().waitFor();
    await focused(page, b.input);
    assert.equal(await b.input.inputValue(), retryText);
    assert.equal(writes.length, 2);
    assert.equal(await countAnnouncements(toolMessages.stdinSuccess(b.node.title)), 0);

    const accepted = await send(b, retryText);
    await accepted(200, true);
    await find('stdinSuccess', b.node.title).last().waitFor();
    assert.equal(await b.input.inputValue(), '');
    await focused(page, b.input);

    await b.input.fill('Earlier submitted Beach text');
    const whileTyping = await send(b, 'Earlier submitted Beach text');
    await b.input.fill('Newer unsubmitted Beach text');
    const current = await b.input.elementHandle();
    await whileTyping(200);
    assert.equal(await b.input.inputValue(), 'Newer unsubmitted Beach text');
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, current));
    assert.deepEqual(writes, expected, 'newer stdin was automatically queued or sent');

    await b.commandInput.fill('Synthetic changed command draft, never run');
    await b.input.fill('Input for process before restart');
    const beforeRestart = await send(b, 'Input for process before restart');
    const beforeField = await b.input.elementHandle();
    await test.restart('main', 'b', 'term_02000000-0000-4000-8000-000000000004', 'Synthetic Beach restarted terminal output');
    assert.equal(await b.input.inputValue(), '', 'old process stdin appeared in the replacement still-open terminal');
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, beforeField));
    assert.equal(await b.commandInput.inputValue(), 'Synthetic changed command draft, never run');
    const fresh = '  Deliberate new process input  ';
    await b.input.fill(fresh);
    const newer = await b.input.elementHandle();
    const priorNotice = await countAnnouncements(toolMessages.stdinSuccess(b.node.title));
    await beforeRestart(200);
    assert.equal(await b.input.inputValue(), fresh);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, newer));
    assert.equal(await countAnnouncements(toolMessages.stdinSuccess(b.node.title)), priorNotice,
      'old process acknowledgement announced success in the new process');
    assert.equal(await b.dialog.getByText(toolMessages.stdinSuccess(b.node.title), { exact: true }).count(), 0);
    const afterRestart = await send(b, fresh);
    await afterRestart(200);
    await find('stdinSuccess', b.node.title).last().waitFor();
    assert.equal(await b.input.inputValue(), '');
    await focused(page, b.input);
    await test.close(b);

    a = await test.open('main', 'a');
    await a.input.fill('Recorded intent from older Alpine opening');
    const old = await send(a, 'Recorded intent from older Alpine opening');
    await test.close(a);
    b = await test.open('main', 'b');
    assert.equal(await b.input.inputValue(), '');
    await b.input.fill('Abandoned Beach draft stays private');
    await test.close(b);
    a = await test.open('main', 'a');
    assert.equal(await a.input.inputValue(), '');
    await a.input.fill('New explicit Alpine opening draft');
    const currentOpen = await a.input.elementHandle();
    await old(200);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, currentOpen));
    assert.equal(await a.input.inputValue(), 'New explicit Alpine opening draft');
    assert.equal(await countAnnouncements(toolMessages.stdinSuccess(a.node.title)), 0);
    assert.equal(await a.dialog.getByText(toolMessages.stdinSuccess(a.node.title), { exact: true }).count(), 0);
    const explicit = await send(a, 'New explicit Alpine opening draft');
    await explicit(200);
    await find('stdinSuccess', a.node.title).last().waitFor();
    assert.equal(await a.input.inputValue(), '');
    assert.deepEqual(writes, expected);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('Workbench stdin: explicit opening and live session isolate drafts; native IME/Tab and repeats preserved; exact session ID and data accepted, 409/false retain text, newer draft remains, A→B→A and genuine WS restart suppress stale feedback/no replay.');
  } finally { await test.finish(); }
}

async function modalError(ui, message) {
  const activeAlert = ui.dialog.getByRole('alert').filter({ hasText: message });
  await activeAlert.waitFor();
  assert.equal((await activeAlert.innerText()).trim(), message);
  assert.match(await activeAlert.ariaSnapshot(), /alert/);
  assert((await activeAlert.ariaSnapshot()).includes(message), 'active modal suppresses the feedback from the computed accessible tree');
}

export async function exerciseToolWorkbenchFixOwnership(browser, options) {
  const test = await fixture(browser, options);
  const { page, writes, errors, unexpected } = test;
  try {
    await test.visit('main');
    let a = await test.open('main', 'a');
    const aFixPath = test.routeFor('main', a.node, 'append');
    const aStopPath = test.routeFor('main', a.node, 'tool/stop');
    const stop = btn(a.dialog, 'Stop');
    const rejectedStop = await test.hold('main', a.node, 'tool/stop', null, async () => {
      await stop.focus();
      await page.keyboard.down('Enter');
    });
    await focused(page, stop);
    const stopWitness = await stop.elementHandle();
    assert.equal(await stop.getAttribute('aria-disabled'), 'true');
    assert.equal(await stop.getAttribute('aria-busy'), 'true');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(writes.length, 1, 'pending Stop accepted a repeated physical/ordinary activation');
    await rejectedStop(409);
    await modalError(a, toolMessages.stopError(a.node.title));
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, stopWitness));
    assert(await a.input.isEnabled(), 'failed Stop changed the server-authoritative running session or disabled stdin');
    assert(await a.dialog.getByText(a.node.title + ' synthetic output', { exact: true }).isVisible());

    const nativeFixTarget = await a.fix.elementHandle();
    let fixPoint;
    const first = await test.hold('main', a.node, 'append', fixBody(a.node), async () => {
      const bounds = await a.fix.boundingBox();
      assert(bounds && (await hitSamples(a.fix)).center);
      fixPoint = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.evaluate(button => {
        window.qaWorkbenchFixPointer = [];
        function watch(event) {
          window.qaWorkbenchFixPointer.push({ target: button.contains(event.target), trusted: event.isTrusted,
            button: event.button, x: event.clientX, y: event.clientY });
          if (window.qaWorkbenchFixPointer.length === 2) window.removeEventListener('pointerdown', watch, true);
        }
        window.addEventListener('pointerdown', watch, true);
      }, nativeFixTarget);
      await page.mouse.dblclick(fixPoint.x, fixPoint.y);
    });
    const presses = await page.evaluate(() => window.qaWorkbenchFixPointer);
    assert.equal(presses.length, 2);
    assert(presses.every(event => event.trusted && event.button === 0 && event.target &&
      Math.abs(event.x - fixPoint.x) <= 1 && Math.abs(event.y - fixPoint.y) <= 1),
      'pending feedback moved Send to Fix away from the second real click: ' + JSON.stringify(presses));
    assert(await page.evaluate(([button, point]) => button.isConnected &&
      button.contains(document.elementFromPoint(point.x, point.y)), [nativeFixTarget, fixPoint]),
      'original physical point no longer hits the authoritative pending action');
    await focused(page, a.fix);
    const original = await a.fix.elementHandle();
    assert.equal(await a.fix.getAttribute('aria-busy'), 'true');
    assert.equal(await a.fix.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(writes.length, 2, 'double-click or Enter sent a duplicate pending fix');
    assert.equal(await page.getByText(toolMessages.fixSuccess(a.node.title), { exact: true }).count(), 0);
    await first(409);
    await modalError(a, toolMessages.fixError(a.node.title));
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, original));
    assert(await a.dialog.isVisible());
    assert.equal(await page.getByText(privateFailure, { exact: true }).count(), 0);

    // Verify that a physical native operation tied to a running session cannot
    // announce, close, or resume the same modal's replacement runtime.
    const sameDialog = await a.dialog.elementHandle();
    await a.commandInput.fill('Unsubmitted independent Alpine command stays');
    const staleStop = await test.hold('main', a.node, 'tool/stop', null, () => stop.click());
    await a.input.fill('Unsent original process input');
    const ownedInput = await a.input.elementHandle();
    await test.restart('main', 'a', 'term_01000000-0000-4000-8000-000000000005', 'Alpine running replacement one');
    assert.equal(await a.input.inputValue(), '');
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, ownedInput));
    await a.input.fill('Current input during older Stop failure');
    const beforeRuntimeNotices = (await test.announcements()).length;
    await staleStop(409);
    assert(await a.dialog.isVisible());
    await focused(page, a.input);
    assert.equal(await a.input.inputValue(), 'Current input during older Stop failure');
    assert.equal(await a.dialog.getByText(toolMessages.stopError(a.node.title), { exact: true }).count(), 0);
    assert.equal((await test.announcements()).length, beforeRuntimeNotices);
    assert.equal(await stop.getAttribute('aria-busy'), null);

    const staleFix = await test.hold('main', a.node, 'append', fixBody(a.node), () => a.fix.click());
    await a.input.focus();
    await test.restart('main', 'a', 'term_01000000-0000-4000-8000-000000000006', 'Alpine running replacement two');
    assert.equal(await a.input.inputValue(), '');
    await focused(page, a.input);
    assert.equal(await a.commandInput.inputValue(), 'Unsubmitted independent Alpine command stays');
    assert.equal(await a.fix.getAttribute('aria-disabled'), null, 'old session wrongly owns the new session Fix lease');
    await a.input.fill('Current text while two runtime Fix requests resolve');
    const newerFix = await test.hold('main', a.node, 'append', fixBody(a.node), () => a.fix.click());
    await a.input.focus();
    await staleFix(200);
    assert(await sameDialog.evaluate(dialog => dialog.isConnected));
    await focused(page, a.input);
    assert.equal(await a.input.inputValue(), 'Current text while two runtime Fix requests resolve');
    assert.equal(await a.commandInput.inputValue(), 'Unsubmitted independent Alpine command stays');
    assert.equal((await test.announcements()).length, beforeRuntimeNotices);
    assert.equal(await a.fix.getAttribute('aria-busy'), 'true', 'old runtime released the current Fix owner');
    await newerFix(409);
    await modalError(a, toolMessages.fixError(a.node.title));
    await focused(page, a.input);

    const detached = await test.hold('main', a.node, 'append', fixBody(a.node), () => a.fix.click());
    await test.close(a);
    const b = await test.open('main', 'b');
    await b.input.fill('Focus and draft for current Beach window');
    const protectedInput = await b.input.elementHandle();
    const before = (await test.announcements()).filter(note => note.text === toolMessages.fixSuccess(a.node.title)).length;
    await detached(200);
    assert(await b.dialog.isVisible());
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, protectedInput));
    assert.equal(await b.input.inputValue(), 'Focus and draft for current Beach window');
    assert.equal((await test.announcements()).filter(note => note.text === toolMessages.fixSuccess(a.node.title)).length, before);
    await test.close(b);

    a = await test.open('main', 'a');
    const otherVisit = await test.hold('main', a.node, 'append', fixBody(a.node), () => a.fix.click());
    await test.close(a);
    await test.visit('shadow');
    const harbor = await test.open('shadow', 'a');
    assert.equal(harbor.node.id, a.node.id, 'fixture must deliberately reuse node ID across different tasks');
    await harbor.input.fill('Different graph same ID Harbor window');
    const harborInput = await harbor.input.elementHandle();
    await otherVisit(200);
    assert(await harbor.dialog.isVisible());
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, harborInput));
    assert.equal(await harbor.input.inputValue(), 'Different graph same ID Harbor window');
    assert.equal((await test.announcements()).filter(note => note.text === toolMessages.fixSuccess(a.node.title)).length, before);
    await test.close(harbor);

    await test.visit('main');
    a = await test.open('main', 'a');
    const actual = await test.hold('main', a.node, 'append', fixBody(a.node), async () => {
      await a.fix.focus();
      await page.keyboard.press('Enter');
    });
    await actual(200);
    await page.getByText(toolMessages.fixSuccess(a.node.title), { exact: true }).waitFor();
    await a.dialog.waitFor({ state: 'hidden' });
    await focused(page, a.opener);
    assert.deepEqual(writes.map(write => write.pathname),
      [aStopPath, aFixPath, aStopPath, aFixPath, aFixPath, aFixPath, aFixPath, aFixPath]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('Workbench Stop/Fix: actual keyboard 409 retains original Stop/running state, native duplicate guard, visible accessible modal-local errors, real same-dialog session restarts and switch node/same-ID task approvals never close newer session or window, explicit current accepted Fix closes only its opener and restores real focus.');
  } finally { await test.finish(); }
}
