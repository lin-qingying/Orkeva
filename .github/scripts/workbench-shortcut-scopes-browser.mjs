import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const keycaps = (scope, commandId) => scope.locator(
  '[data-shortcut-command="' + commandId + '"][data-shortcut-visible="true"]');
const bind = (id, commandId, combo) => ({ op: 'bind', binding: { id, commandId, combo, scope: 'global', priority: 520 } });

async function preferences(page, url, patches) {
  const endpoint = url + '/api/settings';
  const original = await page.request.get(endpoint);
  assert(original.ok(), await original.text());
  const { settings } = await original.json();
  const keymap = { version: 1, user: patches, profiles: [], workspaces: [], macros: [] };
  await page.route(endpoint, route => route.request().method() === 'GET'
    ? route.fulfill({ json: { settings: { ...settings, locale: 'en-US', keybindings: {}, keymap,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } })
    : route.fulfill({ status: 409, json: { error: 'No setting mutation is necessary for this browser-only keymap fixture' } }));
}

async function expectShortcut(page, target, parts) {
  const expected = parts.join('+');
  await page.waitForFunction(({ node, keys }) => {
    const actual = node.getAttribute('aria-keyshortcuts')?.split('+').sort();
    return actual && actual.join('+') === [...keys].sort().join('+');
  }, { node: await target.elementHandle(), keys: parts });
  assert.equal(await target.getAttribute('aria-keyshortcuts') !== null, true, expected);
}

async function expectPreview(page, target, command, held, letters) {
  assert.equal(await keycaps(target, command).count(), 0, 'held-only keycap was already visible');
  for (const key of held) await page.keyboard.down(key);
  try {
    const hint = keycaps(target, command);
    await hint.waitFor();
    for (const label of letters) assert.match(await hint.innerText(), new RegExp(label, 'i'));
  } finally {
    for (const key of [...held].reverse()) await page.keyboard.up(key);
  }
  await paint(page);
  assert.equal(await keycaps(target, command).count(), 0, 'held-only keycap stayed visible after release');
}

async function expectTooltip(page, target, prefix, labels) {
  await target.hover();
  const tooltip = page.locator('[role="tooltip"]').filter({ hasText: new RegExp('^' + prefix) });
  await tooltip.waitFor();
  for (const label of labels) assert.match(await tooltip.innerText(), new RegExp(label, 'i'));
  await page.mouse.move(650, 35);
  await tooltip.waitFor({ state: 'hidden' });
}

export async function exerciseSettingsCloseScope(browser, { url }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      if (route.request().method() === 'GET') return route.continue();
      writes.push([route.request().method(), new URL(route.request().url()).pathname]);
      return route.fulfill({ status: 409, json: { error: 'Shortcut scope QA blocks all mutations' } });
    });
    const provider = {
      id: 'qa-close-scope-provider', name: 'QA Modal Provider', enabled: true, primaryProtocol: 'chat',
      endpoints: { chat: 'http://127.0.0.1:1/mock-only' }, keys: [], keyRoutingStrategy: 'priority',
      authHeader: 'auto', customHeaders: {}, extraBody: '', proxyMode: 'inherit_global', proxyUrl: '',
      timeoutMs: 60000, maxConcurrency: 4, maxRetries: 2, streamEnabled: true, priceRate: 1,
      models: [{ id: 'qa-close-scope-model', displayName: 'QA Modal Model', maker: 'QA', picked: true,
        source: 'manual', metadataSource: 'manual', capabilities: {}, limit: {},
        modalities: { input: ['text'], output: ['text'] }, reasoningConfig: { supportedEfforts: [], defaultEffort: '' } }],
    };
    await page.route(url + '/api/providers', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { providers: [provider] } }) : route.abort('blockedbyclient'));
    await preferences(page, url, [bind('openSettings', 'openSettings', 'Ctrl+Alt+J')]);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const launcher = button(sidebar, 'Settings');
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const close = button(settings, 'Close');
    const model = page.getByRole('dialog', { name: 'Model Configuration', exact: true });
    await launcher.click();
    await settings.waitFor();
    await expectShortcut(page, close, ['Control', 'Alt', 'J']);
    await expectTooltip(page, close, 'Close', ['Ctrl|Control', 'Alt', 'J']);
    await close.focus();
    await expectPreview(page, close, 'openSettings', ['Control', 'Alt'], ['Ctrl|Control', 'Alt', 'J']);
    await page.keyboard.press('Control+,');
    assert(await settings.isVisible(), 'old binding still closed Settings after remapping');
    await page.keyboard.press('Control+Alt+j');
    await settings.waitFor({ state: 'hidden' });
    await focused(page, launcher);

    await launcher.click();
    const settingsHandle = await settings.elementHandle();
    const closeHandle = await close.elementHandle();
    await button(settings, 'Providers & Models').click();
    await settings.getByRole('button', { name: /^QA Modal Provider/ }).click();
    const configure = button(settings, 'Configure model: QA Modal Model');
    await configure.click();
    await model.waitFor();
    const modelClose = button(model, 'Close');
    await focused(page, modelClose);
    await paint(page);
    assert.equal(await closeHandle.getAttribute('aria-keyshortcuts'), null, 'covered Settings close advertises unavailable key');
    await page.keyboard.press('Control+Alt+j');
    assert(await settingsHandle.evaluate(element => element.isConnected) && await model.isVisible(), 'Settings close shortcut escaped a higher model dialog');

    const protocol = model.getByRole('combobox', { name: 'Protocol override', exact: true });
    await protocol.click();
    const options = page.getByRole('listbox', { name: 'Protocol override', exact: true });
    await options.waitFor();
    await page.keyboard.press('Control+Alt+j');
    assert(await options.isVisible() && await model.isVisible(), 'Settings close shortcut escaped an owned portal');
    assert.equal(await closeHandle.getAttribute('aria-keyshortcuts'), null);
    await page.keyboard.press('Escape');
    await options.waitFor({ state: 'hidden' });
    await focused(page, protocol);
    await page.keyboard.press('Escape');
    await model.waitFor({ state: 'hidden' });
    await focused(page, configure);
    await expectShortcut(page, close, ['Control', 'Alt', 'J']);
    await page.keyboard.press('Control+Alt+j');
    await settings.waitFor({ state: 'hidden' });

    await preferences(page, url, [{ op: 'disable', id: 'openSettings' }]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await launcher.click();
    await settings.waitFor();
    await paint(page);
    assert.equal(await close.getAttribute('aria-keyshortcuts'), null);
    await page.keyboard.down('Control');
    try {
      await paint(page);
      assert.equal(await keycaps(close, 'openSettings').count(), 0);
    } finally { await page.keyboard.up('Control'); }
    await page.keyboard.press('Control+,');
    await page.keyboard.press('Control+Alt+j');
    assert(await settings.isVisible(), 'unbound Settings claimed an old shortcut');
    await close.click();
    await settings.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Settings Close: real remap and unbind reflected in tooltip/ARIA/held keycaps and native dispatch, never tears down a higher modal or owned dropdown; pointer close stays usable');
  } finally { await page.close(); }
}

