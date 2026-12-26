import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { revealInspectorTaskNavigation } from './inspector-navigation-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseChangesNodeNavigation(browser, { url, projectRoot }, { locale = 'en-US', width = 1280 } = {}) {
  const zh = locale === 'zh-CN', narrow = width < 500;
  const words = zh
    ? { changes: '变更与快照', title: '变更与快照', close: '关闭', diff: '节点变更 (4)', checks: '快照 (4)', locate: '定位节点', restore: '回退到此快照', cancel: '取消', inspector: '节点详情' }
    : { changes: 'Changes', title: 'Changes & Checkpoints', close: 'Close', diff: 'Node diffs (4)', checks: 'Checkpoints (4)', locate: 'Locate node', restore: 'Restore checkpoint', cancel: 'Cancel', inspector: 'Node details' };
  const page = await makeIsolatedPage(browser, url, { viewport: { width, height: narrow ? 700 : 820 }, locale, hasTouch: narrow });
  const writes = [], errors = [], sockets = new Map();
  page.on('pageerror', error => errors.push(error.message));
  try {
    const { settings } = await (await page.request.get(url + '/api/settings')).json();
    const project = { id: 'qa-changes-node-target-project', name: 'QA Changes targets', repoPath: projectRoot,
      description: '', instructions: '', pinnedFiles: [], defaultModel: '', detectedDocs: [], createdAt: 1, updatedAt: 1, taskCount: 2 };
    const long = 'A_very_long_node_' + '目录XYZ'.repeat(34);
    const node = (i, title, hasArtifact) => ({
      id: 'qa-changes-node-' + i, title, type: 'code', nodeKind: 'process', status: 'completed',
      prompt: 'Synthetic node ' + i, position: { x: 100 + i * 300, y: 80 },
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      ...(hasArtifact ? { artifact: { summary: 'Checkpoint content ' + i, decisions: [], openQuestions: [], files: [],
        filesChanged: 1, insertions: i, deletions: 0, gitCheckpoint: 'synthetic-' + i,
        diff: '--- a/fixture-' + i + '\n+++ b/fixture-' + i + '\n@@ -1 +1 @@\n-old\n+new' } } : {}),
    });
    const makeDetail = (suffix, nodes) => {
      const task = { id: 'qa-changes-node-target-' + suffix, projectId: project.id, title: 'QA Changes target ' + suffix, status: 'idle',
        pinned: false, archived: false, model: '', nodeCount: nodes.length, hasGraph: true, createdAt: suffix === 'A' ? 1 : 2, updatedAt: 1 };
      return { task, project, graph: { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Never dispatch',
        repoPath: projectRoot, status: 'idle', createdAt: 1, updatedAt: 1, edges: [], nodes },
        messages: [], chatRevision: 0, runs: {} };
    };
    // Node 2 shares the title but is not included in either drawer list.
    const A = makeDetail('A', [node(1, 'Duplicate node', true), node(2, 'Duplicate node', false), node(3, 'Duplicate node', true), node(4, '', true), node(5, long, true)]);
    const B = makeDetail('B', [node(3, 'Other visit', true)]);
    const names = zh ? ['Duplicate node（节点 1）', 'Duplicate node（节点 3）', '未命名节点 4', long]
      : ['Duplicate node (node 1)', 'Duplicate node (node 3)', 'Unnamed node 4', long];
    const named = (action, target) => action + (zh ? '：' : ': ') + target;
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        writes.push([request.method(), path]); return route.fulfill({ status: 409, json: { error: 'Synthetic fixture prohibits all writes' } });
      }
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (path === '/api/projects/' + project.id + '/git-changes') return route.fulfill({ json: { changes: [], diff: '' } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [A.task, B.task] } });
      for (const data of [A, B]) {
        if (path === '/api/tasks/' + data.task.id) return route.fulfill({ json: data });
        if (path.startsWith('/api/tasks/' + data.task.id + '/')) return route.fulfill({ json: { messages: [], revision: 0 } });
      }
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => {
      sockets.set(socket, null); socket.onMessage(value => { const message = JSON.parse(String(value)); if (message.type === 'subscribe') sockets.set(socket, message.taskId); });
      socket.onClose(() => sockets.delete(socket));
    });
    const publish = async (data, patch) => {
      const until = Date.now() + 5000;
      while (![...sockets.values()].includes(data.task.id) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
      assert([...sockets.values()].includes(data.task.id));
      for (const [socket, id] of sockets) if (id === data.task.id) socket.send(JSON.stringify({ type: 'graph.patched', taskId: id,
        graphId: data.graph.id, timestamp: Date.now(), ...patch }));
    };
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const opener = button(page.locator('header.orkeva-titlebar'), words.changes);
    const drawer = page.getByRole('dialog', { name: words.title, exact: true });
    const inspector = page.getByRole('region', { name: words.inspector, exact: true });
    const visit = async data => {
      await revealInspectorTaskNavigation(page, locale, { required: narrow && data === B });
      const row = button(sidebar, data.task.title), projectRow = button(sidebar, project.name);
      await projectRow.waitFor();
      if (await projectRow.getAttribute('aria-expanded') === 'false') await projectRow.click();
      await row.click();
      await page.getByTestId('rf__node-' + data.graph.nodes[0].id).waitFor();
    };
    const open = async tab => {
      await opener.click(); await drawer.waitFor();
      await button(drawer, tab).click();
    };
    const actualDiff = button(drawer, words.diff);
    await visit(A);
    await opener.click(); await drawer.waitFor();
    await actualDiff.click();
    const verifyNavigationControls = async (tab, isDiff) => {
      for (const target of names) {
        const action = button(drawer, named(words.locate, target));
        assert.equal(await action.count(), 1, target + ' must identify exactly one ' + tab + ' action');
        assert.equal(await action.textContent(), isDiff ? target : words.locate);
        assert.equal(await action.getAttribute('data-tooltip-content'), words.locate);
        await action.scrollIntoViewIfNeeded();
        assert.equal((await hitSamples(action)).hits, 9, 'action must not overflow or be clipped ' + target);
        if (!isDiff) {
          const restore = button(drawer, named(words.restore, target));
          assert.equal(await restore.count(), 1);
          assert.equal(await restore.getAttribute('data-tooltip-content'), words.restore);
        }
      }
      const ax = await drawer.ariaSnapshot();
      for (const target of names) assert(ax.includes(named(words.locate, target)), 'target absent from actual AX snapshot ' + target);
    };
    const checkTarget = async (id, target) => {
      await drawer.waitFor({ state: 'hidden' });
      await inspector.waitFor();
      assert.equal(await inspector.getAttribute('data-node-inspector-region'), 'qa-changes-node-' + id);
      if (target) assert.equal(await inspector.getAttribute('aria-description'), target);
      await focused(page, inspector);
    };
    await verifyNavigationControls('diff', true);
    // A genuine Tab traversal from the selected tab leads to the second listed node.
    await actualDiff.focus(); // Start keyboard traversal at the tab, not at the action under test.
    const second = button(drawer, named(words.locate, names[1]));
    for (let i = 0; i < 12 && !await second.evaluate(el => document.activeElement === el); i++) await page.keyboard.press('Tab');
    assert(await second.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Enter'); await checkTarget(3, names[1]);
    await opener.click(); await drawer.waitFor(); await button(drawer, words.checks).click();
    await verifyNavigationControls('checkpoints', false);
    const first = button(drawer, named(words.locate, names[0]));
    if (narrow) await first.tap(); else await first.click();
    await checkTarget(1, names[0]);
    // Locate an already selected node: still explicit navigation, not an ordinary dismiss.
    await open(words.checks);
    await first.focus(); await page.keyboard.press('Space'); await checkTarget(1, names[0]);
    // Confirm cancel returns to its exact action; ordinary drawer dismissal returns to opener.
    await open(words.checks);
    const restore = button(drawer, named(words.restore, names[1]));
    await restore.click();
    const confirm = page.getByRole('dialog').filter({ has: button(page, words.cancel) }).last();
    await button(confirm, words.cancel).click();
    await focused(page, restore);
    await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' }); await focused(page, opener);
    await open(words.checks);
    // Real graph update removes a would-be target. No hidden stale activation or focus steal.
    const removed = button(drawer, named(words.locate, names[1]));
    await removed.focus();
    await publish(A, { removeNodeIds: [A.graph.nodes[2].id] });
    await removed.waitFor({ state: 'detached' }); await paint(page);
    await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' }); await focused(page, opener);
    await open(zh ? '快照 (3)' : 'Checkpoints (3)');
    // A same-ID node in a replacement graph is a different navigation target.
    // The old DOM action must not survive a graph incarnation change.
    const retired = await first.elementHandle();
    await first.scrollIntoViewIfNeeded();
    const rect = await first.boundingBox();
    if (!narrow) { await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await page.mouse.down(); }
    const replacement = { ...A.graph.nodes[0], title: 'Reincarnated target' };
    await publish(A, { reset: true, upsertNodes: [replacement] });
    const replacementAction = button(drawer, named(words.locate, replacement.title));
    await replacementAction.waitFor();
    assert.equal(await retired.evaluate(el => el.isConnected), false, 'old action survived replacement graph');
    if (!narrow) {
      await page.mouse.up();
      assert(await drawer.isVisible(), 'a pointer begun on the retired graph activated the replacement');
    }
    await replacementAction.click(); await checkTarget(1, replacement.title);
    await visit(B);
    await open(zh ? '快照 (1)' : 'Checkpoints (1)');
    assert.equal(await button(drawer, named(words.locate, names[1])).count(), 0);
    await button(drawer, named(words.locate, 'Other visit')).click(); await checkTarget(3, 'Other visit');
    await paint(page);
    await focused(page, inspector);
    assert.deepEqual(writes, []); assert.deepEqual(errors, []);
    console.log('Changes node navigation', locale, width, 'passed');
  } finally { await page.close(); }
}
