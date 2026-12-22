import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const taskId = key => 'qa-readiness-task-' + key;
const projectId = key => 'qa-readiness-project-' + key;
const gitPath = key => '/api/projects/' + projectId(key) + '/git-changes';
const keycap = (scope, id) => scope.locator('[data-shortcut-command="' + id + '"][data-shortcut-visible="true"]');

async function mockReadiness(page, { url, projectRoot }) {
  const now = Date.now();
  const projects = ['a', 'b'].map(key => ({
    id: projectId(key), name: 'QA readiness workspace ' + key.toUpperCase(), repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [],
    gitStatus: { isGitRepo: true, branch: 'synthetic-local', ahead: 0, behind: 0, dirtyCount: 1 },
    createdAt: now, updatedAt: now,
  }));
  const planningMessage = 'Synthetic planning failure with a real canvas node';
  const tasks = [
    { id: taskId('a'), title: 'QA graphless worktree A', projectId: projectId('a') },
    { id: taskId('b'), title: 'QA graphless worktree B', projectId: projectId('b') },
    { id: taskId('planning'), title: 'QA nonempty planning error graph', projectId: projectId('a') },
  ].map((task, index) => ({ ...task, status: 'idle', pinned: false, archived: false, model: '',
    nodeCount: index === 2 ? 1 : 0, hasGraph: index === 2, createdAt: now, updatedAt: now }));
  const graph = {
    id: 'qa-readiness-nonempty-graph', taskId: taskId('planning'), title: tasks[2].title, rootGoal: 'Local readiness checks only',
    repoPath: projectRoot, status: 'idle', planningError: planningMessage, planningErrorCode: 'NO_MODEL_CONFIGURED',
    createdAt: now, updatedAt: now, edges: [],
    nodes: [{
      id: 'qa-readiness-visible-node', title: 'Readiness fixture node', prompt: 'Never run',
      type: 'decision', nodeKind: 'decision', status: 'pending', position: { x: 110, y: 130 },
      userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
      decisionState: { question: 'Synthetic decision only', options: [], allowCustom: false },
    }],
  };
  const writes = [], gitReads = [], unexpectedGit = [];
  const pending = new Map();
  const settingsResponse = await page.request.get(url + '/api/settings');
  assert(settingsResponse.ok(), await settingsResponse.text());
  const { settings } = await settingsResponse.json();

  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      writes.push([request.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'Canvas readiness QA blocks all writes and execution' } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: 'en-US',
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' }, keybindings: {},
      keymap: { version: 1, profiles: [], workspaces: [], user: [
        { op: 'bind', binding: { id: 'toggleAssistant', commandId: 'toggleAssistant', scope: 'global', combo: 'Alt+Shift+M', priority: 520 } },
      ] } } } });
    if (path === '/api/projects') return route.fulfill({ json: { projects } });
    const project = projects.find(item => path === '/api/projects/' + item.id);
    if (project) return route.fulfill({ json: { project } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks } });
    const task = tasks.find(item => path === '/api/tasks/' + item.id);
    if (task) return route.fulfill({ json: { task, project: projects.find(item => item.id === task.projectId),
      graph: task.id === graph.taskId ? graph : null, messages: [], chatRevision: 0, runs: {} } });
    if (tasks.some(item => path.startsWith('/api/tasks/' + item.id + '/'))) {
      return route.fulfill({ json: { messages: [], revision: 0 } });
    }
    if (path.endsWith('/git-changes')) {
      gitReads.push(path);
      const queue = pending.get(path);
      const ticket = queue?.find(candidate => !candidate.started);
      if (!ticket) {
        unexpectedGit.push(path);
        return route.fulfill({ status: 409, json: { error: 'No unexpected Git inspection permitted' } });
      }
      ticket.started = true;
      ticket.arrived.resolve(path);
      const result = await ticket.release.promise;
      if (!result || result.error) return route.fulfill({ status: 503, json: { error: 'Synthetic repository read unavailable' } });
      return route.fulfill({ json: { changes: result.changes, diff: '' } });
    }
    return route.continue();
  });
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
  return {
    tasks, projects, writes, gitReads, unexpectedGit, planningMessage,
    holdGit(key) {
      const path = gitPath(key);
      const list = pending.get(path) ?? [];
      const ticket = { started: false, arrived: Promise.withResolvers(), release: Promise.withResolvers(), path };
      pending.set(path, [...list, ticket]);
      return ticket;
    },
    releaseAll() { for (const list of pending.values()) for (const ticket of list) ticket.release.resolve(); },
  };
}

