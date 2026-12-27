import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const config = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };
const context = {
  en: { edit: 'Edit content', cancel: 'Cancel', save: 'Save revision', previous: 'Previous revision',
    next: 'Next revision', revisions: 'Revisions', decisionForm: 'Custom decision', decisionSubmit: 'Submit decision',
    errorRevision: 'Could not switch revision.', colon: ': ', code: (n, title) => 'Copy code block ' + n + ' in ' + title,
    copied: (n, title) => 'Copied code block ' + n + ' in ' + title },
  zh: { edit: '编辑内容', cancel: '取消', save: '保存为新版本', previous: '上一个版本',
    next: '下一个版本', revisions: '版本', decisionForm: '自定义决定', decisionSubmit: '提交决定',
    colon: '：', code: (n, title) => '复制' + title + '中的第 ' + n + ' 个代码块',
    copied: (n, title) => '已复制' + title + '中的第 ' + n + ' 个代码块' },
};
const nameFor = (lang, type, title) => lang[type] + lang.colon + title;
const articleBody = (title, version) => title + ' fixture body v' + version +
  '\n\n```txt\n' + title + ' code sample v' + version + '\n```';
const artifactNode = (id, title, pos, version, now) => ({
  id, title, type: 'artifact', nodeKind: 'artifact', position: pos, prompt: 'Blocked fixture artifact',
  status: 'completed', config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
  artifactEntity: { kind: 'document', content: articleBody(title, version), activeVersion: version,
    revisions: [1, 2].map(v => ({ id: id + '-fixture-rev-' + v, version: v, createdAt: now + v,
      editedBy: 'ai', content: articleBody(title, v) })) },
});
const decisionNode = (id, title, pos) => ({
  id, title, type: 'decision', nodeKind: 'decision', position: pos, prompt: 'Private fixture question',
  status: 'pending', config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
  decisionState: { question: 'Private fixture question', options: [], allowCustom: true },
});

