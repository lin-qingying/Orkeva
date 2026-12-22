import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function expandedProperty(cdp, panelId) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId, selector: 'button[aria-controls=' + JSON.stringify(panelId) + ']',
  });
  assert(nodeId > 0, 'could not resolve the native disclosure trigger');
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  const axButton = nodes.find(node => !node.ignored && node.role?.value === 'button');
  assert(axButton, 'native trigger is not a real AX button');
  return axButton.properties?.find(prop => prop.name === 'expanded')?.value?.value;
}

export async function exerciseConversationDisclosure(browser, { url, projectRoot }, { legacy = false, locale = 'en-US' } = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1260, height: 880 } });
  const writes = [], errors = [], sockets = new Map(), panelIds = new Set();
  const zh = locale === 'zh-CN';
  page.on('pageerror', error => errors.push(error.message));
  let cdp;
  try {
    const settingsResponse = await page.request.get(url + '/api/settings');
    assert(settingsResponse.ok(), await settingsResponse.text());
    const { settings } = await settingsResponse.json();
    const now = Date.now();
    const project = { id: 'disclosure-project', name: 'QA chat disclosure project', repoPath: projectRoot,
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [],
      createdAt: now, updatedAt: now };
    const task = { id: 'disclosure-task', title: 'QA chat disclosure task', projectId: project.id, status: 'idle',
      archived: false, pinned: false, model: '', nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now };
    const base = { taskId: task.id, attachments: [], toolSteps: [], actionCards: [] };
    const reasoning = 'Synthetic explanatory detail';
    const toolPreview = 'Synthetic completed tool result';
    const orchestration = 'Synthetic orchestration details';
    const nestedPreview = 'Synthetic nested tool detail';
    const action = (title, n) => [{ id: 'synthetic-wave-' + n, title, detail: '', kind: 'graph_planned',
      targetNodeIds: [], targetEdgeIds: [] }];
    const tool = (label, argsSummary, preview, status = 'ok') => ({
      callId: 'synthetic-same-id', tool: label, argsSummary, status, preview, timestamp: now,
    });
    const messages = [
      { ...base, id: 'seed-user', role: 'user', eventKind: 'message', content: 'Synthetic question', createdAt: now },
      { ...base, id: 'seed-reply', role: 'assistant', eventKind: 'message', content: 'Synthetic visible reply',
        thinking: reasoning, createdAt: now + 1,
        toolSteps: [tool('fixture-trace', 'completed step', toolPreview), {
          ...tool('fixture-status-only', 'no details yet', undefined, 'running'), callId: 'status-only-id',
        }],
      },
      { ...base, id: 'seed-orchestration', role: 'assistant', eventKind: 'orchestration', content: orchestration,
        createdAt: now + 2, actionCards: action('Fixture orchestration', 1),
        // A reused step ID in a different message must not collide with another panel.
        toolSteps: [tool('fixture-nested-trace', 'nested step', nestedPreview)],
      },
      { ...base, id: 'seed-empty-orchestration', role: 'assistant', eventKind: 'orchestration', content: ' ',
        createdAt: now + 3, actionCards: action('Fixture status-only orchestration', 2) },
    ];
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        writes.push([request.method(), pathname]);
        return route.fulfill({ status: 409, json: { error: 'Synthetic fixture rejects all writes' } });
      }
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph: null, messages, chatRevision: 3, runs: {} } });
      if (pathname === '/api/tasks/' + task.id + '/messages') return route.fulfill({ json: { messages, revision: 3 } });
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
      sockets.set(socket, null);
      socket.onClose(() => sockets.delete(socket));
      socket.onMessage(raw => {
        const request = JSON.parse(String(raw));
        if (request.type === 'subscribe') sockets.set(socket, request.taskId);
      });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const taskRow = button(sidebar, task.title);
    if (!(await taskRow.isVisible())) await button(sidebar, project.name).click();
    await taskRow.click();
    await page.getByText('Synthetic visible reply', { exact: true }).waitFor();
    cdp = await page.context().newCDPSession(page);
    const read = trigger => trigger.getAttribute('aria-controls');
    const check = async (trigger, expected, panelId) => {
      assert.equal(await trigger.getAttribute('aria-expanded'), String(expected));
      assert.equal(await read(trigger), panelId);
      const resolved = await trigger.evaluate((element, id) => {
        const nodes = [...element.ownerDocument.querySelectorAll('[id]')].filter(node => node.id === id);
        return { count: nodes.length, hidden: nodes[0]?.hidden };
      }, panelId);
      assert.deepEqual(resolved, { count: 1, hidden: !expected });
      assert.equal(await expandedProperty(cdp, panelId), expected);
    };
    const register = async trigger => {
      const id = await read(trigger);
      assert(id && !panelIds.has(id), 'disclosure has a missing or duplicate panel id');
      panelIds.add(id);
      return id;
    };
    const trace = async (trigger, text, usePointer = false) => {
      const detail = page.getByText(text, { exact: true });
      await trigger.waitFor();
      let id;
      if (legacy) {
        assert.equal(await read(trigger), null);
        assert.equal(await trigger.getAttribute('aria-expanded'), null);
      } else {
        id = await register(trigger);
        await check(trigger, false, id);
      }
      assert.equal(await detail.count(), 0, 'collapsed detail should not mount');
      if (usePointer) await trigger.click();
      else {
        await trigger.focus();
        await page.keyboard.press('Enter');
      }
      await detail.waitFor();
      await focused(page, trigger);
      if (legacy) {
        assert.equal(await trigger.getAttribute('aria-expanded'), null);
        assert(!(await trigger.ariaSnapshot()).includes('[expanded]'));
      } else {
        await check(trigger, true, id);
      }
      return async () => {
        await trigger.focus();
        await page.keyboard.press('Space');
        await detail.waitFor({ state: 'detached' });
        await focused(page, trigger);
        if (id) await check(trigger, false, id);
      };
    };
    const closeReasoning = await trace(button(page, zh ? '思考过程' : 'Reasoning'), reasoning);
    await closeReasoning();
    const closeTool = await trace(button(page, /^fixture-trace completed step/), toolPreview, true);
    await closeTool();
    const closeOrchestration = await trace(button(page, 'Fixture orchestration'), orchestration);
    const closeNested = await trace(button(page, /^fixture-nested-trace nested step/), nestedPreview);
    await closeNested();
    await closeOrchestration();

    if (legacy) {
      assert.equal(await button(page, /^fixture-status-only no details/).count(), 1);
      assert.equal(await button(page, 'Fixture status-only orchestration').count(), 1);
    } else {
      assert.equal(await button(page, /^fixture-status-only no details/).count(), 0);
      assert.equal(await button(page, 'Fixture status-only orchestration').count(), 0);
      await page.getByText('fixture-status-only', { exact: true }).waitFor();
      await page.getByText('Fixture status-only orchestration', { exact: true }).waitFor();

      // Streaming keeps its initial open state, accepts updates while closed,
      // and does not expose a button until a tool detail exists.
      for (let i = 0; i < 40 && ![...sockets.values()].includes(task.id); ++i) await page.waitForTimeout(25);
      const socket = [...sockets].find(([, id]) => id === task.id)?.[0];
      assert(socket, 'the real chat has not subscribed to its task');
      const delta = event => socket.send(JSON.stringify({ type: 'chat.delta', taskId: task.id,
        messageId: 'synthetic-live-reply', timestamp: Date.now(), delta: '', ...event }));
      delta({ kind: 'thinking', delta: 'Synthetic streamed explanation' });
      delta({ toolStep: tool('fixture-live-tool', 'stream step', undefined, 'running') });
      const live = button(page, zh ? '正在思考…' : 'Thinking…');
      await live.waitFor();
      await page.getByText('Synthetic streamed explanation', { exact: true }).waitFor();
      const liveId = await register(live);
      await check(live, true, liveId);
      assert.equal(await button(page, /^fixture-live-tool stream step/).count(), 0);
      await live.focus();
      await page.keyboard.press('Space');
      await check(live, false, liveId);
      delta({ kind: 'thinking', delta: ' with next token' });
      delta({ toolStep: tool('fixture-live-tool', 'stream step', 'Synthetic streaming tool detail') });
      await button(page, /^fixture-live-tool stream step/).waitFor();
      assert.equal(await page.getByText('Synthetic streamed explanation with next token', { exact: true }).count(), 0);
      await page.keyboard.down('Enter');
      try { await page.keyboard.down('Enter'); } finally { await page.keyboard.up('Enter'); }
      await page.getByText('Synthetic streamed explanation with next token', { exact: true }).waitFor();
      await check(live, true, liveId);
      await focused(page, live);
    }
    await paint(page);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log(legacy
      ? 'Old Chromium: real chat content toggled but reasoning, trace and orchestration exposed no AX expansion state.'
      : 'Chat disclosure: native Enter, Space and click; exact AX expansion, stable panel IDs, retained focus, empty statuses and real streamed updates; zero write requests.');
  } finally {
    await cdp?.detach().catch(() => {});
    await page.close();
  }
}
