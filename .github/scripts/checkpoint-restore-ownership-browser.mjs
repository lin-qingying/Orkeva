import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const btn = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseCheckpointRestoreOwnership(browser, { url, projectRoot }, locale = 'en-US', { legacy = false } = {}) {
  const zh = locale === 'zh-CN';
  const words = zh ? { changes: '变更与快照', drawer: '变更与快照', checks: '快照 (1)', restore: '回退到此快照', confirm: '回退本地文件到此快照？', close: '关闭', inspector: '节点详情', restored: '已还原 7 个文件，移除 3 个新建文件', error: '无法回退快照' }
    : { changes: 'Changes', drawer: 'Changes & Checkpoints', checks: 'Checkpoints (1)', restore: 'Restore checkpoint', confirm: 'Restore local files to this checkpoint?', close: 'Close', inspector: 'Node details', restored: 'Restored 7 files, removed 3 new files', error: 'Could not restore checkpoint' };
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: 1480, height: 940 } });
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const now = Date.now();
  const project = { id: 'qa-restore-project', name: 'Synthetic restore project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 2, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const node = suffix => ({ id: 'qa-shared-checkpoint-node', title: 'Synthetic checkpoint ' + suffix, type: 'code', nodeKind: 'process',
    status: 'completed', prompt: 'Synthetic only; never modify files', position: { x: 120, y: 80 },
    config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
    userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    artifact: { summary: 'Synthetic checkpoint only', decisions: [], openQuestions: [], files: [], filesChanged: 0, insertions: 0, deletions: 0, gitCheckpoint: 'synthetic-checkpoint-' + suffix } });
  const detail = suffix => {
    const task = { id: 'qa-restore-task-' + suffix, projectId: project.id, title: 'Synthetic restore task ' + suffix, status: 'idle',
      archived: false, pinned: false, model: '', nodeCount: 1, hasGraph: true, createdAt: now, updatedAt: now };
    const graph = { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Never dispatch', repoPath: projectRoot,
      status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes: [node(suffix)] };
    return { task, project, graph, messages: [], runs: {}, chatRevision: 0 };
  };
  const A = detail('A'), B = detail('B');
  const details = [A, B];
  const path = d => '/api/tasks/' + d.task.id + '/checkpoints/' + d.graph.nodes[0].id + '/restore';
  const records = [], unexpected = [], errors = [], slots = [];
  await page.addInitScript(() => {
    window.syntheticRestoreReceipts = [];
    const json = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const receipt = this.headers.get('X-QA-Restore-Receipt');
      const data = json.apply(this, args);
      if (receipt) void data.then(() => setTimeout(() => window.syntheticRestoreReceipts.push(receipt), 0));
      return data;
    };
  });
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  const arm = (d, status = 200, ok = true, checkpointId = d.graph.nodes[0].artifact.gitCheckpoint) => {
    const slot = { path: path(d), ticket: String(slots.length + 1), seen: Promise.withResolvers(), release: Promise.withResolvers(), used: false,
      status, json: status === 200 ? { ok, checkpointId, restoredFiles: Array(7).fill('synthetic-restored'), deletedFiles: Array(3).fill('synthetic-removed') }
        : { error: 'Synthetic private error; never display raw transport detail' } };
    slots.push(slot);
    return slot;
  };
  // Install before any action. Every non-GET is intercepted; no endpoint can
  // reach real checkpoint restoration or any file mutation in this fixture.
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method !== 'GET') {
      records.push([method, pathname]);
      const slot = slots.find(s => !s.used && s.path === pathname && method === 'POST');
      if (!slot) {
        unexpected.push([method, pathname]);
        return route.fulfill({ status: 409, json: { error: 'Unexpected synthetic mutation; real restore forbidden' } });
      }
      slot.used = true;
      slot.seen.resolve();
      await slot.release.promise;
      return route.fulfill({ status: slot.status, headers: { 'X-QA-Restore-Receipt': slot.ticket }, json: slot.json });
    }
    if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
    if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (pathname === '/api/projects/' + project.id + '/git-changes') return route.fulfill({ json: { changes: [], diff: '' } });
    if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: details.map(d => d.task) } });
    const found = details.find(d => pathname === '/api/tasks/' + d.task.id);
    if (found) return route.fulfill({ json: found });
    return route.continue();
  });
  const card = d => page.getByTestId('rf__node-' + d.graph.nodes[0].id);
  const visit = async d => {
    const sidebar = page.locator('#workbench-sidebar'), row = btn(sidebar, d.task.title);
    if (!await row.isVisible()) await btn(sidebar, project.name).click();
    await row.click();
    await card(d).getByText(d.graph.nodes[0].title, { exact: true }).waitFor();
  };
  const drawer = page.getByRole('dialog', { name: words.drawer, exact: true });
  const inspector = page.getByRole('region', { name: words.inspector, exact: true });
  const confirmation = page.getByRole('dialog', { name: words.confirm, exact: true });
  const openDrawer = async () => {
    await btn(page.locator('header.orkeva-titlebar'), words.changes).click();
    await drawer.waitFor();
    await btn(drawer, words.checks).click();
  };
  const restoreLabel = d => legacy ? words.restore : words.restore + (zh ? '：' : ': ') + d.graph.nodes[0].title;
  const openInspector = async d => {
    await card(d).getByText(d.graph.nodes[0].title, { exact: true }).click();
    await inspector.waitFor();
    await btn(inspector, restoreLabel(d)).waitFor();
  };
  const submit = async (opener, slot) => {
    await opener.click();
    await confirmation.waitFor();
    await btn(confirmation, words.restore).click();
    await slot.seen.promise;
    await confirmation.waitFor({ state: 'hidden' });
  };
  const settle = async slot => {
    const seen = page.waitForResponse(response => new URL(response.url()).pathname === slot.path && response.request().method() === 'POST');
    slot.release.resolve();
    assert.equal((await seen).status(), slot.status);
    await page.waitForFunction(ticket => window.syntheticRestoreReceipts.includes(ticket), slot.ticket);
    await paint(page);
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await visit(A);
    await openDrawer();
    const first = arm(A), duplicate = legacy ? arm(A) : null;
    await submit(btn(drawer, restoreLabel(A)), first);
    await btn(drawer, words.close).click();
    await drawer.waitFor({ state: 'hidden' });
    await openInspector(A);
    const alternate = btn(inspector, restoreLabel(A));
    if (legacy) {
      await submit(alternate, duplicate);
      assert.deepEqual(records, [['POST', path(A)], ['POST', path(A)]]);
    } else {
      assert.equal(await alternate.getAttribute('aria-busy'), 'true');
      assert.equal(await alternate.getAttribute('aria-disabled'), 'true');
      await alternate.focus();
      await page.keyboard.press('Enter');
      await paint(page);
      assert.equal(await confirmation.count(), 0);
      assert.deepEqual(records, [['POST', path(A)]]);
    }
    // A response must never re-label a new active task's restore outcome.
    await visit(B);
    if (!legacy) {
      await visit(A);
      await openInspector(A);
      assert.equal(await btn(inspector, restoreLabel(A)).getAttribute('aria-busy'), 'true', 'A revisit acquired duplicate authority');
      await visit(B);
    }
    await settle(first);
    if (legacy) {
      await page.getByText(words.restored, { exact: true }).waitFor();
      await settle(duplicate);
      console.log(locale + ' legacy red: second restore sent across entry points; A success displayed on B');
      return;
    }
    assert.equal(await page.getByText(words.restored, { exact: false }).count(), 0, 'old A success appeared on B');
    await openInspector(B);
    const current = arm(B, 503);
    const target = btn(inspector, restoreLabel(B));
    await submit(target, current);
    await focused(page, target);
    await openDrawer();
    const alternateB = btn(drawer, restoreLabel(B));
    assert.equal(await alternateB.getAttribute('aria-busy'), 'true', 'Inspector did not acquire the shared drawer lease');
    await alternateB.focus();
    await page.keyboard.press('Enter');
    await paint(page);
    assert.equal(await confirmation.count(), 0);
    assert.deepEqual(records, [['POST', path(A)], ['POST', path(B)]]);
    await btn(drawer, words.close).click();
    await drawer.waitFor({ state: 'hidden' });
    await settle(current);
    await page.getByRole('alert').filter({ hasText: words.error }).waitFor();
    assert.equal(await page.getByText(/Synthetic private error/).count(), 0);
    assert.equal(await target.getAttribute('aria-busy'), null);
    const invalid = arm(B, 200, false);
    await submit(target, invalid);
    await settle(invalid);
    assert.equal(await page.getByText(words.restored, { exact: false }).count(), 0, 'invalid acknowledgement advertised success');
    assert.equal(await target.getAttribute('aria-busy'), null);
    const retry = arm(B);
    await submit(target, retry);
    await settle(retry);
    await page.getByRole('status').filter({ hasText: words.restored }).waitFor();
    assert.deepEqual(records, [['POST', path(A)], ['POST', path(B)], ['POST', path(B)], ['POST', path(B)]]);
    // Unlike a nonmodal inspector, Changes keeps the page behind it inert.
    // A current error must be accessible while its drawer remains open.
    await openDrawer();
    const drawerFailure = arm(B, 503);
    const alertIds = () => page.getByRole('alert').filter({ hasText: words.error }).evaluateAll(elements => elements.map(node => node.id));
    const previousAlerts = await alertIds();
    const drawerTarget = btn(drawer, restoreLabel(B));
    await submit(drawerTarget, drawerFailure);
    await focused(page, drawerTarget);
    await settle(drawerFailure);
    const newAlerts = (await alertIds()).filter(id => !previousAlerts.includes(id));
    assert.equal(newAlerts.length, 1, 'current drawer error missing or duplicated in accessible feedback');
    assert.equal(await page.getByText(/Synthetic private error/).count(), 0);
    assert.equal(await drawerTarget.getAttribute('aria-busy'), null);
    assert.deepEqual(records, [['POST', path(A)], ['POST', path(B)], ['POST', path(B)], ['POST', path(B)], ['POST', path(B)]]);
    assert.deepEqual({ unexpected, errors }, { unexpected: [], errors: [] });
    console.log(locale + ' restore ownership: one request across both openers; obsolete receipt hidden, rejection clear and retry explicit; never restore real files');
  } finally {
    for (const slot of slots) slot.release.resolve();
    await page.close();
  }
}