async function fixture(browser, { url, projectRoot }, { locale = 'en-US', includeActions = false, firstVersion = 1 } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1480, height: 910 } });
  const initialSettings = await page.request.get(url + '/api/settings');
  assert(initialSettings.ok(), await initialSettings.text());
  const { settings } = await initialSettings.json();
  const now = Date.now();
  const project = { id: 'qa-artifact-project', name: 'QA isolated artifact project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 2,
    createdAt: now, updatedAt: now };
  const details = {
    a: { task: { id: 'qa-artifact-task-a', title: 'QA artifact visit A' }, nodes: [
      artifactNode('qa-shared-artifact-id', 'Alpine brief', { x: 100, y: 100 }, firstVersion, now),
      artifactNode('qa-beach-artifact-id', 'Beach brief', { x: 510, y: 100 }, 2, now),
      decisionNode('qa-first-decision-id', 'Alpine decision', { x: 100, y: 440 }),
      decisionNode('qa-second-decision-id', 'Beach decision', { x: 510, y: 440 }),
    ] },
    b: { task: { id: 'qa-artifact-task-b', title: 'QA artifact visit B' }, nodes: [
      artifactNode('qa-shared-artifact-id', 'Harbor brief', { x: 100, y: 100 }, 2, now),
    ] },
  };
  if (includeActions) {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWTsAAAAASUVORK5CYII=';
    const images = ['Alpine image', 'Beach image'].map((title, index) => ({
      ...artifactNode('qa-media-fixture-' + index, title, { x: 100 + index * 410, y: 510 }, 1, now),
      artifactEntity: { kind: 'image', fileName: 'isolated-image-' + index + '.png', assetUrl: png,
        mimeType: 'image/png', activeVersion: 1, revisions: [] },
    }));
    const tool = {
      id: 'qa-shared-fixture-tool', title: 'Alpine database', type: 'tool', nodeKind: 'tool',
      position: { x: 100, y: 100 }, prompt: 'Never start this database', status: 'running', config,
      userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      toolConfig: { toolKind: 'database' }, toolSnapshot: { status: 'running', startedAt: now },
    };
    details.a.nodes.splice(1, 3, { ...tool, position: { x: 510, y: 100 } }, ...images);
    details.b.nodes.push({ ...tool, title: 'Harbor database', position: { x: 510, y: 100 } });
  }
  for (const [index, detail] of Object.values(details).entries()) {
    Object.assign(detail.task, { projectId: project.id, status: 'idle', archived: false, pinned: false, nodeCount: detail.nodes.length,
      hasGraph: true, model: '', createdAt: now + index, updatedAt: now + index });
    detail.project = project;
    detail.messages = [];
    detail.chatRevision = 0;
    detail.runs = {};
    detail.graph = { id: detail.task.id + '-graph', taskId: detail.task.id, title: detail.task.title,
      rootGoal: 'Never dispatch a fixture', repoPath: projectRoot, status: 'idle',
      nodes: detail.nodes, edges: [], createdAt: now, updatedAt: now };
  }
  const sockets = new Map();
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
    sockets.set(socket, null);
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'subscribe') sockets.set(socket, message.taskId);
    });
    socket.onClose(() => sockets.delete(socket));
  });
  const publish = (detail, node) => {
    const patch = JSON.stringify({ type: 'graph.patched', taskId: detail.task.id,
      graphId: detail.graph.id, timestamp: Date.now(), upsertNodes: [node] });
    for (const [socket, taskId] of sockets) if (taskId === detail.task.id) socket.send(patch);
  };
  await page.addInitScript(() => {
    window.qaArtifactDecoded = 0;
    window.qaArtifactClipboard = [];
    window.qaArtifactSaveSuccess = 0;
    window.qaArtifactSuccessSnapshots = [];
    window.qaArtifactConfirmFailures = 0;
    window.qaCanvasActionAnnouncements = [];
    const observed = new WeakSet();
    new MutationObserver(records => {
      for (const { addedNodes } of records) for (const node of addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const item of [node, ...node.querySelectorAll('span')]) {
          if (!(item instanceof HTMLSpanElement) || observed.has(item)) continue;
          if (item.textContent === 'Saved new revision') {
            observed.add(item);
            window.qaArtifactSaveSuccess++;
            const card = document.querySelector('[data-testid="rf__node-qa-shared-artifact-id"]');
            window.qaArtifactSuccessSnapshots.push({ content: card?.textContent ?? '', editing: Boolean(card?.querySelector('textarea')) });
          } else if (/^Could not confirm the saved revision:/.test(item.textContent ?? '')) {
            observed.add(item);
            window.qaArtifactConfirmFailures++;
          } else if (/^(Could not fork node|Could not stop tool|Fork created|Stop requested):/.test(item.textContent ?? '')) {
            observed.add(item);
            window.qaCanvasActionAnnouncements.push({ role: item.getAttribute('role'), text: item.textContent });
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(text) { window.qaArtifactClipboard.push(text); },
    } });
    const nativeJson = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const data = nativeJson.apply(this, args);
      if (/\/(?:artifact-(?:content|revision)|fork|tool\/stop)$/.test(this.url)) {
        void data.then(() => setTimeout(() => { window.qaArtifactDecoded++; }, 0), () => {});
      }
      return data;
    };
  });
  const writes = [], unexpected = [], errors = [], holds = new Set();
  let next;
  page.on('pageerror', error => errors.push(error.message));
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const req = route.request(), method = req.method(), pathname = new URL(req.url()).pathname;
    if (method === 'GET') {
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: Object.values(details).map(value => value.task) } });
      const detail = Object.values(details).find(value => pathname === '/api/tasks/' + value.task.id);
      if (detail) return route.fulfill({ json: detail });
      if (Object.values(details).some(value => pathname.startsWith('/api/tasks/' + value.task.id + '/'))) {
        return route.fulfill({ json: { messages: [], revision: 0 } });
      }
      return route.continue();
    }
    const body = req.postDataJSON();
    const seen = { pathname, method, body };
    writes.push(seen);
    if (method === 'POST' && /^\/api\/tasks\/qa-artifact-task-a\/nodes\/qa-(first|second)-decision-id\/decision$/.test(pathname)) {
      return route.fulfill({ status: 409, json: { error: 'Blocked synthetic decision; no runtime dispatch' } });
    }
    if (!next || method !== next.method || pathname !== next.pathname) {
      unexpected.push(seen);
      return route.fulfill({ status: 409, json: { error: 'All unplanned artifact writes and runtime actions are blocked' } });
    }
    const phase = next;
    next = undefined;
    phase.arrived.resolve(seen);
    const result = await phase.release.promise;
    holds.delete(phase);
    if (result.status !== 200) return route.fulfill({ status: result.status, json: { error: 'Synthetic artifact operation rejected' } });
    const node = phase.node;
    if (pathname.endsWith('/tool/stop')) return route.fulfill({ json: { ok: true } });
    if (pathname.endsWith('/fork')) {
      const fork = { ...structuredClone(node), id: 'qa-inert-fork-return', title: 'Synthetic accepted fork',
        position: { x: 570, y: 270 } };
      phase.detail.nodes.push(fork);
      if (result.websocket !== false) publish(phase.detail, fork);
      return route.fulfill({ json: { node: fork } });
    }
    if (result.nodeOverride !== undefined) return route.fulfill({ json: { node: result.nodeOverride } });
    const entity = node.artifactEntity;
    if (method === 'PATCH') {
      const version = Math.max(...entity.revisions.map(rev => rev.version)) + 1;
      entity.activeVersion = version;
      entity.content = body.content;
      entity.revisions.push({ id: node.id + '-new-fixture-' + version, version, content: body.content,
        editedBy: 'user', createdAt: Date.now() });
    } else {
      entity.activeVersion = body.version;
      entity.content = entity.revisions.find(rev => rev.version === body.version).content;
    }
    if (result.websocket !== false) publish(phase.detail, node);
    return route.fulfill({ json: { node } });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const sidebar = page.locator('#workbench-sidebar');
  const open = async key => {
    const detail = details[key];
    const taskRow = btn(sidebar, detail.task.title);
    if (!(await taskRow.isVisible())) await btn(sidebar, project.name).click();
    await taskRow.click();
    await page.waitForFunction(() => document.querySelector('[data-testid^="rf__node-qa-"]') !== null);
    await page.getByText(detail.nodes[0].title, { exact: true }).waitFor();
    await paint(page);
  };
  const card = node => page.getByTestId('rf__node-' + node.id);
  const pathFor = (key, node, suffix) => '/api/tasks/' + details[key].task.id + '/nodes/' + node.id + '/' + suffix;
  const stage = (key, node, suffix, method) => {
    assert(!next);
    const phase = { detail: details[key], node, pathname: pathFor(key, node, suffix), method,
      arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    next = phase;
    holds.add(phase);
    return phase;
  };
  const act = async (key, node, suffix, method, expected, action) => {
    const before = await page.evaluate(() => window.qaArtifactDecoded);
    const phase = stage(key, node, suffix, method);
    const response = page.waitForResponse(res => new URL(res.url()).pathname === phase.pathname && res.request().method() === method);
    void response.catch(() => {});
    await action();
    assert.deepEqual(await Promise.race([phase.arrived.promise, response.then(() => { throw Error('Mutation escaped held fixture'); })]),
      { pathname: phase.pathname, method, body: expected });
    return async (status, websocket = true, nodeOverride) => {
      phase.release.resolve({ status, websocket, nodeOverride });
      assert.equal((await response).status(), status);
      await page.waitForFunction(seen => window.qaArtifactDecoded > seen, before);
      await paint(page);
    };
  };
  const waitSocket = async key => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if ([...sockets.values()].includes(details[key].task.id)) return;
      await paint(page);
    }
    assert.fail('Real browser did not subscribe to active fixture graph');
  };
  await open('a');
  return { page, details, card, open, pathFor, act, writes, unexpected, errors, waitSocket,
    sendGraphNode(key, node) { publish(details[key], node); },
    async close() {
      for (const phase of holds) phase.release.resolve({ status: 409 });
      await page.close();
    },
  };
}