export async function exerciseGraphlessWorkbenchActions(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1280, height: 820 } });
  const errors = [], writes = [], gitReads = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const now = Date.now();
    const project = { id: 'qa-graphless-project', name: 'QA Graphless workspace', repoPath: projectRoot,
      description: '', instructions: '', pinnedFiles: [], defaultModel: '', detectedDocs: [],
      gitStatus: { isGitRepo: true, branch: 'local-fixture', dirtyCount: 1, ahead: 0, behind: 0 },
      taskCount: 1, createdAt: now, updatedAt: now };
    const tasks = [
      { id: 'qa-graphless-project-task', projectId: project.id, title: 'QA ready task without graph' },
      { id: 'qa-graphless-no-project', projectId: null, title: 'QA ready task without project' },
    ].map(row => ({ ...row, status: 'idle', pinned: false, archived: false, model: '',
      nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now }));
    const gitPath = '/api/projects/' + project.id + '/git-changes';
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        writes.push([route.request().method(), path]);
        return route.fulfill({ status: 409, json: { error: 'Graphless action QA has no network mutation capability' } });
      }
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (path === gitPath) {
        gitReads.push(path);
        return route.fulfill({ json: { changes: [{ path: 'synthetic-diff.txt', status: 'M', staged: false }], diff: '' } });
      }
      if (path === '/api/tasks') return route.fulfill({ json: { tasks } });
      const task = tasks.find(candidate => path === '/api/tasks/' + candidate.id);
      if (task) return route.fulfill({ json: { graph: null, task, project: task.projectId ? project : null,
        messages: [], chatRevision: 0, runs: {} } });
      if (tasks.some(candidate => path.startsWith('/api/tasks/' + candidate.id + '/'))) {
        return route.fulfill({ json: { messages: [], revision: 0 } });
      }
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await preferences(page, url, [
      bind('qa.changes', 'showChanges', 'Alt+Shift+G'),
      bind('toggleAssistant', 'toggleAssistant', 'Alt+Shift+M'),
    ]);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const openTask = async task => {
      if (task.projectId) {
        const action = button(sidebar, task.title);
        if (!(await action.isVisible())) await button(sidebar, project.name).click();
        await action.click();
      } else {
        // The sidebar intentionally displays project-grouped tasks only.
        // Search Everywhere is the actual entry point for a projectless task.
        await button(sidebar, 'Search Everywhere').click();
        const palette = page.getByRole('dialog', { name: 'Search Everywhere', exact: true });
        await palette.getByRole('combobox', { name: 'Search commands, projects, tasks, or nodes…', exact: true }).fill(task.title);
        await palette.getByRole('option', { name: task.title, exact: true }).click();
        await palette.waitFor({ state: 'hidden' });
      }
      const title = button(page, 'Rename: ' + task.title);
      await title.waitFor();
    };
    await openTask(tasks[0]);
    const changes = button(page, 'Changes');
    const drawer = page.getByRole('dialog', { name: 'Changes & Checkpoints', exact: true });
    assert.equal(await changes.isDisabled(), false, 'ready registered project without a graph cannot open Changes');
    assert.equal(await button(page, 'Open canvas').count(), 1);
    await changes.focus();
    await expectShortcut(page, changes, ['Alt', 'Shift', 'G']);
    await expectPreview(page, changes, 'showChanges', ['Alt', 'Shift'], ['Alt', 'Shift', 'G']);
    for (const open of [() => changes.click(), async () => { await changes.focus(); await page.keyboard.press('Enter'); },
      async () => { await changes.focus(); await page.keyboard.press('Alt+Shift+g'); }]) {
      const before = gitReads.length;
      await open();
      await drawer.waitFor();
      const git = drawer.getByRole('button', { name: /^Working tree \(1\)$/ });
      await git.waitFor();
      assert.equal(await git.getAttribute('aria-pressed'), 'true');
      await drawer.getByText('synthetic-diff.txt', { exact: true }).waitFor();
      assert.equal(gitReads.length, before + 1);
      await button(drawer, 'Close').click();
      await drawer.waitFor({ state: 'hidden' });
    }

    await button(page, 'Open canvas').click();
    const canvas = page.locator('[data-canvas-workspace-surface]');
    const canvasOpen = button(canvas, 'Open chat');
    const chatHeader = button(page, 'Chat');
    const closeChat = page.locator('[data-shortcut-scope="assistant"]').getByRole('button', { name: 'Close', exact: true });
    await canvasOpen.waitFor();
    assert.equal(await chatHeader.getAttribute('aria-pressed'), 'false');
    await canvasOpen.focus();
    await expectShortcut(page, canvasOpen, ['Alt', 'Shift', 'M']);
    await expectPreview(page, canvasOpen, 'toggleAssistant', ['Alt', 'Shift'], ['Alt', 'Shift', 'M']);
    await page.keyboard.press('Alt+Shift+m');
    await closeChat.waitFor();
    assert.equal(await chatHeader.getAttribute('aria-pressed'), 'true');
    if (await canvasOpen.count()) {
      assert(await canvasOpen.isDisabled(), 'open chat action erroneously still advertised its one-way action');
      assert.equal(await canvasOpen.getAttribute('aria-keyshortcuts'), null);
    }
    await closeChat.focus();
    await expectShortcut(page, closeChat, ['Alt', 'Shift', 'M']);
    await expectTooltip(page, closeChat, 'Close', ['Alt', 'Shift', 'M']);
    await expectPreview(page, closeChat, 'toggleAssistant', ['Alt', 'Shift'], ['Alt', 'Shift', 'M']);

    await button(sidebar, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.waitFor();
    await page.keyboard.press('Alt+Shift+m');
    assert(await settings.isVisible());
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    assert(await closeChat.isVisible(), 'the Chat shortcut escaped a foreground Settings modal');
    await closeChat.focus();
    await page.keyboard.press('Alt+Shift+m');
    await closeChat.waitFor({ state: 'hidden' });
    assert.equal(await chatHeader.getAttribute('aria-pressed'), 'false');
    await canvasOpen.click();
    await closeChat.waitFor();
    await closeChat.click();
    await closeChat.waitFor({ state: 'hidden' });

    await openTask(tasks[1]);
    assert(await changes.isDisabled(), 'no legitimate graph or workspace still exposes Changes');
    assert.equal(await changes.getAttribute('aria-keyshortcuts'), null);
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    try { assert.equal(await keycaps(changes, 'showChanges').count(), 0); }
    finally { await page.keyboard.up('Shift'); await page.keyboard.up('Alt'); }
    await page.keyboard.press('Alt+Shift+g');
    await paint(page);
    assert.equal(await drawer.count(), 0);
    assert.deepEqual(gitReads, [gitPath, gitPath, gitPath]);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Graphless registered task: actual Changes pointer/Enter/rebound key load only exact synthetic Project Git; one-way Open Chat/Close advertise truthful bindings and do not affect a foreground modal; missing project blocks Changes');
  } finally { await page.close(); }
}
