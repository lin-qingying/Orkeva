import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const taskId = key => 'qa-decision-visit-' + key;
const nodeId = 'qa-shared-decision-visit-id';
const endpoint = key => '/api/tasks/' + taskId(key) + '/nodes/' + nodeId + '/decision';
const privateError = 'Synthetic error text should not escape the Decision action';
const prefixes = {
  en: { colon: ': ', form: 'Custom decision', submit: 'Submit decision', recorded: 'Decision recorded', failed: 'Could not record decision' },
  zh: { colon: '：', form: '自定义决定', submit: '提交决定', recorded: '已记录决定', failed: '无法记录决定' },
};

async function fixture(browser, { url, projectRoot }, locale) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1310, height: 840 } });
  const settingsResponse = await page.request.get(url + '/api/settings');
  assert(settingsResponse.ok(), await settingsResponse.text());
  const { settings } = await settingsResponse.json();
  const now = Date.now();
  const project = { id: 'qa-decision-visit-project', name: 'QA isolated decision project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2,
    createdAt: now, updatedAt: now };
  const details = Object.fromEntries(['alpha', 'beta'].map((key, index) => {
    const display = key[0].toUpperCase() + key.slice(1);
    const task = { id: taskId(key), title: 'Decision fixture task ' + display, projectId: project.id,
      status: 'idle', archived: false, pinned: false, model: '', nodeCount: 1, hasGraph: true, createdAt: now + index, updatedAt: now + index };
    const node = {
      id: nodeId, title: display + ' decision card', type: 'decision', nodeKind: 'decision',
      position: { x: 100, y: 100 }, prompt: 'Never execute a fixture', status: 'pending',
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      decisionState: { question: 'What synthetic color do you want?', allowCustom: true,
        options: [{ id: 'qa-amber', label: 'Amber option', recommended: true, description: 'Warm fixture only' },
          { id: 'qa-cobalt', label: 'Cobalt option', description: 'Cool fixture only' }] },
    };
    return [key, { node, task, project, messages: [], chatRevision: 0, runs: {}, graph: {
      id: 'qa-graph-decision-' + key, taskId: task.id, title: task.title, repoPath: projectRoot, rootGoal: 'Never dispatch',
      status: 'idle', nodes: [node], edges: [], createdAt: now, updatedAt: now,
    } }];
  }));
  await page.addInitScript(() => {
    window.qaDecisionBodies = 0;
    window.qaDecisionNodeTrace = [];
    document.addEventListener('focusout', event => {
      const card = event.target instanceof Element ? event.target.closest('.react-flow__node') : null;
      if (card) window.qaDecisionNodeTrace.push({ event: 'focusout', label: event.target.getAttribute('aria-label'),
        visibility: card.style.visibility, time: performance.now() });
    }, true);
    new MutationObserver(records => {
      for (const record of records) {
        if (record.target instanceof HTMLElement && record.target.matches('.react-flow__node') && record.attributeName === 'style') {
          window.qaDecisionNodeTrace.push({ event: 'node-style', before: record.oldValue,
            after: record.target.getAttribute('style'), time: performance.now() });
        }
      }
    }).observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['style'] });
    window.qaDecisionAnnouncements = [];
    const observed = new WeakSet();
    new MutationObserver(records => {
      for (const { addedNodes } of records) for (const node of addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const element of [node, ...node.querySelectorAll('span,p')]) {
          if (observed.has(element) || !/^(Decision recorded|Could not record decision|Could not submit decision|Synthetic error text|已确认|已记录|无法确认|未能记录|无法记录)/.test(element.textContent ?? '')
            || !['SPAN', 'P'].includes(element.tagName)) continue;
          observed.add(element);
          window.qaDecisionAnnouncements.push({ text: element.textContent, role: element.getAttribute('role') });
        }
      }
    }).observe(document, { childList: true, subtree: true });
    const json = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const parsed = json.apply(this, args);
      if (this.url.endsWith('/decision')) {
        void parsed.then(() => setTimeout(() => { window.qaDecisionBodies++; }, 0), () => {});
      }
      return parsed;
    };
  });
  const sockets = new Map();
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
    sockets.set(socket, null);
    socket.onMessage(value => {
      const message = JSON.parse(String(value));
      if (message.type === 'subscribe') sockets.set(socket, message.taskId);
    });
    socket.onClose(() => sockets.delete(socket));
  });
  const publish = detail => {
    const serialized = JSON.stringify({ type: 'graph.patched', taskId: detail.task.id, graphId: detail.graph.id,
      timestamp: Date.now(), upsertNodes: [detail.node] });
    for (const [socket, task] of sockets) if (task === detail.task.id) socket.send(serialized);
  };
  const writes = [], unexpected = [], errors = [], holds = new Set();
  page.on('pageerror', error => errors.push(error.message));
  let next;
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), method = req.method(), pathname = new URL(req.url()).pathname;
    if (method === 'GET') {
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, canvas: { ...settings.canvas, showMiniMap: true },
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: Object.values(details).map(item => item.task) } });
      const detail = Object.values(details).find(item => pathname === '/api/tasks/' + item.task.id);
      if (detail) return route.fulfill({ json: detail });
      if (pathname.startsWith('/api/tasks/qa-decision-visit-')) return route.fulfill({ json: { messages: [], revision: 0 } });
      return route.continue();
    }
    const entry = { pathname, method, body: req.postDataJSON() };
    writes.push(entry);
    if (method !== 'POST' || !next || pathname !== endpoint(next.key)) {
      unexpected.push(entry);
      return route.fulfill({ status: 409, json: { error: 'Never perform workflow actions in Decision QA' } });
    }
    const hold = next;
    next = undefined;
    hold.arrived.resolve(entry);
    const result = await hold.release.promise;
    holds.delete(hold);
    if (result.status !== 200) return route.fulfill({ status: result.status, json: { error: privateError } });
    const detail = details[hold.key];
    const choice = entry.body;
    detail.node.decisionState = { ...detail.node.decisionState, customAnswer: choice.customAnswer,
      selectedOptionId: choice.selectedOptionId, decidedAt: Date.now() };
    detail.node.status = 'completed';
    if (result.websocket !== false) publish(detail);
    return route.fulfill({ json: { node: detail.node } });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const sidebar = page.locator('#workbench-sidebar');
  const lang = locale === 'zh-CN' ? prefixes.zh : prefixes.en;
  const card = page.getByTestId('rf__node-' + nodeId);
  const controls = key => {
    const title = details[key].node.title;
    const name = titleSuffix => titleSuffix + lang.colon + title;
    const form = card.getByRole('form', { name: name(lang.form), exact: true });
    return { card, title, name, form, input: form.getByRole('textbox', { name: name(lang.form), exact: true }),
      submit: button(form, name(lang.submit)), amber: card.getByRole('button', { name: /^Amber option\b/ }),
      cobalt: card.getByRole('button', { name: /^Cobalt option\b/ }) };
  };
  return { page, details, controls, lang, writes, unexpected, errors,
    reviseQuestion(key, question) {
      const detail = details[key];
      detail.node.decisionState = { ...detail.node.decisionState, question };
      publish(detail);
    },
    async open(key) {
      const entry = button(sidebar, details[key].task.title);
      if (!(await entry.isVisible())) await button(sidebar, project.name).click();
      await entry.click();
      const ui = controls(key);
      await ui.input.waitFor();
      for (let attempt = 0; attempt < 120 && ![...sockets.values()].includes(details[key].task.id); attempt++) await paint(page);
      assert([...sockets.values()].includes(details[key].task.id), 'actual browser did not subscribe to current mock graph');
      return ui;
    },
    async hold(key, expected, invoke) {
      assert(!next);
      const before = await page.evaluate(() => window.qaDecisionBodies);
      const held = { key, arrived: Promise.withResolvers(), release: Promise.withResolvers() };
      holds.add(held);
      next = held;
      const response = page.waitForResponse(res => new URL(res.url()).pathname === endpoint(key) && res.request().method() === 'POST');
      void response.catch(() => {});
      await invoke();
      assert.deepEqual(await Promise.race([held.arrived.promise, response.then(() => { throw Error('Action escaped test hold'); })]),
        { pathname: endpoint(key), method: 'POST', body: expected });
      return async (status, websocket = true) => {
        held.release.resolve({ status, websocket });
        assert.equal((await response).status(), status);
        await page.waitForFunction(count => window.qaDecisionBodies > count, before);
        await paint(page);
      };
    },
    readAnnouncements: () => page.evaluate(() => window.qaDecisionAnnouncements.slice()),
    async close() {
      for (const hold of holds) hold.release.resolve({ status: 503 });
      await page.close();
    },
  };
}