function documentControls(test, node, lang, legacy = false) {
  const local = test.card(node);
  const find = key => btn(local, legacy ? lang[key] : nameFor(lang, key, node.title));
  const edit = find('edit'), save = find('save'), cancel = find('cancel');
  return {
    local, edit, save, cancel, previous: find('previous'), next: find('next'),
    content: legacy ? local.getByRole('textbox') : local.getByRole('textbox', {
      name: (lang === context.zh ? '内容：' : 'Content: ') + node.title, exact: true,
    }),
    async open() { await edit.click(); await this.content.waitFor(); await focused(test.page, this.content); },
  };
}

export async function exerciseArtifactDecisionTargets(browser, options, { legacy = false, locale = 'en-US' } = {}) {
  const test = await fixture(browser, options, { locale });
  const { page, details, card, writes } = test;
  const lang = locale === 'zh-CN' ? context.zh : context.en;
  try {
    const [alpine, beach, d1, d2] = details.a.nodes;
    for (const article of [alpine, beach]) {
      const ui = documentControls(test, article, lang, legacy);
      for (const [key, trigger] of [['edit', ui.edit], ['previous', ui.previous], ['next', ui.next]]) {
        const expected = legacy ? lang[key] : nameFor(lang, key, article.title);
        assert((await trigger.ariaSnapshot()).includes('button "' + expected + '"'));
        assert.equal(await trigger.getAttribute('data-tooltip-content'), lang[key]);
      }
      if (!legacy) assert.equal(await ui.local.getByRole('group', {
        name: nameFor(lang, 'revisions', article.title), exact: true,
      }).count(), 1);
    }
    let index = 0;
    for (const node of [d1, d2]) {
      const local = card(node);
      const answer = index === 0 ? 'sepia' : 'cerulean';
      const formName = nameFor(lang, 'decisionForm', node.title);
      const submitName = legacy ? lang.decisionSubmit : nameFor(lang, 'decisionSubmit', node.title);
      const form = legacy ? local : local.getByRole('form', { name: formName, exact: true });
      const textbox = legacy ? form.getByRole('textbox') : form.getByRole('textbox', { name: formName, exact: true });
      const submit = btn(form, submitName);
      const shot = await submit.ariaSnapshot();
      assert(shot.includes('button "' + submitName + '"'));
      assert(!shot.includes(answer) && !shot.includes(node.id) && !shot.includes(node.decisionState.question));
      assert.equal(await submit.getAttribute('data-tooltip-content'), lang.decisionSubmit);
      await textbox.fill(answer);
      const path = test.pathFor('a', node, 'decision');
      const res = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path);
      if (index++ === 0) await textbox.press('Enter'); else await submit.click();
      assert.equal((await res).status(), 409);
      assert.deepEqual(writes.at(-1), { method: 'POST', pathname: path, body: { customAnswer: answer } });
    }

    const article = beach;
    const prefix = locale === 'zh-CN' ? '复制' : 'Copy';
    const copy = btn(card(article), legacy ? 'Copy code block 1' : lang.code(1, article.title));
    const first = btn(card(alpine), legacy ? 'Copy code block 1' : lang.code(1, alpine.title));
    for (const [item, button] of [[alpine, first], [beach, copy]]) {
      const expected = legacy ? 'Copy code block 1' : lang.code(1, item.title);
      assert((await button.ariaSnapshot()).includes('button "' + expected + '"'));
      assert.equal((await button.innerText()).trim(), prefix);
    }
    const original = await copy.elementHandle();
    await copy.click();
    await page.waitForFunction(() => window.qaArtifactClipboard.length === 1);
    assert.deepEqual(await page.evaluate(() => window.qaArtifactClipboard), ['Beach brief code sample v2']);
    const copied = btn(card(article), legacy ? 'Copied code block 1' : lang.copied(1, article.title));
    await focused(page, copied);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, original));
    assert((await first.ariaSnapshot()).includes('button "' + (legacy ? 'Copy code block 1' : lang.code(1, alpine.title)) + '"'));
    assert.equal(writes.length, 2);
    assert.deepEqual(test.unexpected, []);
    assert.deepEqual(test.errors, []);
    console.log(legacy ? 'Old exact Chromium: duplicate Artifact Edit, revisions, code copy, and Decision action names all reproduced; precise decision routes and only synthetic Beach code copied.'
      : 'Artifact cards and decisions ' + locale + ': exact titled controls/groups, two decision route/body targets, short labels, only synthetic Beach code copied with exact focus.');
  } finally { await test.close(); }
}

