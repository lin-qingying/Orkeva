import assert from 'node:assert/strict';
import { hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const focused = async (page, target) => page.waitForFunction(
  node => node === document.activeElement, await target.elementHandle());
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const heldDelete = scope => scope.locator('[data-shortcut-command="deleteEdge"][data-shortcut-visible="true"]');

export async function watchNodeComposerFirstFocus(page) {
  await page.addInitScript(() => {
    const seen = new WeakSet();
    window.__inspectorQANodeComposerFirstFocus = [];
    window.addEventListener('focusin', event => {
      const dialog = event.target.closest?.('[role="dialog"]');
      const types = dialog?.querySelector('[role="group"][aria-label="Node type"]');
      if (!types || seen.has(dialog)) return;
      seen.add(dialog);
      const label = document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent;
      const type = types.querySelector('button[aria-pressed="true"]')?.textContent?.trim();
      const title = [...dialog.querySelectorAll('input[aria-labelledby]')].find(input =>
        input.getAttribute('aria-labelledby')?.split(/\s+/).some(id => document.getElementById(id)?.textContent === 'Title'))?.value;
      window.__inspectorQANodeComposerFirstFocus.push({ label, type, title });
    }, true);
  });
}

async function verifyFirstComposerFocus(page, composer, selectedKind) {
  const label = await composer.evaluate(element =>
    element.ownerDocument.getElementById(element.getAttribute('aria-labelledby'))?.textContent);
  const first = await page.evaluate(() => window.__inspectorQANodeComposerFirstFocus.at(-1));
  assert.deepEqual(first, { label, type: selectedKind, title: selectedKind },
    'the new node dialog first received focus with another opening’s draft state');
}

export async function fakeInspectorKeymap(page, url) {
  const settingsUrl = url + '/api/settings';
  const response = await page.request.get(settingsUrl);
  assert(response.ok(), await response.text());
  const { settings: original } = await response.json();
  const keymap = {
    ...original.keymap, version: 1,
    user: [
      { op: 'bind', binding: { id: 'deleteEdge', commandId: 'deleteEdge', scope: 'canvas', combo: 'Alt+J', priority: 640 } },
      { op: 'disable', id: 'deleteEdge.backward' },
    ],
  };
  await page.route(settingsUrl, route => route.request().method() === 'GET'
    ? route.fulfill({ json: { settings: { ...original, locale: 'en-US', keymap } } })
    : route.fulfill({ status: 409, json: { error: 'Inspector shortcut fixture does not persist preferences' } }));
}

export async function exerciseNodeInspectorActions(page, { url, task, node, canvas }) {
  const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id);
  const writes = [];
  const taskAPI = candidate => String(candidate).startsWith(endpoint + '/');
  const intercept = route => {
    const request = route.request();
    if (request.method() === 'GET') return route.continue();
    writes.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() });
    return route.fulfill({ status: 409, json: { error: 'Inspector QA may only open or cancel drafts' } });
  };
  await page.route(taskAPI, intercept);
  try {
    const fixtureNode = canvas.getByTestId('rf__node-' + node.id);
    const ordinary = page.getByRole('region', { name: 'Node details', exact: true });
    const expanded = page.getByRole('dialog', { name: 'Node details', exact: true });
    const expand = button(ordinary, 'Expand focus view');
    const append = button(expanded, 'Append');
    const modalDelete = button(expanded, 'Delete node');
    const menu = page.getByRole('menu', { name: 'Append', exact: true });
    const items = menu.getByRole('menuitem');
    const confirm = page.getByRole('dialog', { name: 'Delete node', exact: true });
    const sidebar = page.locator('#workbench-sidebar');
    const expectNoWrites = () => assert.deepEqual(writes, [], 'inspector action unexpectedly wrote a node/edge or dispatched execution');
    const titleFor = target => target.evaluate(element =>
      element.ownerDocument.getElementById(element.getAttribute('aria-describedby'))?.textContent);

    await fixtureNode.click();
    await expand.focus();
    await page.keyboard.press('Enter');
    await expanded.waitFor();
    await focused(page, button(expanded, 'Close focus view'));
    for (let step = 0; step < 8 && !(await append.evaluate(node => node === document.activeElement)); ++step) {
      await page.keyboard.press('Tab');
    }
    await focused(page, append);
    await page.keyboard.press('Enter');
    const appendPopup = page.locator('[data-node-append-picker]');
    if (await appendPopup.isVisible() && await menu.count() === 0) {
      const focusedName = await page.evaluate(() => document.activeElement?.textContent?.trim());
      assert.fail('Append opened visible markup, but no named menu owned keyboard focus (still ' + JSON.stringify(focusedName) + ')');
    }
    await menu.waitFor();
    assert.equal(await items.count(), 19);
    for (const name of ['Engineering & Code', 'Creative & Media', 'Artifact Entities', 'Live Tools & Collab']) {
      assert.equal(await menu.getByRole('group', { name, exact: true }).count(), 1);
    }
    await focused(page, items.first());
    await page.keyboard.press('ArrowDown');
    await focused(page, items.nth(1));
    await page.keyboard.press('End');
    await focused(page, items.last());
    await page.keyboard.press('Home');
    await focused(page, items.first());
    const visibleSidebar = await sidebar.isVisible();
    await page.keyboard.press('Control+B');
    await page.keyboard.press('Alt+j');
    await paint(page);
    assert.equal(await sidebar.isVisible(), visibleSidebar);
    assert(await menu.isVisible(), 'global/canvas shortcuts closed the expanded owned menu');
    assert.equal(await confirm.count(), 0, 'delete shortcut escaped Append');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await focused(page, append);

    await page.keyboard.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('Tab');
    await menu.waitFor({ state: 'hidden' });
    await focused(page, modalDelete);
    await paint(page);
    assert.equal(await modalDelete.getAttribute('aria-keyshortcuts'), null,
      'expanded modal advertises a disabled outside canvas shortcut');
    await page.keyboard.down('Alt');
    try {
      await paint(page);
      assert.equal(await heldDelete(expanded).count(), 0);
    } finally { await page.keyboard.up('Alt'); }
    await page.keyboard.press('Alt+j');
    await paint(page);
    assert.equal(await confirm.count(), 0, 'canvas Delete ran from the expanded modal');
    await page.keyboard.press('Shift+Tab');
    await focused(page, append);

    await page.keyboard.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await focused(page, menu.getByRole('menuitem', { name: 'Code', exact: true }));
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    const composer = page.getByRole('dialog', { name: 'Append downstream node (from ' + node.title + ')', exact: true });
    await composer.waitFor();
    await verifyFirstComposerFocus(page, composer, 'Code');
    assert.equal(await button(composer.getByRole('group', { name: 'Node type', exact: true }), 'Code').getAttribute('aria-pressed'), 'true');
    const draft = composer.getByRole('textbox', { name: 'Title', exact: true });
    await page.waitForFunction(input => input.value === 'Code', await draft.elementHandle());
    expectNoWrites();
    await button(composer, 'Cancel').click();
    await composer.waitFor({ state: 'hidden' });
    await focused(page, append);
    assert(await expanded.isVisible(), 'canceling a downstream draft closed its owning node details');
    await page.keyboard.press('Escape');
    await expanded.waitFor({ state: 'hidden' });
    await focused(page, expand);

    const deleteNode = button(ordinary, 'Delete node');
    await deleteNode.focus();
    await page.waitForFunction(element => element.getAttribute('aria-keyshortcuts') === 'Alt+J', await deleteNode.elementHandle());
    await deleteNode.hover();
    const tooltip = page.locator('[role="tooltip"]').filter({ hasText: /^Delete node \(/ });
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /Alt\s*\+\s*J/);
    assert.doesNotMatch(await tooltip.innerText(), /Backspace/);
    await page.keyboard.down('Alt');
    try {
      const badge = heldDelete(deleteNode);
      await badge.waitFor();
      assert.match(await badge.innerText(), /Alt\s*\+\s*J/);
    } finally { await page.keyboard.up('Alt'); }
    await paint(page);
    assert.equal(await heldDelete(deleteNode).count(), 0);
    await page.keyboard.press('Delete');
    await paint(page);
    assert.equal(await confirm.count(), 0, 'old direct Delete key remained active alongside the replacement');

    const confirmTargetThenCancel = async () => {
      await confirm.waitFor();
      const description = await titleFor(confirm);
      assert(description?.startsWith('“' + node.title + '” '), 'same node was not the confirmed delete target');
      assert.match(description, /removes the node and all incident context edges/i);
      assert(await fixtureNode.count(), 'opening the confirmation prematurely removed the fixture node');
      expectNoWrites();
      await button(confirm, 'Cancel').click();
      await confirm.waitFor({ state: 'hidden' });
      await focused(page, deleteNode);
    };
    await deleteNode.click();
    await confirmTargetThenCancel();
    await page.keyboard.press('Alt+j');
    await confirmTargetThenCancel();

    await button(ordinary, 'Close node details').click();
    await ordinary.waitFor({ state: 'hidden' });
    await canvas.focus();
    await page.keyboard.press('Alt+j');
    await paint(page);
    assert.equal(await confirm.count(), 0, 'Delete remained executable with no selected node');
    assert.equal(await heldDelete(canvas).count(), 0);
    expectNoWrites();
    const after = await page.request.get(endpoint);
    assert(after.ok(), await after.text());
    assert((await after.json()).graph.nodes.some(candidate => candidate.id === node.id), 'fixture node was not preserved');
    console.log('Node inspector actions: genuine expanded Append owns all 19 choices and native focus; Cancel returns to the exact node, no writes; selected ordinary Delete advertises and honors only effective Alt+J and confirms the same node as pointer');
  } finally { await page.unroute(taskAPI, intercept); }
}

