import assert from 'node:assert/strict';
import { exerciseToolWorkbenchInputs } from './tool-workbench-input-browser.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });

async function expectStyledTooltip(page, trigger, label) {
  const expected = label instanceof RegExp ? label : new RegExp('^' + label + '$');
  const tooltip = page.locator('[role="tooltip"]').filter({ hasText: expected });
  await trigger.hover();
  await tooltip.waitFor();
  assert.match((await trigger.getAttribute('data-tooltip-content')) ?? '', expected);
  assert.equal(await tooltip.getAttribute('aria-hidden'), 'true', 'button name/shortcut must not be announced twice');
  assert.notEqual(await trigger.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));
  assert.equal(await trigger.getAttribute('title'), null, label + ' has duplicate native and styled tooltips');
  return tooltip;
}

async function nextPaint(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function exerciseActionButtons(page, { url, projectRoot, requests }) {
  const post = async (route, data) => {
    const response = await page.request.post(url + route, { data });
    assert(response.ok(), await response.text());
    return response.json();
  };

  const addItems = button(page, 'Add items');
  const composer = page.getByPlaceholder(/Describe your goal/);
  await composer.fill('Keep the action buttons test draft');
  const addTooltip = await expectStyledTooltip(page, addItems, 'Add items');
  const filter = page.getByRole('combobox', { name: 'Type to filter items', exact: true });
  assert.equal(await filter.count(), 0, 'hover unexpectedly opened the attachment menu');
  assert.equal(await addItems.getAttribute('aria-expanded'), 'false');
  await addItems.click();
  await filter.waitFor();
  assert.equal(await addItems.getAttribute('aria-expanded'), 'true');
  assert.equal(await filter.count(), 1, 'one click did not open exactly one attachment menu');
  await page.getByText('Add image', { exact: true }).waitFor();
  await page.getByText('Add file', { exact: true }).waitFor();
  await page.mouse.move(800, 240);
  await addTooltip.waitFor({ state: 'hidden' });
  await filter.press('Escape');
  await filter.waitFor({ state: 'hidden' });
  assert.equal(await addItems.getAttribute('aria-expanded'), 'false');
  assert.equal(await composer.inputValue(), 'Keep the action buttons test draft');
  assert.equal(await addItems.evaluate(element => document.activeElement === element), true);

  await page.keyboard.press('Control+,');
  await button(page, 'Keybindings').click();
  const more = button(page, 'More shortcut actions');
  const moreTooltip = await expectStyledTooltip(page, more, 'More shortcut actions');
  const menu = page.getByRole('menu');
  assert.equal(await more.getAttribute('aria-haspopup'), 'menu');
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  await more.click();
  await menu.getByRole('menuitem', { name: 'Shortcut options', exact: true }).waitFor();
  assert.equal(await menu.count(), 1);
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  assert.equal(await more.evaluate(element => document.activeElement === element), true);
  const searchBindings = page.getByRole('textbox', { name: /^Search by command, shortcut/i });
  await searchBindings.fill('filePicker.focusLocation');
  await page.locator('[data-keymap-command="filePicker.focusLocation"] button[data-keymap-binding]').first().click();
  const bindingEditor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  const okBinding = button(bindingEditor, 'OK');
  await okBinding.waitFor();
  assert.equal(await okBinding.getAttribute('data-tooltip-content'), 'OK');
  // Opening Dialog animates its containing layer. Compare the actual button
  // layout in that layer, not a viewport snapshot mid-transform.
  const buttonLayout = () => okBinding.evaluate(b => [b.offsetLeft, b.offsetTop, b.offsetWidth, b.offsetHeight]);
  const idleOkBounds = await buttonLayout();
  assert.equal(await okBinding.locator('kbd').count(), 0, 'idle recorder misleadingly advertised Enter');
  await button(bindingEditor, 'First stroke').click();
  await okBinding.locator('kbd').waitFor({ state: 'visible' });
  assert.equal(await okBinding.getAttribute('data-tooltip-content'), 'OK (Enter)');
  assert.deepEqual(await buttonLayout(), idleOkBounds, 'arming capture moved the OK pointer target');
  assert.equal(await okBinding.locator('kbd').evaluate(k => getComputedStyle(k).pointerEvents), 'none');
  await page.keyboard.press('Tab');
  await okBinding.locator('kbd').waitFor({ state: 'hidden' });
  assert.equal(await okBinding.getAttribute('data-tooltip-content'), 'OK');
  await page.keyboard.press('Escape');
  await bindingEditor.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await moreTooltip.waitFor({ state: 'hidden' });

  // Seed only local dormant fixtures, then use the actual canvas and Workbench
  // UI to execute the query. Empty dbPath means the isolated runner DB is
  // opened read-only by the production server, never a host/user database.
  const { project } = await post('/api/projects', { name: 'Action buttons QA project', repoPath: projectRoot });
  const taskTitle = 'Action buttons QA task';
  const { task } = await post('/api/tasks', { projectId: project.id, title: taskTitle });
  const nodes = '/api/tasks/' + task.id + '/nodes';
  const nodeTitle = 'SQLite action buttons QA';
  const { node } = await post(nodes, {
    title: nodeTitle, type: 'tool', nodeKind: 'tool', autoRun: false,
    position: { x: 100, y: 100 }, toolConfig: { toolKind: 'database' },
  });
  // Reload the sidebar's once-loaded tasks, then use its normal click routes.
  await page.reload({ waitUntil: 'domcontentloaded' });
  const taskRow = button(page, taskTitle);
  if (!(await taskRow.isVisible())) await button(page, project.name).click();
  await taskRow.click();

  const zoomIn = button(page, 'Zoom in');
  const zoomOut = button(page, 'Zoom out');
  const zoomLocator = '.react-flow__viewport';
  const zoom = () => page.locator(zoomLocator).evaluate(
    element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a);
  const waitZoom = expected => page.waitForFunction(({ selector, expected }) => {
    const transform = getComputedStyle(document.querySelector(selector)).transform;
    return Math.abs(new DOMMatrixReadOnly(transform).a - expected) < 0.002;
  }, { selector: zoomLocator, expected });
  // Two outward steps move away from the upper bound. One inward click must
  // undo exactly one of them (not two handler calls hidden by a zoom clamp).
  await zoomOut.waitFor();
  const initial = await zoom();
  await zoomOut.click();
  const intermediate = initial / 1.2;
  await waitZoom(intermediate);
  await zoomOut.click();
  await waitZoom(intermediate / 1.2);
  await expectStyledTooltip(page, zoomIn, 'Zoom in');
  await zoomIn.click();
  await waitZoom(intermediate);
  await nextPaint(page);
  assert(Math.abs(await zoom() - intermediate) < 0.005, 'one Zoom in click did not perform exactly one step');

  // The text footer also opens the workbench; exercise the migrated node icon.
  const openWorkbenchLabel = 'Open workbench: ' + nodeTitle;
  const openWorkbench = button(page.getByTestId('rf__node-' + node.id).getByRole('group', { name: 'Tool actions: ' + nodeTitle, exact: true }), openWorkbenchLabel);
  await expectStyledTooltip(page, openWorkbench, openWorkbenchLabel);
  await openWorkbench.click();
  const workbench = page.getByRole('dialog', { name: nodeTitle, exact: true });
  await workbench.waitFor();
  assert.equal(await workbench.getAttribute('aria-modal'), 'true');
  assert.equal(await page.locator('#root').getAttribute('inert'), '', 'SQLite workbench did not cover the canvas');
  await page.waitForFunction(element => element.contains(document.activeElement), await workbench.elementHandle());
  const run = button(workbench, 'Run SQL');
  const editor = workbench.getByRole('textbox', { name: 'SQL query', exact: true });
  await editor.waitFor();
  const pathField = workbench.getByRole('textbox', { name: 'SQLite file', exact: true });
  await pathField.click();
  assert.equal(await run.getAttribute('aria-keyshortcuts'), null);
  await expectStyledTooltip(page, run, 'Run SQL');
  await page.keyboard.down('Control');
  try {
    assert.equal(await run.locator('kbd').count(), 0);
    await page.keyboard.press('Enter');
  } finally { await page.keyboard.up('Control'); }
  await editor.click();
  assert.equal(await run.getAttribute('aria-keyshortcuts'), 'Control+Enter Meta+Enter');
  await expectStyledTooltip(page, run, /^Run SQL .*Ctrl.*Enter/i);
  const atRest = await run.boundingBox();
  for (const [key, label] of [['Control', /Ctrl.*Enter/i], ['Meta', /(?:Meta|Win|Cmd|⌘).*Enter/i]]) {
    await page.keyboard.down(key);
    try {
      const cap = run.locator('kbd');
      await cap.waitFor({ state: 'visible' });
      assert.match((await cap.innerText()).replace(/\s+/g, ''), label);
      assert.deepEqual(await run.boundingBox(), atRest, 'held editor keycap moved Run SQL');
    } finally { await page.keyboard.up(key); }
    await run.locator('kbd').waitFor({ state: 'hidden' });
  }
  const command = 'SELECT 42 AS qa_answer;';
  const nodeRoute = nodes + '/' + node.id;
  const runRoute = nodeRoute + '/tool/run';
  const runs = () => requests.filter(request => request.route === runRoute);
  assert.equal(runs().length, 0, 'unrelated SQLite file input ran a query');
  let composingWrites = 0;
  const countNodeChanges = request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === nodeRoute) composingWrites++;
  };
  await editor.fill(command);
  const cdp = await page.context().newCDPSession(page);
  page.on('request', countNodeChanges);
  try {
    await editor.press('End');
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    assert.match(await editor.inputValue(), /中/u, 'Chromium composition was not active in the query editor');
    assert.equal(await run.getAttribute('aria-keyshortcuts'), null);
    await editor.press('Control+Enter');
    await nextPaint(page);
    assert.equal(composingWrites, 0, 'composing with Ctrl+Enter began a SQL run by writing the node');
    assert.equal(runs().length, 0, 'composing with Ctrl+Enter sent a real SQL request');
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  } finally {
    page.off('request', countNodeChanges);
    await cdp.detach();
  }

  await editor.fill(command);
  const [executed] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === runRoute && response.request().method() === 'POST'),
    editor.press('Control+Enter'),
  ]);
  assert(executed.ok(), await executed.text());
  await workbench.getByRole('columnheader', { name: 'qa_answer', exact: true }).waitFor();
  await workbench.getByRole('cell', { name: '42', exact: true }).waitFor();
  assert.deepEqual(runs().map(request => request.body.sql), [command], 'one Ctrl+Enter must run one query');

  let laterWrites = 0;
  const recordWrite = request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === nodeRoute) laterWrites++;
  };
  page.on('request', recordWrite);
  const waitRun = () => page.waitForResponse(response =>
    new URL(response.url()).pathname === runRoute && response.request().method() === 'POST');
  const settled = async () => page.waitForFunction(element => !element.disabled, await run.elementHandle());
  try {
    await settled();
    for (const keys of ['Control+Shift+Enter', 'Meta+Shift+Enter', 'Control+Meta+Enter']) {
      await editor.press(keys);
      await nextPaint(page);
      assert.equal(laterWrites, 0, keys + ' wrote the SQL node despite its advertised exact shortcut');
      assert.equal(runs().length, 1, keys + ' ran a query despite its extra modifiers');
    }
    const heldQuery = 'SELECT 43 AS one_held_query;';
    await editor.fill(heldQuery);
    await page.keyboard.down('Control');
    try {
      const [response] = await Promise.all([waitRun(), page.keyboard.down('Enter')]);
      assert(response.ok(), await response.text());
      await workbench.getByRole('cell', { name: '43', exact: true }).waitFor();
      await settled();
      // A second CDP down for the still-held physical Enter has repeat=true.
      // Wait until the first request settled so the busy button can't hide a bug.
      await page.keyboard.down('Enter');
      await nextPaint(page);
      assert.equal(laterWrites, 1, 'held Enter repeated the node write after the first query settled');
      assert.deepEqual(runs().map(request => request.body.sql), [command, heldQuery]);
    } finally {
      await page.keyboard.up('Enter');
      await page.keyboard.up('Control');
    }
    const metaQuery = 'SELECT 44 AS meta_confirmation;';
    await editor.fill(metaQuery);
    const [meta] = await Promise.all([waitRun(), editor.press('Meta+Enter')]);
    assert(meta.ok(), await meta.text());
    await workbench.getByRole('cell', { name: '44', exact: true }).waitFor();
    assert.equal(laterWrites, 2);
    assert.deepEqual(runs().map(request => request.body.sql), [command, heldQuery, metaQuery]);
  } finally { page.off('request', recordWrite); }

  await page.keyboard.press('Escape');
  await workbench.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#root').getAttribute('inert'), null);
  await page.waitForFunction(element => document.activeElement === element, await openWorkbench.elementHandle());
  await exerciseToolWorkbenchInputs(page, { url, project });
  console.log('Action buttons: actual composer + menu and draft, styled tooltips without native or AT duplicate, shortcut settings menu, canvas zoom step, and one real read-only SQLite Ctrl+Enter with Chromium composition suppression');
}