export async function exerciseArtifactRevisions(browser, options, { legacy = false } = {}) {
  const test = await fixture(browser, options);
  const { page, details, writes } = test;
  const lang = context.en;
  try {
    const [alpine, beach] = details.a.nodes;
    const a = documentControls(test, alpine, lang, legacy), b = documentControls(test, beach, lang, legacy);
    const prose = (ui, node, version) => ui.local.getByText(articleBody(node.title, version).split('\n')[0], { exact: true });
    await prose(a, alpine, 1).waitFor();
    await prose(b, beach, 2).waitFor();
    assert.equal(await a.previous.isDisabled(), !legacy);
    assert.equal(await a.next.isEnabled(), true);
    assert.equal(await b.previous.isEnabled(), true);
    assert.equal(await b.next.isDisabled(), !legacy);
    assert.equal(await a.previous.getAttribute('aria-keyshortcuts'), null);
    assert.equal(await b.next.getAttribute('aria-keyshortcuts'), null);
    if (legacy) {
      await a.previous.click();
      await b.next.click();
    } else {
      // A disabled pointer target may be hit but must not dispatch or acquire focus.
      for (const boundary of [a.previous, b.next]) {
        const box = await boundary.boundingBox();
        assert(box);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        assert(!(await boundary.evaluate(node => node === document.activeElement)));
      }
    }
    await paint(page);
    assert.deepEqual(writes, []);
    await test.waitSocket('a');
    const request = (node, version, trigger, keyboard = true) => test.act('a', node, 'artifact-revision', 'POST', { version },
      keyboard ? async () => { await trigger.focus(); await page.keyboard.press('Enter'); } : () => trigger.click());
    const fail = await request(alpine, 2, a.next);
    const oldControl = await a.next.elementHandle();
    if (!legacy) {
      await focused(page, a.next);
      assert.equal(await a.next.getAttribute('aria-disabled'), 'true');
      await page.keyboard.press('Space');
      assert.equal(writes.length, 1);
    }
    await fail(503);
    if (legacy) {
      assert(test.errors.some(message => message.includes('Synthetic artifact operation rejected')));
      assert.equal(await page.getByText(lang.errorRevision, { exact: true }).count(), 0);
      assert(await prose(a, alpine, 1).isVisible());
      console.log('Old exact Chromium: both revision boundaries are enabled but never dispatch, and a real Next 503 raises an unhandled rejection with no user feedback.');
      return;
    }
    await page.getByText(lang.errorRevision, { exact: true }).waitFor();
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, oldControl));
    assert.equal(writes.length, 1);
    assert(await prose(a, alpine, 1).isVisible());
    assert(await prose(b, beach, 2).isVisible());

    const successful = await request(alpine, 2, a.next, false);
    await successful(200); // Normal production server broadcasts scoped graph.patched before its HTTP ack.
    await prose(a, alpine, 2).waitFor();
    await focused(page, a.previous);
    assert((await hitSamples(a.previous)).center);
    assert(await a.next.isDisabled());

    const backward = await request(beach, 1, b.previous);
    await a.edit.focus();
    await focused(page, a.edit);
    await backward(200, false); // HTTP-first path: authoritative scoped read may reconcile, never a second mutation.
    await prose(b, beach, 1).waitFor();
    await focused(page, a.edit);
    assert(await b.previous.isDisabled());
    assert(await b.next.isEnabled());

    const detached = await request(alpine, 1, a.previous);
    await test.open('b');
    await test.waitSocket('b');
    const [harbor] = details.b.nodes;
    assert.equal(harbor.id, alpine.id, 'test must deliberately reuse the node identity across visits');
    const current = documentControls(test, harbor, lang);
    await prose(current, harbor, 2).waitFor();
    await current.edit.focus();
    await focused(page, current.edit);
    await detached(200, false);
    assert(await prose(current, harbor, 2).isVisible());
    await focused(page, current.edit);
    assert.equal(await current.local.getByRole('alert').count(), 0);
    assert.deepEqual(writes.map(({ pathname, method, body }) => [pathname, method, body]), [
      [test.pathFor('a', alpine, 'artifact-revision'), 'POST', { version: 2 }],
      [test.pathFor('a', alpine, 'artifact-revision'), 'POST', { version: 2 }],
      [test.pathFor('a', beach, 'artifact-revision'), 'POST', { version: 1 }],
      [test.pathFor('a', alpine, 'artifact-revision'), 'POST', { version: 1 }],
    ]);
    assert.deepEqual(test.unexpected, []);
    assert.deepEqual(test.errors, []);
    console.log('Artifact revisions: native directional boundaries, exact held scope/no duplicate, 503 feedback keeps content/focus, explicit retry and WS/HTTP acknowledgement reconcile, owned focus hand-off only.');
  } finally { await test.close(); }
}