export async function exerciseDecisionVisitIsolation(browser, options, { legacy = false } = {}) {
  const test = await fixture(browser, options, 'en-US');
  const { page, details, writes, unexpected, errors } = test;
  try {
    let beta = await test.open('beta');
    await beta.input.fill('Beta old accepted choice');
    const oldSubmit = await beta.submit.elementHandle();
    const success = await test.hold('beta', { customAnswer: 'Beta old accepted choice' }, async () => {
      await beta.submit.focus();
      await page.keyboard.press('Enter');
    });
    if (legacy) {
      assert(await page.evaluate(node => node.disabled && document.activeElement === document.body, oldSubmit),
        'old native disabling did not reproduce loss of the focused Submit');
    } else {
      assert(await page.evaluate(node => node.isConnected && document.activeElement === node, oldSubmit));
      assert.equal(await beta.submit.getAttribute('aria-disabled'), 'true');
      assert.equal(await beta.submit.getAttribute('aria-busy'), 'true');
    }
    let alpha = await test.open('alpha');
    await alpha.input.fill('Alpha new local draft');
    const alphaField = await alpha.input.elementHandle();
    await focused(page, alpha.input);
    await success(200);
    assert.equal(details.beta.node.decisionState.customAnswer, 'Beta old accepted choice');
    assert.equal(details.alpha.node.decisionState.customAnswer, undefined);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, alphaField));
    assert.equal(await alpha.input.inputValue(), 'Alpha new local draft');

    if (legacy) await page.getByText('Decision recorded', { exact: true }).waitFor();
    else assert.deepEqual(await test.readAnnouncements(), []);
    beta = await test.open('beta');
    await beta.input.fill('Beta later rejected choice');
    const reject = await test.hold('beta', { customAnswer: 'Beta later rejected choice' }, () => beta.input.press('Enter'));
    if (!legacy) await focused(page, beta.input);
    alpha = await test.open('alpha');
    await alpha.input.fill('Alpha draft through late failure');
    const secondAlpha = await alpha.input.elementHandle();
    await reject(503);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, secondAlpha));
    assert.equal(await alpha.input.inputValue(), 'Alpha draft through late failure');
    if (legacy) {
      await page.getByText(privateError, { exact: true }).waitFor();
    } else {
      assert.deepEqual(await test.readAnnouncements(), []);
      assert.equal(await page.getByText(privateError, { exact: true }).count(), 0);
      assert.equal(await alpha.amber.getAttribute('aria-pressed'), 'false');
      assert.equal(await alpha.cobalt.getAttribute('aria-pressed'), 'false');
    }
    assert.deepEqual(writes, [
      { pathname: endpoint('beta'), method: 'POST', body: { customAnswer: 'Beta old accepted choice' } },
      { pathname: endpoint('beta'), method: 'POST', body: { customAnswer: 'Beta later rejected choice' } },
    ]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(legacy ? 'Old exact Chromium: pending Decision Submit drops to BODY; late Beta acceptance leaks generic success and late Beta rejection leaks raw error into Alpha with same node ID.'
      : 'Decision task visit: late actual Beta success/error only touched its synthetic backend route, and neither altered nor announced into the live same-node-ID Alpha draft and native focus.');
  } finally { await test.close(); }
}

