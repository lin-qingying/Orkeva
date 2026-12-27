import assert from 'node:assert/strict';
import { exerciseNodeInspectorActions, exerciseShortInspectorAppend, fakeInspectorKeymap, watchNodeComposerFirstFocus } from './node-inspector-actions-browser.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focusEquals = target => target.evaluate(element => element === document.activeElement);
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

async function nodeTitle(page, { url, task, node, canvas }) {
  const wrapper = canvas.getByTestId('rf__node-' + node.id);
  await wrapper.click();
  const details = page.getByRole('region', { name: 'Node details', exact: true });
  await details.getByRole('tab', { name: 'Config', exact: true }).click();
  const field = details.getByRole('textbox', { name: 'Node title', exact: true });
  assert.equal(await field.count(), 1);
  const original = await field.inputValue();
  assert.equal(original, node.title);

  const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id) + '/nodes/' + encodeURIComponent(node.id);
  const patches = [];
  const intercept = route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patches.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: 'Synthetic node title write not persisted' } });
  };
  await page.route(endpoint, intercept);
  const cdp = await page.context().newCDPSession(page);
  try {
    const prefix = 'QA inspector title (never persisted) ';
    for (const key of ['Enter', 'Escape']) {
      await field.fill(prefix);
      await field.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await field.inputValue(), prefix + '中');
      await page.keyboard.press(key);
      await paint(page);
      assert.deepEqual(patches, [], 'provisional ' + key + ' persisted the actual inspector title');
      assert((await field.inputValue()).startsWith(key === 'Enter' ? prefix + '中' : prefix));
      assert(await focusEquals(field), 'provisional ' + key + ' moved focus out of the actual inspector field');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }

    for (const [suffix, commit] of [['enter', () => field.press('Enter')], ['blur', () => page.keyboard.press('Tab')]]) {
      const draft = prefix + suffix;
      const before = patches.length;
      await field.fill(draft);
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === endpoint && res.request().method() === 'PATCH'),
        commit(),
      ]);
      assert.equal(response.status(), 409);
      await paint(page);
      assert.equal(patches.length, before + 1, 'explicit title ' + suffix + ' sent duplicate writes');
      assert.deepEqual(patches.at(-1), { title: draft });
      assert.equal(await field.inputValue(), draft);
      assert.equal(await focusEquals(field), false, 'explicit title ' + suffix + ' did not use native blur');
    }
    assert.equal(patches.length, 2);
    const prompt = details.getByRole('textbox', { name: 'Node prompt', exact: true });
    await focused(page, prompt);
    await page.keyboard.press('Tab'); // Native blur of the untouched neighboring field.
    await paint(page);
    assert.equal(patches.length, 2, 'leaving an untouched prompt silently replayed a rejected title write');
  } finally {
    await cdp.detach();
    await page.unroute(endpoint, intercept);
  }
}