export async function exerciseArtifactEditorOwnership(browser, options, { legacy = false } = {}) {
  const test = await fixture(browser, options);
  const { page, details, writes } = test;
  const lang = context.en;
  try {
    const [alpine] = details.a.nodes;
    const [harbor] = details.b.nodes;
    const a = documentControls(test, alpine, lang, legacy);
    await a.open();
    await a.cancel.click();
    await a.content.waitFor({ state: 'hidden' });
    if (legacy) {
      assert(await page.evaluate(() => document.activeElement === document.body), 'old exact did not lose Cancel focus');
      await page.keyboard.press('Tab');
      await focused(page, btn(a.local, 'Copy code block 1'));
    } else {
      await focused(page, a.edit);
      assert((await hitSamples(a.edit)).center);
    }
    assert.deepEqual(writes, []);
    const save = (key, node, ui, value) => test.act(key, node, 'artifact-content', 'PATCH', { content: value }, () => ui.save.click());
    await test.waitSocket('a');

    await a.open();
    await a.content.fill('Earlier same-open submitted artifact');
    const first = await save('a', alpine, a, 'Earlier same-open submitted artifact');
    await a.content.fill('Newer same-open draft never auto-submitted');
    const firstField = await a.content.elementHandle();
    await focused(page, a.content);
    await first(200);
    if (legacy) {
      await a.content.waitFor({ state: 'hidden' });
      await a.local.getByText('Earlier same-open submitted artifact', { exact: true }).waitFor();
    } else {
      assert(await page.evaluate(node => node.isConnected && document.activeElement === node, firstField));
      assert.equal(await a.content.inputValue(), 'Newer same-open draft never auto-submitted');
      assert.equal(writes.length, 1);
      assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 0, 'older save announced current newer draft as saved');
      await a.cancel.click();
      await focused(page, a.edit);
    }

    await a.open();
    await a.content.fill('Earlier submission then cancel');
    const reopened = await save('a', alpine, a, 'Earlier submission then cancel');
    await a.cancel.click();
    await a.content.waitFor({ state: 'hidden' });
    if (!legacy) await focused(page, a.edit);
    await a.open();
    await a.content.fill('Newer reopened draft');
    const replacementField = await a.content.elementHandle();
    if (!legacy) assert.equal(await a.save.getAttribute('aria-disabled'), 'true');
    await reopened(200);
    if (legacy) {
      await a.content.waitFor({ state: 'hidden' });
      await a.local.getByText('Earlier submission then cancel', { exact: true }).waitFor();
      assert.equal(writes.length, 2);
      console.log('Old exact Chromium: Artifact Cancel resets to BODY then Tab Copy; first asynchronous save closed both edited-since-submit and canceled/reopened editors with later drafts lost.');
      return;
    }
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, replacementField));
    assert.equal(await a.content.inputValue(), 'Newer reopened draft');
    assert.equal(writes.length, 2);
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 0, 'canceled saving occurrence emitted newer success feedback');
    const intentional = await save('a', alpine, a, 'Newer reopened draft');
    await intentional(200);
    await a.content.waitFor({ state: 'hidden' });
    await a.local.getByText('Newer reopened draft', { exact: true }).waitFor();
    await focused(page, a.edit);
    await page.waitForFunction(() => window.qaArtifactSaveSuccess === 1);

    await a.open();
    await a.content.fill('Retained draft after explicit save failure');
    const rejected = await save('a', alpine, a, 'Retained draft after explicit save failure');
    await a.content.focus();
    await rejected(503);
    await page.getByText('Could not save revision: ' + alpine.title, { exact: true }).waitFor();
    await focused(page, a.content);
    assert.equal(await a.content.inputValue(), 'Retained draft after explicit save failure');
    assert.equal(writes.length, 4);
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 1);
    const explicitRetry = await save('a', alpine, a, 'Retained draft after explicit save failure');
    await explicitRetry(200);
    await a.content.waitFor({ state: 'hidden' });
    await focused(page, a.edit);
    await page.waitForFunction(() => window.qaArtifactSaveSuccess === 2);

    await a.open();
    await a.content.fill('Old task artifact pending');
    const detached = await save('a', alpine, a, 'Old task artifact pending');
    await test.open('b');
    await test.waitSocket('b');
    const b = documentControls(test, harbor, lang);
    await b.open();
    await b.content.fill('New task draft untouched by old acknowledgement');
    const bField = await b.content.elementHandle();
    await detached(200);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, bField));
    assert.equal(await b.content.inputValue(), 'New task draft untouched by old acknowledgement');
    assert.equal(writes.length, 6);
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 2, 'old task result emitted success in a different task visit');
    assert.equal(await page.getByText('Old task artifact pending', { exact: true }).count(), 0);
    await b.cancel.click();
    await focused(page, b.edit);
    assert.deepEqual(writes.map(entry => [entry.pathname, entry.body.content]), [
      ['Earlier same-open submitted artifact'], ['Earlier submission then cancel'], ['Newer reopened draft'],
      ['Retained draft after explicit save failure'], ['Retained draft after explicit save failure'], ['Old task artifact pending'],
    ].map(([value]) => [test.pathFor('a', alpine, 'artifact-content'), value]));
    assert.deepEqual(test.unexpected, []);
    assert.deepEqual(test.errors, []);
    console.log('Artifact editor: Cancel restores matching Edit; old saves cannot close newer/reopened/different-task drafts or write them automatically, real retry only, error retains exact text and focus.');
  } finally { await test.close(); }
}