async function chooseTask(page, fixture, key) {
  const task = fixture.tasks.find(item => item.id === taskId(key));
  const project = fixture.projects.find(item => item.id === task.projectId);
  const sidebar = page.locator('#workbench-sidebar');
  const entry = button(sidebar, task.title);
  if (!(await entry.isVisible())) await button(sidebar, project.name).click();
  await entry.click();
  await button(page, 'Rename: ' + task.title).waitFor();
}

const dirty = filename => ({ changes: [{ path: filename, status: 'M', staged: false }] });
const clean = { changes: [] };

async function startGit(page, fixture, key, action) {
  const ticket = fixture.holdGit(key);
  await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === ticket.path && req.method() === 'GET'),
    action(),
  ]);
  assert.equal(await ticket.arrived.promise, ticket.path);
  return ticket;
}

async function settleGit(page, ticket, result) {
  const response = page.waitForResponse(res => new URL(res.url()).pathname === ticket.path && res.request().method() === 'GET');
  ticket.release.resolve(result);
  const settled = await response;
  assert.equal(settled.status(), result.error ? 503 : 200);
  assert.equal(await settled.finished(), null);
  await paint(page);
}

export async function captureLegacyWorkingTree(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const test = await mockReadiness(page, { url, projectRoot });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await chooseTask(page, test, 'a');
    const ticket = await startGit(page, test, 'a', () => button(page, 'Changes').click());
    const drawer = page.getByRole('dialog', { name: 'Changes & Checkpoints', exact: true });
    await button(drawer, 'Working tree (0)').waitFor();
    await drawer.getByText('Working tree is clean.', { exact: true }).waitFor();
    await settleGit(page, ticket, dirty('previously-hidden-dirty.txt'));
    await drawer.getByText('previously-hidden-dirty.txt', { exact: true }).waitFor();
    assert.deepEqual(test.writes, []);
    console.log('Old exact drawer showed false authoritative-looking zero and clean message while actual dirty worktree GET was still held; no Git operation executed');
  } finally { test.releaseAll(); await page.close(); }
}

export async function exerciseWorkingTreeReadiness(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const test = await mockReadiness(page, { url, projectRoot });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await chooseTask(page, test, 'a');
    const changes = button(page, 'Changes');
    const drawer = page.getByRole('dialog', { name: 'Changes & Checkpoints', exact: true });
    const refresh = button(drawer, 'Refresh working tree');
    const reportedClean = drawer.getByText('Working tree is clean.', { exact: true });
    const count = number => button(drawer, 'Working tree (' + number + ')');
    const verifyPending = async (previousFile) => {
      await drawer.getByRole('status').filter({ hasText: 'Loading working tree' }).waitFor();
      assert.equal(await drawer.getByRole('button', { name: /^Working tree \(\d+\)$/ }).count(), 0,
        'unknown working tree result was presented with a definitive count');
      assert.equal(await button(drawer, 'Working tree').getAttribute('aria-pressed'), 'true');
      assert.equal(await reportedClean.count(), 0, 'unknown working tree result was labeled clean');
      assert(await refresh.isDisabled(), 'working tree refresh control can start a duplicate read while pending');
      if (previousFile) assert.equal(await drawer.getByText(previousFile, { exact: true }).count(), 0);
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
    };

    const opening = await startGit(page, test, 'a', () => changes.click());
    await verifyPending();
    await settleGit(page, opening, dirty('actual-project-a-dirty.txt'));
    await count(1).waitFor();
    await drawer.getByText('actual-project-a-dirty.txt', { exact: true }).waitFor();
    assert.equal(await reportedClean.count(), 0);

    const refreshing = await startGit(page, test, 'a', () => refresh.click());
    await verifyPending('actual-project-a-dirty.txt');
    await settleGit(page, refreshing, clean);
    await count(0).waitFor();
    await reportedClean.waitFor();

    const failing = await startGit(page, test, 'a', () => refresh.click());
    await verifyPending();
    await settleGit(page, failing, { error: true });
    const failure = drawer.getByRole('alert').filter({ hasText: /couldn.t load the working tree/i });
    await failure.waitFor();
    assert.equal(await reportedClean.count(), 0);
    assert.equal(await count(0).count(), 0);
    const retry = await startGit(page, test, 'a', () => button(drawer, 'Retry').click());
    await verifyPending();
    await settleGit(page, retry, dirty('same-task-retry.txt'));
    await drawer.getByText('same-task-retry.txt', { exact: true }).waitFor();

    const abandoned = await startGit(page, test, 'a', () => refresh.click());
    await verifyPending('same-task-retry.txt');
    await close();
    await chooseTask(page, test, 'b');
    const second = await startGit(page, test, 'b', () => changes.click());
    await verifyPending();
    await settleGit(page, second, dirty('current-project-b.txt'));
    await drawer.getByText('current-project-b.txt', { exact: true }).waitFor();
    await settleGit(page, abandoned, dirty('stale-project-a-reply.txt'));
    await drawer.getByText('current-project-b.txt', { exact: true }).waitFor();
    assert.equal(await drawer.getByText('stale-project-a-reply.txt', { exact: true }).count(), 0);
    assert.equal(await count(1).count(), 1);
    await close();

    await chooseTask(page, test, 'a');
    const fresh = await startGit(page, test, 'a', () => changes.click());
    await verifyPending();
    await settleGit(page, fresh, clean);
    await count(0).waitFor();
    await reportedClean.waitFor();
    assert.deepEqual(test.gitReads, ['a', 'a', 'a', 'a', 'a', 'b', 'a'].map(gitPath));
    assert.deepEqual(test.unexpectedGit, []);
    assert.deepEqual(test.writes, []);
    assert.deepEqual(errors, []);
    console.log('Working tree readiness: actual graphless drawer distinguishes pending, dirty, empty and failed; refresh/retry/reopen and task swap ignore stale A, no real Git action');
  } finally { test.releaseAll(); await page.close(); }
}