async function composeWithoutDecision(test, input) {
  const { page, writes } = test;
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const key of ['Enter', 'Escape']) {
      await input.fill('Draft choice ');
      await input.press('End');
      const before = writes.length;
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await input.inputValue(), 'Draft choice 中');
      await page.keyboard.press(key);
      await paint(page);
      assert.equal(writes.length, before, 'a native IME candidate key submitted a decision');
      await focused(page, input);
      assert((await input.inputValue()).startsWith('Draft choice '));
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
  } finally { await cdp.detach(); }
}

export async function exerciseDecisionCurrentVisit(browser, options, { locale = 'en-US' } = {}) {
  const test = await fixture(browser, options, locale);
  const { page, lang, writes, unexpected, errors } = test;
  try {
    const ui = await test.open('alpha');
    const notice = ui.name(lang.recorded), error = ui.name(lang.failed);
    const success = page.getByRole('status').filter({ hasText: notice });
    const failure = page.getByRole('alert').filter({ hasText: error });
    const presets = ui.card.getByRole('group', {
      name: ui.name(locale === 'zh-CN' ? '决定选项' : 'Decision options'), exact: true,
    });
    await presets.waitFor();
    assert.equal(await presets.getByRole('button').count(), 2);
    assert((await ui.amber.ariaSnapshot()).includes('button "Amber option"'));
    assert((await ui.cobalt.ariaSnapshot()).includes('button "Cobalt option"'));
    assert(await ui.amber.getAttribute('aria-describedby'));
    assert.equal(await ui.amber.getAttribute('aria-pressed'), 'false');
    assert.equal(await ui.cobalt.getAttribute('aria-pressed'), 'false');
    assert.equal(await ui.submit.getAttribute('data-tooltip-content'), lang.submit);
    await composeWithoutDecision(test, ui.input);
    assert.deepEqual(writes, []);

    await ui.input.fill('Sepia choice');
    await page.keyboard.press('Tab');
    await focused(page, ui.submit);
    await page.keyboard.press('Shift+Tab');
    await focused(page, ui.input);
    const rejected = await test.hold('alpha', { customAnswer: 'Sepia choice' }, () => ui.input.press('Enter'));
    await focused(page, ui.input);
    assert.equal(await ui.submit.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Enter');
    const point = await ui.submit.boundingBox();
    assert(point && (await hitSamples(ui.submit)).center);
    await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
    await paint(page);
    assert.equal(writes.length, 1);
    await ui.input.focus();
    await focused(page, ui.input);
    await rejected(503);
    await failure.waitFor();
    await focused(page, ui.input);
    assert.equal(await ui.input.inputValue(), 'Sepia choice');
    assert.equal(await page.getByText(privateError, { exact: true }).count(), 0);
    assert.equal(await success.count(), 0);
    assert.equal(await ui.submit.getAttribute('aria-busy'), null);

    const earlier = await test.hold('alpha', { customAnswer: 'Sepia choice' }, async () => {
      await ui.submit.focus();
      await page.keyboard.down('Enter');
    });
    await focused(page, ui.submit);
    const submitElement = await ui.submit.elementHandle();
    await page.keyboard.down('Enter'); // Real native repeated second key-down while the first is held.
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
    await paint(page);
    assert.equal(writes.length, 2);
    await earlier(200);
    await success.waitFor();
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, submitElement));
    assert.equal(await ui.input.inputValue(), 'Sepia choice');
    assert.equal(await ui.submit.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Enter');
    await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
    await ui.input.fill('   Sepia choice  ');
    await ui.input.press('Enter');
    await paint(page);
    assert.equal(writes.length, 2, 'same normalized stored custom choice was recorded again');

    const amber = await test.hold('alpha', { selectedOptionId: 'qa-amber' }, async () => {
      await ui.amber.focus();
      await page.keyboard.press('Space');
    });
    await focused(page, ui.amber);
    assert.equal(await ui.amber.getAttribute('aria-pressed'), 'false', 'presets were announced as accepted before authority');
    assert.equal(await ui.amber.getAttribute('aria-disabled'), 'true');
    assert.equal(await presets.getAttribute('aria-busy'), 'true');
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(writes.length, 3);
    const amberElement = await ui.amber.elementHandle();
    await page.evaluate(() => { window.qaDecisionNodeTrace.length = 0; });
    await amber(200, false); // Server acknowledges before any graph WS event.
    await page.waitForFunction(node => node.getAttribute('aria-pressed') === 'true', await ui.amber.elementHandle());
    await focused(page, ui.amber);
    assert(await page.evaluate(element => element.isConnected && document.activeElement === element, amberElement),
      'HTTP-first decision must preserve the very same native focused button');
    const amberTrace = await page.evaluate(() => window.qaDecisionNodeTrace.slice());
    assert(!amberTrace.some(entry => entry.event === 'node-style' && /visibility:\s*hidden/.test(entry.before + entry.after)),
      'an already measured node was hidden again during the HTTP-first decision: ' + JSON.stringify(amberTrace));
    assert.equal(await presets.getAttribute('aria-busy'), null);
    assert.equal(await ui.amber.getAttribute('aria-disabled'), 'true');
    assert.equal(await ui.cobalt.getAttribute('aria-pressed'), 'false');
    assert((await ui.amber.ariaSnapshot()).includes('[pressed]'));
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(writes.length, 3, 'accepted preset re-submitted instead of being read-only for that choice');

    const cobalt = await test.hold('alpha', { selectedOptionId: 'qa-cobalt' }, () => ui.cobalt.click());
    await page.evaluate(() => { window.qaDecisionNodeTrace.length = 0; });
    await cobalt(200);
    await page.waitForFunction(node => node.getAttribute('aria-pressed') === 'true', await ui.cobalt.elementHandle());
    await focused(page, ui.cobalt);
    const cobaltTrace = await page.evaluate(() => window.qaDecisionNodeTrace.slice());
    assert(!cobaltTrace.some(entry => entry.event === 'node-style' && /visibility:\s*hidden/.test(entry.before + entry.after)),
      'an already measured node was hidden again during the WS-first decision: ' + JSON.stringify(cobaltTrace));
    assert.equal(await ui.amber.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(writes.map(entry => [entry.pathname, entry.body]), [
      [endpoint('alpha'), { customAnswer: 'Sepia choice' }],
      [endpoint('alpha'), { customAnswer: 'Sepia choice' }],
      [endpoint('alpha'), { selectedOptionId: 'qa-amber' }],
      [endpoint('alpha'), { selectedOptionId: 'qa-cobalt' }],
    ]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);

    // The minimap rect is derived from React Flow's internal measured node
    // dimensions, not just a CSS box. A real WS content resize must update
    // that measurement without hiding/replacing/focusing away from the card.
    const mini = page.locator('.react-flow__minimap-node');
    await mini.waitFor();
    const waitMeasured = async (mode, before) => {
      await page.waitForFunction(({ mode, before, nodeId }) => {
        const card = document.querySelector('[data-testid="rf__node-' + nodeId + '"]');
        const rect = document.querySelector('.react-flow__minimap-node');
        const height = Number(rect?.getAttribute('height'));
        return !!card && card.offsetHeight > 0 && height > 0 && Math.abs(height - card.offsetHeight) <= 2 &&
          (mode === 'same' || (mode === 'grow' ? height > before + 20 : height < before - 20));
      }, { mode, before, nodeId });
      return Number(await mini.getAttribute('height'));
    };
    const originalHeight = await waitMeasured('same', 0);
    const question = 'Synthetic expanded decision content '.repeat(30);
    const focusedCobalt = await ui.cobalt.elementHandle();
    await page.evaluate(() => { window.qaDecisionNodeTrace.length = 0; });
    test.reviseQuestion('alpha', question);
    await ui.card.getByText(question.trim(), { exact: true }).waitFor();
    const grownHeight = await waitMeasured('grow', originalHeight);
    assert(await page.evaluate(element => element.isConnected && document.activeElement === element, focusedCobalt),
      'ResizeObserver content update must preserve the same focused decision card control');
    const resizeTrace = await page.evaluate(() => window.qaDecisionNodeTrace.slice());
    assert(!resizeTrace.some(entry => entry.event === 'node-style' && /visibility:\s*hidden/.test(entry.before + entry.after)),
      'same logical card went hidden on actual content resize: ' + JSON.stringify(resizeTrace));
    await test.open('beta'); // the same node ID belongs to a different graph visit.
    await waitMeasured('shrink', grownHeight);
    assert.equal(writes.length, 4, 'measurement-only synthetic graph events dispatched actions');
    console.log('Decision measurement ' + locale + ': actual minimap height ' + originalHeight + '→' + grownHeight +
      '→' + Number(await mini.getAttribute('height')) + ', same focus on content growth, same-ID new graph remeasured');
    console.log('Decision ' + locale + ': scoped real IME/Tab, pending native input/button focus and repeat/pointer guard, exact safe failure and retry, WS/HTTP-first selected preset AX, and only deliberate distinct choices submit.');
  } finally { await test.close(); }
}