export async function exerciseArtifactCanvasActionFeedback(browser, options, { legacy = false } = {}) {
  const test = await fixture(browser, options, { includeActions: true });
  const { page, details, writes, card } = test;
  const downloads = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  try {
    const [manuscript, tool, alpineMedia, beachMedia] = details.a.nodes;
    for (const image of [alpineMedia, beachMedia]) {
      const local = card(image);
      const name = legacy ? 'Download image' : 'Download image: ' + image.title;
      const link = local.getByRole('link', { name, exact: true });
      await link.waitFor();
      assert((await link.ariaSnapshot()).includes('link "' + name + '"'));
      assert.equal(await link.getAttribute('data-tooltip-content'), 'Download image');
      assert.equal(await link.getAttribute('download'), image.artifactEntity.fileName);
      assert.equal(await link.getAttribute('href'), image.artifactEntity.assetUrl);
      await link.focus();
      await focused(page, link);
    }
    assert.deepEqual(downloads, []);
    const variant = [
      { node: manuscript, suffix: 'fork', body: {}, short: 'Fork', name: 'Fork: ' + manuscript.title,
        error: 'Could not fork node: ' + manuscript.title, success: 'Fork created: ' + manuscript.title },
      { node: tool, suffix: 'tool/stop', body: null, short: 'Stop tool', name: 'Stop tool: ' + tool.title,
        error: 'Could not stop tool: ' + tool.title, success: 'Stop requested: ' + tool.title },
    ];
    await test.waitSocket('a');
    for (const action of variant) {
      const local = card(action.node);
      const trigger = btn(local, action.name);
      await local.hover();
      assert.equal(await trigger.getAttribute('data-tooltip-content'), action.short);
      const start = async (pointer = false) => test.act('a', action.node, action.suffix, 'POST', action.body, pointer
        ? () => trigger.click() : async () => { await trigger.focus(); await page.keyboard.press('Enter'); });
      const count = writes.length;
      const fail = await start();
      if (legacy) {
        await fail(503);
        assert(test.errors.some(message => message.includes('Synthetic artifact operation rejected')));
        assert.equal(await local.getByText(action.error, { exact: true }).count(), 0);
        continue;
      }
      await focused(page, trigger);
      const witness = await trigger.elementHandle();
      assert.equal(await trigger.getAttribute('aria-busy'), 'true');
      assert.equal(await trigger.getAttribute('aria-disabled'), 'true');
      assert.equal(await page.getByText(action.success, { exact: true }).count(), 0);
      await page.keyboard.press('Space');
      await paint(page);
      assert.equal(writes.length, count + 1, 'in-flight guard sent duplicate operation');
      await fail(503);
      await page.getByRole('alert').filter({ hasText: action.error }).waitFor();
      assert(await page.evaluate(node => node.isConnected && document.activeElement === node, witness));
      assert.equal(await page.getByText(action.success, { exact: true }).count(), 0);
      assert.equal(writes.length, count + 1);
      const retry = await start(true);
      assert.equal(await page.getByText(action.success, { exact: true }).count(), 0);
      await retry(200);
      await page.getByRole('status').filter({ hasText: action.success }).waitFor();
      await focused(page, trigger);
      assert.equal(writes.length, count + 2);
    }
    if (!legacy) {
      const contextTarget = card(manuscript);
      await contextTarget.click({ button: 'right', position: { x: 33, y: 22 } });
      const menu = page.getByRole('menu', { name: 'Actions: ' + manuscript.title, exact: true });
      await menu.waitFor();
      const beforeMenuError = await page.evaluate(() => window.qaCanvasActionAnnouncements.length);
      const menuFailure = await test.act('a', manuscript, 'fork', 'POST', {},
        () => menu.getByRole('menuitem', { name: 'Fork', exact: true }).click());
      await menu.waitFor({ state: 'hidden' });
      await focused(page, contextTarget);
      await menuFailure(503);
      await page.waitForFunction(length => window.qaCanvasActionAnnouncements.length === length + 1, beforeMenuError);
      assert.deepEqual(await page.evaluate(() => window.qaCanvasActionAnnouncements.at(-1)),
        { role: 'alert', text: 'Could not fork node: ' + manuscript.title });
      await focused(page, contextTarget);
      // The actual context click also selected the node, opening its inspector over other cards.
      const inspector = page.getByRole('region', { name: 'Node details', exact: true });
      await btn(inspector, 'Close node details').click();
      await inspector.waitFor({ state: 'hidden' });

      const lateStopA = btn(card(tool), 'Stop tool: ' + tool.title);
      await card(tool).hover();
      const detached = await test.act('a', tool, 'tool/stop', 'POST', null, () => lateStopA.click());
      await test.open('b');
      const other = details.b.nodes.find(node => node.nodeKind === 'tool');
      assert.equal(other.id, tool.id, 'test must deliberately reuse the tool identity across visits');
      const otherAction = btn(card(other), 'Stop tool: ' + other.title);
      await card(other).hover();
      await otherAction.focus();
      await focused(page, otherAction);
      const beforeDetached = await page.evaluate(() => window.qaCanvasActionAnnouncements.length);
      await detached(503);
      await focused(page, otherAction);
      assert.equal(await page.evaluate(() => window.qaCanvasActionAnnouncements.length), beforeDetached,
        'a previous visit emitted Stop feedback into the current same-ID tool');
      assert.deepEqual(writes.map(({ method, pathname, body }) => [method, pathname, body]), [
        ['POST', test.pathFor('a', manuscript, 'fork'), {}], ['POST', test.pathFor('a', manuscript, 'fork'), {}],
        ['POST', test.pathFor('a', tool, 'tool/stop'), null], ['POST', test.pathFor('a', tool, 'tool/stop'), null],
        ['POST', test.pathFor('a', manuscript, 'fork'), {}], ['POST', test.pathFor('a', tool, 'tool/stop'), null],
      ]);
      assert.deepEqual(test.errors, []);
    }
    assert.deepEqual(downloads, []);
    assert.deepEqual(test.unexpected, []);
    console.log(legacy ? 'Old exact Chromium: two native downloads have the same name; real failed Fork/Stop generated unhandled page errors without owned failure feedback.'
      : 'Canvas Fork/Stop: keyboard, toolbar and native Context Menu routes scoped; honest owned 503/ack/focus, no stale Stop feedback across same-ID task visits; named image links keep native attrs and are never invoked.');
  } finally { await test.close(); }
}