async function waitZoom(viewport, prior = null, direction = 0) {
  return viewport.evaluate((element, { prior, direction }) => new Promise((resolve, reject) => {
    let last;
    let stable = 0;
    const start = performance.now();
    const sample = time => {
      const transform = getComputedStyle(element).transform;
      const now = transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a;
      stable = last === now ? stable + 1 : 0;
      last = now;
      if (stable >= 4 && (prior === null || (now - prior) * direction > 0.0001)) resolve(now);
      else if (time - start > 3500) reject(new Error('real viewport did not settle at a changed zoom; before=' + prior + ', now=' + now));
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }), { prior, direction });
}

async function zoomTo(page, canvas, target, legacy) {
  const viewport = canvas.locator('.react-flow__viewport');
  const increase = button(canvas, 'Zoom in');
  const decrease = button(canvas, 'Zoom out');
  const direction = target > 1 ? 1 : -1;
  const action = direction === 1 ? increase : decrease;
  let scale = await waitZoom(viewport);
  // Force an actual action in both directions even when fitView happened
  // to start at the requested boundary in this browser.
  if (Math.abs(scale - target) < 0.0001) {
    await (direction > 0 ? decrease : increase).click();
    scale = await waitZoom(viewport, scale, -direction);
  }
  for (let step = 0; Math.abs(scale - target) > 0.0001 && step < 16; step++) {
    assert.equal(await action.isDisabled(), false, 'an actual legal zoom button was disabled before its boundary');
    if (step % 2 === 0) await action.click();
    else {
      await action.focus();
      await page.keyboard.press('Enter');
    }
    scale = await waitZoom(viewport, scale, direction);
  }
  assert(Math.abs(scale - target) <= 0.0001, 'browser viewport did not reach the exact zoom clamp');
  assert.equal(await action.isDisabled(), !legacy, 'native availability disagrees with the actual zoom boundary');
  const opposite = direction > 0 ? decrease : increase;
  assert.equal(await opposite.isDisabled(), false);

  if (!legacy) {
    const testHit = await hitSamples(action);
    assert(testHit.center, 'disabled zoom target disappeared rather than expressing native unavailability');
    const { left, top, right, bottom } = testHit.rect;
    await page.mouse.click((left + right) / 2, (top + bottom) / 2);
    await page.keyboard.press('Enter');
    assert.equal(await waitZoom(viewport), scale, 'disabled pointer/keyboard activation still changed canvas viewport');
    assert.equal(await action.getAttribute('aria-keyshortcuts'), null);
    const description = (await action.getAttribute('data-tooltip-content')) ?? '';
    assert(!/shortcut|ctrl|alt|shift/i.test(description), 'a clamped zoom button advertises a ghost shortcut');
    await page.keyboard.down('Alt');
    try { assert.equal(await action.locator('[data-shortcut-visible="true"]').count(), 0); }
    finally { await page.keyboard.up('Alt'); }
  }
}

export async function exercisePlanningRecovery(browser, { url, projectRoot, legacy = false }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const test = await mockReadiness(page, { url, projectRoot });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await chooseTask(page, test, 'planning');
    const canvas = page.getByRole('region', { name: 'Canvas', exact: true });
    const open = button(canvas, 'Open chat');
    const configure = button(canvas, 'Configure providers');
    const chatToggle = button(page, 'Chat');
    const close = page.locator('[data-shortcut-scope="assistant"]').getByRole('button', { name: 'Close', exact: true });
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await canvas.getByTestId('rf__node-qa-readiness-visible-node').waitFor();
    await canvas.getByText(test.planningMessage, { exact: true }).waitFor();
    await open.waitFor();
    assert.equal(await chatToggle.getAttribute('aria-pressed'), 'false');
    if (legacy) {
      assert.equal(await open.getAttribute('aria-keyshortcuts'), null);
      await open.click();
      await close.waitFor();
      assert.equal(await open.isDisabled(), false, 'old exact duplicate enabled banner action no longer reproduced');
      await close.click();
    } else {
      assert.equal(await configure.getAttribute('aria-keyshortcuts'), null);
      await configure.focus();
      await page.keyboard.press('Enter');
      await settings.waitFor();
      assert.equal(await button(settings, 'Providers & Models').getAttribute('aria-current'), 'page');
      assert.equal(await chatToggle.getAttribute('aria-pressed'), 'false');
      await page.keyboard.press('Alt+Shift+m');
      assert(await settings.isVisible());
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      assert.equal(await chatToggle.getAttribute('aria-pressed'), 'false');

      await open.focus();
      await page.waitForFunction(node => /Alt/.test(node.getAttribute('aria-keyshortcuts') ?? '') &&
        /Shift/.test(node.getAttribute('aria-keyshortcuts') ?? '') && /M/.test(node.getAttribute('aria-keyshortcuts') ?? ''),
      await open.elementHandle());
      await open.hover();
      const tip = page.locator('[role=tooltip]').filter({ hasText: /^Open chat \(/i });
      await tip.waitFor();
      assert.match(await tip.innerText(), /Alt\s*\+\s*Shift\s*\+\s*M|Shift\s*\+\s*Alt\s*\+\s*M/i);
      await page.mouse.move(650, 35);
      // Moving the mouse does not cancel a still keyboard-focused tooltip.
      await page.keyboard.press('Escape');
      await tip.waitFor({ state: 'hidden' });
      await focused(page, open);
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      try {
        await keycap(open, 'toggleAssistant').waitFor();
        assert.equal(await keycap(configure, 'toggleAssistant').count(), 0);
      } finally { await page.keyboard.up('Shift'); await page.keyboard.up('Alt'); }
      await page.keyboard.press('Alt+Shift+m');
      await close.waitFor();
      assert.equal(await chatToggle.getAttribute('aria-pressed'), 'true');
      assert(await open.isDisabled(), 'planning error Open chat remains a natively enabled no-op');
      assert.equal(await open.getAttribute('aria-keyshortcuts'), null);
      assert.equal(await keycap(open, 'toggleAssistant').count(), 0);
      const state = await hitSamples(open);
      assert(state.center);
      await page.mouse.click((state.rect.left + state.rect.right) / 2, (state.rect.top + state.rect.bottom) / 2);
      assert.equal(await chatToggle.getAttribute('aria-pressed'), 'true');
      await close.click();
      await close.waitFor({ state: 'hidden' });
      assert.equal(await open.isDisabled(), false);
    }
    await zoomTo(page, canvas, 1.75, legacy);
    await zoomTo(page, canvas, 0.25, legacy);
    assert.deepEqual(test.writes, []);
    assert.deepEqual(errors, []);
    console.log(legacy
      ? 'Old exact nonempty planning banner had no chat shortcut and stayed enabled while open; both actual zoom clamps still advertised enabled controls'
      : 'Nonempty planning recovery ties Open Chat to real remap/tooltip/held state and leaves Configure independent; real pointer and Enter reach .25/1.75 where opposite, disabled and hint behavior match');
  } finally { test.releaseAll(); await page.close(); }
}