export async function exerciseShortInspectorAppend(browser, { url, task, project, node }) {
  const page = await makeIsolatedPage(browser, url, {
    viewport: { width: 740, height: 360 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
  });
  const mutations = [];
  page.on('pageerror', error => mutations.push(['pageerror', error.message]));
  try {
    const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id);
    await page.route(candidate => String(candidate).startsWith(endpoint + '/'), route => {
      const method = route.request().method();
      if (method === 'GET') return route.continue();
      mutations.push([method, new URL(route.request().url()).pathname]);
      return route.fulfill({ status: 409, json: { error: 'Short Append only opens a dormant draft' } });
    });
    await watchNodeComposerFirstFocus(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const expandSidebar = button(page, 'Expand sidebar');
    const taskRow = button(sidebar, task.title);
    const projectRow = button(sidebar, project.name);
    await projectRow.or(expandSidebar).first().waitFor();
    if (!(await projectRow.isVisible())) await expandSidebar.tap();
    if (!(await taskRow.isVisible())) await projectRow.tap();
    await taskRow.tap();

    const canvas = page.getByRole('region', { name: 'Canvas', exact: true });
    await button(canvas, 'Add node').waitFor();
    await canvas.getByTestId('rf__node-' + node.id).tap();
    const ordinary = page.getByRole('region', { name: 'Node details', exact: true });
    const expanded = page.getByRole('dialog', { name: 'Node details', exact: true });
    await button(ordinary, 'Expand focus view').tap();
    await expanded.waitFor();
    const append = button(expanded, 'Append');
    await append.tap();
    const menu = page.getByRole('menu', { name: 'Append', exact: true });
    const items = menu.getByRole('menuitem');
    const last = menu.getByRole('menuitem', { name: 'Group', exact: true });
    await menu.waitFor();
    await focused(page, items.first());
    await paint(page);
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, matchMedia('(any-pointer: coarse)').matches]), [740, 360, true]);
    assert.equal(await items.count(), 19);
    assert.equal((await hitSamples(last)).hits, 0, 'the short fixture failed to put the real last item below the menu fold');
    const box = await menu.boundingBox();
    assert(box && box.x >= 0 && box.y >= 0 && box.y + box.height <= 360 && box.x + box.width <= 740,
      'Append menu is larger than the actual short viewport');
    assert(await menu.evaluate(node => node.scrollHeight - node.clientHeight > 20), 'short menu did not create a real scroll surface');

    const cdp = await page.context().newCDPSession(page);
    try {
      for (let step = 0; step < 4 && !(await hitSamples(last)).center; ++step) {
        const x = box.x + box.width * 0.66;
        const y0 = box.y + box.height * 0.86;
        const y1 = box.y + box.height * 0.22;
        const before = await menu.evaluate(element => element.scrollTop);
        assert(await menu.evaluate((node, { x, y }) => node.contains(document.elementFromPoint(x, y)), { x, y: y0 }));
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
        for (const fraction of [0.25, 0.5, 0.75, 1]) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * fraction }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForFunction(({ element, before }) => element.scrollTop > before, { element: await menu.elementHandle(), before });
        await paint(page);
      }
    } finally { await cdp.detach(); }
    const hit = await hitSamples(last);
    assert(hit.center && hit.hits >= 6, 'real touch scroll did not expose most of the last menuitem');
    await page.touchscreen.tap((hit.rect.left + hit.rect.right) / 2, (hit.rect.top + hit.rect.bottom) / 2);
    await menu.waitFor({ state: 'hidden' });
    const composer = page.getByRole('dialog', { name: 'Append downstream node (from ' + node.title + ')', exact: true });
    await composer.waitFor();
    await verifyFirstComposerFocus(page, composer, 'Group');
    const group = button(composer.getByRole('group', { name: 'Node type', exact: true }), 'Group');
    await page.waitForFunction(element => element.getAttribute('aria-pressed') === 'true', await group.elementHandle());
    assert.deepEqual(mutations, []);
    await button(composer, 'Cancel').tap();
    await composer.waitFor({ state: 'hidden' });
    await focused(page, append);
    assert.deepEqual(mutations, []);
    console.log('Short coarse Append 740x360: real touch scrolling exposes the final Group of 19 options, actual tap opens only the correct node draft and Cancel restores Append');
  } finally { await page.close(); }
}