function appendFixtureRevision(node, content, editor = 'user') {
  const next = structuredClone(node);
  const version = Math.max(...next.artifactEntity.revisions.map(revision => revision.version)) + 1;
  next.artifactEntity.content = content;
  next.artifactEntity.activeVersion = version;
  next.artifactEntity.revisions.push({ id: next.id + '-independent-fixture-' + version,
    createdAt: Date.now() + version, editedBy: editor, version, content });
  return next;
}

export async function exerciseArtifactHttpAcknowledgement(browser, options, { legacy = false } = {}) {
  const test = await fixture(browser, options, { firstVersion: 2 });
  const { page, details, writes } = test;
  const lang = context.en;
  try {
    const [alpine] = details.a.nodes;
    const [harbor] = details.b.nodes;
    let ui = documentControls(test, alpine, lang);
    const oldPrefix = structuredClone(alpine);
    const save = value => test.act('a', alpine, 'artifact-content', 'PATCH', { content: value }, () => ui.save.click());
    await test.waitSocket('a');
    await ui.open();
    assert.equal(await ui.content.inputValue(), articleBody(alpine.title, 2));
    const submit = 'HTTP-only accepted revision v3';
    await ui.content.fill(submit);
    const first = await save(submit);
    await first(200, false);
    await page.waitForFunction(() => window.qaArtifactSuccessSnapshots.length === 1);
    await ui.content.waitFor({ state: 'hidden' });
    const atSuccess = await page.evaluate(() => window.qaArtifactSuccessSnapshots[0]);
    if (legacy) {
      assert(!atSuccess.content.includes(submit) && atSuccess.content.includes('Alpine brief fixture body v2'));
      assert(await ui.local.getByText('Alpine brief fixture body v2', { exact: true }).isVisible());
      await ui.open();
      assert.equal(await ui.content.inputValue(), articleBody(alpine.title, 2));
      assert.equal(alpine.artifactEntity.activeVersion, 3, 'synthetic backend must have actually persisted and returned v3');
      assert.equal(writes.length, 1);
      console.log('Old exact Chromium: real Artifact PATCH persisted and returned exact v3 without WS; at actual success the card still displayed v2, and reopening edited obsolete text.');
      return;
    }
    assert(atSuccess.content.includes(submit) && !atSuccess.editing, 'the visible success preceded the confirmed revision body');
    await ui.local.getByText(submit, { exact: true }).waitFor();
    await focused(page, ui.edit);
    await ui.open();
    assert.equal(await ui.content.inputValue(), submit);
    await ui.cancel.click();

    // Establish that the delayed graph event was received, not simply absent, by
    // changing a distinct public node field while its artifact ledger is stale.
    const priorTitle = alpine.title;
    alpine.title = 'Alpine document from delayed event';
    test.sendGraphNode('a', { ...oldPrefix, title: alpine.title });
    await ui.local.getByText(alpine.title, { exact: true }).waitFor();
    assert.equal(await ui.local.getByText(priorTitle, { exact: true }).count(), 0);
    assert(await ui.local.getByText(submit, { exact: true }).isVisible());
    ui = documentControls(test, alpine, lang);
    await ui.open();
    assert.equal(await ui.content.inputValue(), submit, 'an older ledger prefix regressed the next edit');
    await ui.cancel.click();

    // An equal full ledger, by contrast, can intentionally select an older revision.
    alpine.artifactEntity.activeVersion = 1;
    alpine.artifactEntity.content = alpine.artifactEntity.revisions[0].content;
    test.sendGraphNode('a', structuredClone(alpine));
    await ui.local.getByText('Alpine brief fixture body v1', { exact: true }).waitFor();

    await ui.open();
    await ui.content.fill('Saved while editor was explicitly reopened');
    const reopened = await save('Saved while editor was explicitly reopened');
    await ui.cancel.click();
    await ui.open();
    await ui.content.fill('Unsubmitted replacement stays owned');
    const replacement = await ui.content.elementHandle();
    await reopened(200, false);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, replacement));
    assert.equal(await ui.content.inputValue(), 'Unsubmitted replacement stays owned');
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 1);
    await ui.cancel.click();
    await ui.local.getByText('Saved while editor was explicitly reopened', { exact: true }).waitFor();

    await ui.open();
    const invalidBody = 'Attempt whose malformed acknowledgement must not close';
    await ui.content.fill(invalidBody);
    const malformed = await save(invalidBody);
    await focused(page, ui.save);
    await malformed(200, false, appendFixtureRevision(alpine, 'Wrong HTTP artifact content'));
    await page.waitForFunction(() => window.qaArtifactConfirmFailures === 1);
    await focused(page, ui.save);
    assert.equal(await ui.content.inputValue(), invalidBody);
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 1);
    assert.equal(await ui.local.getByText('Wrong HTTP artifact content', { exact: true }).count(), 0);

    await ui.content.fill('Earlier valid acknowledgement from replaced timeline');
    const stale = await save('Earlier valid acknowledgement from replaced timeline');
    const olderResponse = appendFixtureRevision(alpine, 'Earlier valid acknowledgement from replaced timeline');
    const newer = appendFixtureRevision(appendFixtureRevision(alpine, 'External independent revision'), 'Higher authoritative artifact content');
    alpine.artifactEntity = newer.artifactEntity;
    alpine.title = 'Alpine document from higher authority';
    test.sendGraphNode('a', structuredClone(alpine));
    await ui.local.getByText(alpine.title, { exact: true }).waitFor();
    ui = documentControls(test, alpine, lang);
    await stale(200, false, olderResponse);
    await page.waitForFunction(() => window.qaArtifactConfirmFailures === 2);
    assert.equal(await ui.content.inputValue(), 'Earlier valid acknowledgement from replaced timeline');
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 1);
    await ui.cancel.click();
    await ui.local.getByText('Higher authoritative artifact content', { exact: true }).waitFor();

    await ui.open();
    await ui.content.fill('Old same-ID task HTTP-only artifact');
    const oldTask = await save('Old same-ID task HTTP-only artifact');
    await test.open('b');
    await test.waitSocket('b');
    assert.equal(harbor.id, alpine.id);
    const b = documentControls(test, harbor, lang);
    await b.open();
    await b.content.fill('Harbor draft remains private and unsubmitted');
    const current = await b.content.elementHandle();
    await oldTask(200, false);
    assert(await page.evaluate(node => node.isConnected && document.activeElement === node, current));
    assert.equal(await b.content.inputValue(), 'Harbor draft remains private and unsubmitted');
    assert.equal(await page.evaluate(() => window.qaArtifactSaveSuccess), 1);
    await b.cancel.click();
    await b.local.getByText('Harbor brief fixture body v2', { exact: true }).waitFor();
    assert.deepEqual(writes.map(write => [write.pathname, write.method, write.body.content]), [
      submit, 'Saved while editor was explicitly reopened', invalidBody,
      'Earlier valid acknowledgement from replaced timeline', 'Old same-ID task HTTP-only artifact',
    ].map(value => [test.pathFor('a', alpine, 'artifact-content'), 'PATCH', value]));
    assert.deepEqual(test.unexpected, []);
    assert.deepEqual(test.errors, []);
    console.log('Artifact HTTP acknowledgement: verified revision visible/reopened at success without WS, older WS prefix cannot regress while equal ledger can intentionally select; malformed/newer authority/reopened and same-ID task preserve exact scope.');
  } finally { await test.close(); }
}