async function paneContextMenu(page, { url, task, canvas }) {
  const pane = canvas.locator('.react-flow__pane');
  const blank = await pane.evaluate(element => {
    const rect = element.getBoundingClientRect();
    for (const y of [.18, .28, .43, .58, .69]) for (const x of [.35, .55, .72, .18]) {
      const candidate = { x: rect.left + x * rect.width, y: rect.top + y * rect.height };
      if (element.ownerDocument.elementFromPoint(candidate.x, candidate.y) === element) return candidate;
    }
  });
  assert(blank, 'fixture has no hit-tested blank canvas point');
  const menu = page.getByRole('menu', { name: 'Create node here', exact: true });
  const items = menu.getByRole('menuitem');
  const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id) + '/nodes';
  const creations = [];
  const intercept = route => {
    if (route.request().method() !== 'POST') return route.continue();
    creations.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: 'Synthetic canvas context action must only open a draft' } });
  };
  await page.route(endpoint, intercept);
  try {
    await page.mouse.click(blank.x, blank.y, { button: 'right' });
    await menu.waitFor();
    assert.equal(await items.count(), 19, 'shared menu lost a supported node type');
    assert.equal(await menu.getByRole('group').count(), 4);
    await focused(page, items.first());
    await page.keyboard.press('ArrowDown');
    await focused(page, items.nth(1));
    await page.keyboard.press('End');
    await focused(page, items.last());
    await page.keyboard.press('Home');
    await focused(page, items.first());
    const sidebarVisible = await page.locator('#workbench-sidebar').isVisible();
    await page.keyboard.press('Control+B');
    await paint(page);
    assert.equal(await page.locator('#workbench-sidebar').isVisible(), sidebarVisible, 'canvas context menu let global sidebar toggle through');
    assert(await menu.isVisible());
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await focused(page, canvas);

    await page.keyboard.press('ContextMenu');
    await menu.waitFor();
    await focused(page, items.first());
    await page.keyboard.press('Tab');
    await menu.waitFor({ state: 'hidden' });
    assert(await canvas.evaluate(el => el.ownerDocument.activeElement !== el.ownerDocument.body),
      'closing the canvas menu by Tab marooned focus on the document body');
    await page.keyboard.press('Shift+Tab');
    await focused(page, canvas);
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await focused(page, menu.getByRole('menuitem', { name: 'Code', exact: true }));
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    const composer = page.getByRole('dialog', { name: 'Create canvas node', exact: true });
    await composer.waitFor();
    assert.deepEqual(creations, [], 'choosing a node type from the context menu created a node before confirmation');
    const kinds = composer.getByRole('group', { name: 'Node type', exact: true });
    const code = button(kinds, 'Code'), tool = button(kinds, 'Live Tool');
    const field = (role, name) => composer.getByRole(role, { name, exact: true });
    assert.equal(await code.getAttribute('aria-pressed'), 'true');
    await tool.click();
    assert.equal(await tool.getAttribute('aria-pressed'), 'true');
    assert.equal(await code.getAttribute('aria-pressed'), 'false');
    assert.equal(await field('textbox', 'Title').count(), 1);
    assert.equal(await field('textbox', 'Command (optional)').count(), 1);
    const software = field('combobox', 'Software tool');
    await software.click();
    const options = page.getByRole('listbox', { name: 'Software tool', exact: true });
    assert.equal(await options.getByRole('option', { name: 'Terminal', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowDown');
    assert.equal(await software.getAttribute('aria-activedescendant'),
      await options.getByRole('option', { name: 'Browser', exact: true }).getAttribute('id'));
    await page.keyboard.press('Enter');
    await options.waitFor({ state: 'hidden' });
    assert.match(await software.ariaSnapshot(), /combobox "Software tool"[^\n]*Browser/);
    assert.equal(await field('textbox', 'Target URL').count(), 1);
    await button(kinds, 'Asset Card').click();
    const artifact = field('combobox', 'Artifact kind');
    await artifact.click();
    const artifactOptions = page.getByRole('listbox', { name: 'Artifact kind', exact: true });
    await artifactOptions.waitFor();
    await page.keyboard.press('Escape');
    await artifactOptions.waitFor({ state: 'hidden' });
    await focused(page, artifact);
    assert.equal(await field('textbox', 'Initial content (Markdown)').count(), 1);
    const decision = button(kinds, 'Decision');
    await decision.click();
    assert.equal(await decision.getAttribute('aria-pressed'), 'true');
    assert.equal(await field('textbox', 'Options (one per line)').count(), 1);
    assert.equal(await field('textbox', 'Decision question').count(), 1);
    await page.keyboard.press('Escape');
    await composer.waitFor({ state: 'hidden' });
    await focused(page, canvas);
    assert.deepEqual(creations, []);
  } finally { await page.unroute(endpoint, intercept); }
}

export async function exerciseCanvasEditing(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    const tasks = await page.request.get(url + '/api/tasks');
    assert(tasks.ok(), await tasks.text());
    const task = (await tasks.json()).tasks.find(item => item.title === 'Action buttons QA task');
    assert(task, 'earlier isolated action test did not create its dormant canvas');
    const projects = await page.request.get(url + '/api/projects');
    assert(projects.ok(), await projects.text());
    const project = (await projects.json()).projects.find(item => item.id === task.projectId);
    assert(project);
    const response = await page.request.get(url + '/api/tasks/' + encodeURIComponent(task.id));
    assert(response.ok(), await response.text());
    const { graph } = await response.json();
    const node = graph.nodes.find(item => item.title === 'SQLite action buttons QA');
    assert(node, 'isolated action test did not create its dormant test node');
    await fakeInspectorKeymap(page, url);
    await watchNodeComposerFirstFocus(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const row = button(sidebar, task.title);
    if (!(await row.isVisible())) await button(sidebar, project.name).click();
    await row.click();
    const canvas = page.getByRole('region', { name: 'Canvas', exact: true });
    await button(canvas, 'Add node').waitFor();
    await paneContextMenu(page, { url, task, canvas });
    await exerciseNodeInspectorActions(page, { url, task, node, canvas });
    await nodeTitle(page, { url, task, node, canvas });
    await exerciseShortInspectorAppend(browser, { url, task, project, node });
    assert.deepEqual(errors, []);
    console.log('Canvas editing: true inspector title IME Enter/Escape and one explicitly intercepted write per deliberate close; shared 19-option canvas menu, named node form fields and exposed selection, keyboard/pointer/focus without leaked shortcuts or node creation');
  } finally { await page.close(); }
}
