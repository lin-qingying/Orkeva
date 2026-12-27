import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function disclosureAX(cdp, panelId) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId, selector: 'button[aria-controls=' + JSON.stringify(panelId) + ']',
  });
  assert(nodeId > 0, 'could not resolve the native disclosure trigger');
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  const axButton = nodes.find(node => !node.ignored && node.role?.value === 'button');
  assert(axButton, 'native trigger is not a real AX button');
  return axButton;
}

export async function exerciseConversationDisclosure(browser, { url, projectRoot }, { legacy = false, locale = 'en-US' } = {}) {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 880 }, hasTouch: zh });
  const status = zh ? { running: '运行中', recordedRunning: '最后记录时仍在运行', ok: '成功', error: '失败' } : { running: 'Running', recordedRunning: 'Last recorded as running', ok: 'Succeeded', error: 'Failed' };
  const writes = [], errors = [], sockets = new Map(), panelIds = new Set(), activityReads = [];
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
    const chatTurnId = 'a'.repeat(32);
    const activity = { taskId: task.id, taskCreatedAt: task.createdAt, epoch: 'b'.repeat(32), revision: 1,
      turn: { chatTurnId, phase: 'running' }, endedTurnId: null };
    const base = { taskId: task.id, attachments: [], toolSteps: [], actionCards: [] };
    const reasoning = 'Synthetic explanatory detail';
    const toolPreview = 'Synthetic completed tool result';
    const orchestration = 'Synthetic orchestration details';
    const nestedPreview = 'Synthetic nested tool detail';
    const failedPreview = 'Synthetic failure result';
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
        }, { ...tool('fixture-failed-trace', 'only inert data', failedPreview, 'error'), callId: 'failed-id', durationMs: 19 }],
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
      if (pathname === '/api/tasks/' + task.id + '/messages/activity') {
        activityReads.push(request.method());
        // The original unscoped stream is a legitimate preview, but an old
        // server without the activity endpoint cannot authorize Stop.
        if (activityReads.length === 1) return route.fulfill({ status: 404, json: { error: 'Synthetic read unavailable' } });
        return route.fulfill({ json: { chatActivity: activity } });
      }
      if (pathname === '/api/providers') return route.fulfill({ json: { providers: [] } });
      if (pathname === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (pathname === '/api/catalog/status') return route.fulfill({ json: { status: { modelCount: 0, lastSyncAt: 0 } } });
      return route.fulfill({ status: 404, json: { error: 'Synthetic read unavailable' } });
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
    if (zh) {
      const collapse = button(sidebar, '收起侧边栏');
      if (await collapse.isVisible()) await collapse.tap();
    }
    await page.getByText('Synthetic visible reply', { exact: true }).waitFor();
    cdp = await page.context().newCDPSession(page);
    const read = trigger => trigger.getAttribute('aria-controls');
    const check = async (trigger, expected, panelId, expectedName) => {
      assert.equal(await trigger.getAttribute('aria-expanded'), String(expected));
      assert.equal(await read(trigger), panelId);
      const resolved = await trigger.evaluate((element, id) => {
        const nodes = [...element.ownerDocument.querySelectorAll('[id]')].filter(node => node.id === id);
        return { count: nodes.length, hidden: nodes[0]?.hidden };
      }, panelId);
      assert.deepEqual(resolved, { count: 1, hidden: !expected });
      const ax = await disclosureAX(cdp, panelId);
      assert.equal(ax.properties?.find(prop => prop.name === 'expanded')?.value?.value, expected);
      if (expectedName) assert.equal(ax.name?.value, expectedName, 'AX tool trace must include its exact localized status');
    };
    const register = async trigger => {
      const id = await read(trigger);
      assert(id && !panelIds.has(id), 'disclosure has a missing or duplicate panel id');
      panelIds.add(id);
      return id;
    };
    const trace = async (trigger, text, usePointer = false, expectedName) => {
      const detail = page.getByText(text, { exact: true });
      await trigger.waitFor();
      let id;
      if (legacy) {
        assert.equal(await read(trigger), null);
        assert.equal(await trigger.getAttribute('aria-expanded'), null);
      } else {
        id = await register(trigger);
        await check(trigger, false, id, expectedName);
      }
      assert.equal(await detail.count(), 0, 'collapsed detail should not mount');
      if (usePointer) {
        if (zh) await trigger.tap(); else await trigger.click();
      }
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
        await check(trigger, true, id, expectedName);
      }
      return async () => {
        await trigger.focus();
        await page.keyboard.press('Space');
        await detail.waitFor({ state: 'detached' });
        await focused(page, trigger);
        if (id) await check(trigger, false, id, expectedName);
      };
    };
    const closeReasoning = await trace(button(page, zh ? '思考过程' : 'Reasoning'), reasoning);
    await closeReasoning();
    // The trace controls expose the tool name, arguments, status and duration
    // as one name, whether their panel is expanded or collapsed.
    const closeFailed = await trace(button(page, /^fixture-failed-trace only inert data/), failedPreview, true,
      'fixture-failed-trace only inert data ' + status.error + ' 19ms');
    await closeFailed();
    const closeTool = await trace(button(page, /^fixture-trace completed step/), toolPreview, true,
      'fixture-trace completed step ' + status.ok);
    await closeTool();
    const closeOrchestration = await trace(button(page, 'Fixture orchestration'), orchestration);
    const closeNested = await trace(button(page, /^fixture-nested-trace nested step/), nestedPreview, false,
      'fixture-nested-trace nested step ' + status.ok);
    await closeNested();
    await closeOrchestration();

    if (legacy) {
      assert.equal(await button(page, /^fixture-status-only no details/).count(), 1);
      assert.equal(await button(page, 'Fixture status-only orchestration').count(), 1);
    } else {
      assert.equal(await button(page, /^fixture-status-only no details/).count(), 0);
      assert.equal(await button(page, 'Fixture status-only orchestration').count(), 0);
      const assertStaticStatus = async (toolName, label) => {
        const summary = page.getByText(toolName, { exact: true }).locator('..');
        await summary.waitFor();
        const snapshot = await summary.ariaSnapshot();
        assert(snapshot.includes(label), 'Non-interactive tool status must be readable: ' + snapshot);
        assert.equal(await summary.getByRole('button').count(), 0);
        assert.equal(await summary.locator('[aria-live], [role=status], [role=alert]').count(), 0);
        assert.equal(await summary.locator('svg.animate-spin').count(), label === status.running ? 1 : 0);
      };
      await assertStaticStatus('fixture-status-only', status.recordedRunning);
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
      await assertStaticStatus('fixture-live-tool', status.running);
      await live.focus();
      await page.keyboard.press('Space');
      await check(live, false, liveId);
      delta({ kind: 'thinking', delta: ' with next token' });
      delta({ toolStep: tool('fixture-live-tool', 'stream step', 'Synthetic streaming tool detail', 'error') });
      const liveTool = button(page, /^fixture-live-tool stream step/);
      await liveTool.waitFor();
      const liveToolId = await register(liveTool);
      await check(liveTool, false, liveToolId, 'fixture-live-tool stream step ' + status.error);
      assert.equal(await page.getByText('Synthetic streamed explanation with next token', { exact: true }).count(), 0);
      await page.keyboard.down('Enter');
      try { await page.keyboard.down('Enter'); } finally { await page.keyboard.up('Enter'); }
      await page.getByText('Synthetic streamed explanation with next token', { exact: true }).waitFor();
      await check(live, true, liveId);
      await focused(page, live);
      // Keep all original disclosure/keyboard assertions using real legacy
      // unscoped preview data. That preview must not be an abort capability.
      await page.getByRole('alert').filter({ hasText: zh ? '无法确认当前生成状态。' : 'Could not verify the current generation.' }).waitFor();
      const stop = button(page, zh ? '停止生成' : 'Stop generating');
      assert.equal(await stop.count(), 0, 'legacy unscoped preview authorized Stop');
      assert.deepEqual(activityReads, ['GET'], 'one legacy stream should only obtain one read-only confirmation');
      await button(page, zh ? '重试确认生成状态' : 'Retry generation status').click();
      await stop.waitFor();
      assert(await stop.isEnabled());
      assert.deepEqual(activityReads, ['GET', 'GET'], 'explicit generation retry must only read exact activity');
      delta({ kind: 'thinking', delta: ' ignored unscoped text' });
      delta({ kind: 'thinking', delta: ' scoped token', chatTurnId, taskCreatedAt: task.createdAt, chatActivity: activity });
      await page.getByText('Synthetic streamed explanation with next token scoped token', { exact: true }).waitFor();
      assert.equal(await page.getByText(/ignored unscoped text/).count(), 0, 'unscoped delta displaced confirmed scoped stream');
      assert.deepEqual(activityReads, ['GET', 'GET']);
      assert.equal(await stop.count(), 1);
    }
    await paint(page);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log(legacy
      ? 'Old Chromium: real chat content toggled but reasoning, trace and orchestration exposed no AX expansion state.'
      : 'Chat disclosure: native Enter, Space and click; exact AX expansion, stable panel IDs, retained focus, localized tool status names, static status-only rows and real streamed updates; zero write requests.');
  } finally {
    await cdp?.detach().catch(() => {});
    await page.close();
  }
}
