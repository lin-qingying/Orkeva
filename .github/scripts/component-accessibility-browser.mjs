import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { exerciseComposerModeReceipt } from './composer-mode-receipt-browser.mjs';
import { exerciseComposerReasoning } from './composer-reasoning-browser.mjs';
import { exerciseInlineCommit } from './inline-commit-browser.mjs';
import { exerciseTransactionalControls } from './transactional-controls-browser.mjs';
import { exerciseNarrowTouchWorkbench, exerciseWinningShortcutPresentation } from './component-responsive-browser.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const draftBox = page => page.getByPlaceholder(/Describe your goal/);
const nextPaint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async target => {
  const element = await target.elementHandle();
  await target.page().waitForFunction(element => document.activeElement === element, element);
};
const inspectTarget = target => target.evaluate(element => {
  const rect = element.getBoundingClientRect();
  const hit = (x, y) => element.contains(document.elementFromPoint(x, y));
  return {
    opacity: Number(getComputedStyle(element).opacity),
    width: Math.round(rect.width), height: Math.round(rect.height),
    centerHit: hit(rect.left + rect.width / 2, rect.top + rect.height / 2),
    lowerRightHit: hit(rect.right - 2, rect.bottom - 2),
  };
});
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWTsAAAAASUVORK5CYII=', 'base64');

async function usePage(browser, url, options, exercise) {
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', ...options });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    await exercise(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function exerciseTouch(page, { url, project, task, title }) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches));
  const projectRow = button(page, project.name);
  await projectRow.tap();
  const row = button(page, title).locator('..');
  const archive = button(row, 'Archive task: ' + title + ' · ' + project.name);
  await archive.scrollIntoViewIfNeeded();
  const archiveHit = await inspectTarget(archive);
  assert(archiveHit.opacity >= 0.9 && archiveHit.centerHit, 'touch Archive was invisible or not hit-testable: ' + JSON.stringify(archiveHit));
  assert(archiveHit.width >= 24 && archiveHit.height >= 24, 'Archive target smaller than 24 CSS px');
  const taskRoute = '/api/tasks/' + task.id;
  const patches = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === taskRoute) patches.push(request.postDataJSON());
  });
  const [archived] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === taskRoute && response.request().method() === 'PATCH'),
    archive.tap(),
  ]);
  assert(archived.ok(), await archived.text());
  await button(page, title).waitFor({ state: 'hidden' });
  assert.deepEqual(patches, [{ archived: true }], 'one visible tap archives exactly the synthetic task');

  const draft = draftBox(page);
  await draft.fill('Keep my touch attachment draft');
  await button(page, 'Add items').tap();
  const imageLabel = 'component-touch-fixture.png';
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('Add image', { exact: true }).tap(),
  ]);
  await chooser.setFiles({ name: imageLabel, mimeType: 'image/png', buffer: onePixelPng });
  const image = page.getByRole('img', { name: imageLabel, exact: true });
  await image.waitFor();
  await page.waitForFunction(element => element.naturalWidth === 1, await image.elementHandle());
  const remove = button(page, 'Remove attachment: ' + imageLabel);
  const removalHit = await inspectTarget(remove);
  assert(removalHit.opacity >= 0.9 && removalHit.centerHit && removalHit.lowerRightHit,
    'touch image removal was invisible or clipped: ' + JSON.stringify(removalHit));
  assert(removalHit.width >= 24 && removalHit.height >= 24, 'image removal target smaller than 24 CSS px');
  await remove.tap();
  await image.waitFor({ state: 'hidden' });
  assert.equal(await draft.inputValue(), 'Keep my touch attachment draft');
  console.log('Coarse pointer targets (CSS px): Archive ' + archiveHit.width + '×' + archiveHit.height
    + ', remove image ' + removalHit.width + '×' + removalHit.height);
}

async function exerciseKeyboard(page, { url, project, alternateProject, task, title }) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const draft = draftBox(page);
  const prompt = 'Do not change the covered composer draft';
  await draft.fill(prompt);
  assert(await page.evaluate(() => matchMedia('(pointer: fine) and (hover: hover)').matches));
  const projectRow = button(page, project.name);
  await projectRow.click();
  const taskButton = button(page, title);
  const archive = button(taskButton.locator('..'), 'Archive task: ' + title + ' · ' + project.name);
  await archive.scrollIntoViewIfNeeded();
  await page.mouse.move(850, 600);
  const desktopHidden = await inspectTarget(archive);
  assert(desktopHidden.opacity === 0 && !desktopHidden.centerHit, 'hidden desktop Archive retained an invisible hit target');
  const rowBox = await taskButton.boundingBox();
  await taskButton.hover();
  const desktopHover = await inspectTarget(archive);
  assert(desktopHover.opacity === 1 && desktopHover.centerHit, 'mouse hover did not reveal the compact Archive control');
  assert.deepEqual(await taskButton.boundingBox(), rowBox, 'revealing a desktop action moved the task row');
  await page.mouse.move(850, 600);
  await taskButton.focus();
  await page.keyboard.press('Tab');
  await focused(archive);
  const desktopFocused = await inspectTarget(archive);
  assert(desktopFocused.opacity === 1 && desktopFocused.centerHit, 'keyboard focus left the Archive action invisible');

  const writes = [];
  page.on('request', request => {
    const route = new URL(request.url()).pathname;
    if (['POST', 'PATCH', 'DELETE'].includes(request.method()) &&
      (route === '/api/settings' || route.startsWith('/api/tasks') || route.startsWith('/api/projects'))) {
      writes.push({ method: request.method(), route });
    }
  });
  const assertBackground = async () => {
    assert.equal(await draft.inputValue({ timeout: 1_000 }), prompt);
    assert.equal(await page.getByRole('combobox', { name: 'Type to filter items', exact: true, includeHidden: true }).count(), 0,
      'a backdrop attachment menu opened');
    assert.equal(await page.getByRole('dialog', { name: 'Select project', exact: true, includeHidden: true }).count(), 0,
      'a backdrop project menu opened');
    assert.deepEqual(writes, [], 'modal/context navigation wrote application data');
  };
  const openSettings = button(page, 'Settings');
  await openSettings.hover();
  const settingsTooltip = page.locator('[role="tooltip"]').filter({ hasText: /^Settings.*Ctrl.*,/i });
  await settingsTooltip.waitFor();
  assert.equal(await openSettings.getAttribute('aria-keyshortcuts'), 'Control+,');
  assert.equal(await openSettings.getAttribute('title'), null, 'Settings has a duplicate native tooltip');
  await openSettings.click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.waitFor();
  const focusIn = scope => scope.evaluate(element => element.contains(document.activeElement));
  await page.waitForFunction(element => element.contains(document.activeElement), await settings.elementHandle());
  assert(await focusIn(settings), 'pointer-opened Settings left focus on the backdrop');
  assert.equal(await settings.getAttribute('aria-modal'), 'true');
  // Programmatic focus on a covered field must also be rejected, rather than
  // trusting only the current browser Tab implementation.
  await draft.evaluate(element => element.focus());
  assert(await focusIn(settings), 'background composer could steal focus from Settings');
  assert.equal(await page.locator('#root').getAttribute('inert'), '');
  await page.keyboard.type(' BACKDROP QA');
  await page.keyboard.press('Tab');
  assert(await focusIn(settings), 'Tab escaped Settings');
  await page.keyboard.press('Enter');
  assert(await focusIn(settings), 'Tab then Enter delivered an action to the backdrop');
  await page.keyboard.press('Shift+Tab');
  assert(await focusIn(settings), 'Shift+Tab escaped Settings');
  await assertBackground();

  await page.setViewportSize({ width: 392, height: 760 });
  const keybindings = button(settings, 'Keybindings');
  await keybindings.hover();
  const tooltip = page.locator('[role="tooltip"]').filter({ hasText: /^Keybindings$/ });
  await tooltip.waitFor();
  assert.equal(await keybindings.getAttribute('title'), null, 'narrow nav still uses a native-only title');
  assert.equal(await tooltip.getAttribute('aria-hidden'), 'true', 'nav label was announced twice');
  assert.equal((await keybindings.innerText()).trim(), '', 'narrow nav should not show overlapping text');
  const bounds = await tooltip.boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 392, 'narrow navigation tooltip is clipped');
  await keybindings.click();
  await settings.getByRole('heading', { name: 'Keybindings', exact: true }).waitFor();
  assert(['page', 'true'].includes(await keybindings.getAttribute('aria-current')), 'active Settings tab is not exposed');
  // Keep genuinely responsive nav covered; provision desktop space to operate
  // the nested shortcut editor with reliable physical input.
  await page.setViewportSize({ width: 1280, height: 820 });
  const more = button(settings, 'More shortcut actions');
  await more.click();
  const shortcutMenu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Shortcut options', exact: true }) });
  await shortcutMenu.waitFor();
  assert(await focusIn(shortcutMenu), 'nested Settings menu did not own focus');
  await page.keyboard.press('Control+,');
  assert(await shortcutMenu.isVisible(), 'Settings toggle closed through a nested menu');
  await page.keyboard.press('Escape');
  await shortcutMenu.waitFor({ state: 'hidden' });
  await focused(more);
  await assertBackground();

  const search = settings.getByRole('textbox', { name: /^Search by command, shortcut/i });
  await search.focus();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    assert.match(await search.inputValue(), /中/u);
    await page.keyboard.press('Escape');
    assert(await settings.isVisible(), 'composing Escape closed Settings');
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  } finally { await cdp.detach(); }
  await search.fill('filePicker.focusLocation');
  const binding = settings.locator('[data-keymap-command="filePicker.focusLocation"] button[data-keymap-binding]').first();
  await binding.click();
  const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
  await editor.waitFor();
  assert(await focusIn(editor), 'nested shortcut dialog did not own focus');
  await page.keyboard.press('Control+,');
  assert(await editor.isVisible(), 'Settings toggle closed through a nested dialog');
  await page.keyboard.press('Tab');
  assert(await focusIn(editor), 'Tab escaped nested shortcut dialog');
  await page.keyboard.press('Shift+Tab');
  assert(await focusIn(editor), 'Shift+Tab escaped nested shortcut dialog');
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await focused(binding);
  await assertBackground();
  await search.focus();
  await page.keyboard.press('Control+,');
  await settings.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#root').getAttribute('inert'), null);
  await focused(openSettings);
  await assertBackground();

  // Start from a real composer opener. Put the backdrop gesture above an
  // application action when the geometry allows it, not a simulated click.
  const settingsTriggerBox = await openSettings.boundingBox();
  assert(settingsTriggerBox, 'Settings trigger is not rendered');
  await draft.click();
  await page.keyboard.press('Control+,');
  await settings.waitFor();
  const backdrop = await settings.evaluate((panel, triggerBox) => {
    const overlay = panel.parentElement;
    const rect = panel.getBoundingClientRect();
    const candidates = [
      { x: triggerBox.x + triggerBox.width / 2, y: triggerBox.y + triggerBox.height / 2 },
      { x: rect.left / 2, y: rect.top + rect.height / 2 },
      { x: rect.left + rect.width / 2, y: rect.top / 2 },
    ];
    return candidates.find(({ x, y }) => document.elementFromPoint(x, y) === overlay);
  }, settingsTriggerBox);
  assert(backdrop, 'could not hit a real Settings backdrop');
  const heading = await settings.getByRole('heading', { level: 2 }).first().boundingBox();
  assert(heading, 'Settings has no visible heading for an inside pointer press');

  // Starting inside and releasing on the backdrop is not a backdrop click.
  await page.mouse.move(heading.x + heading.width / 2, heading.y + heading.height / 2);
  await page.mouse.down();
  await page.mouse.move(backdrop.x, backdrop.y);
  await page.mouse.up();
  await nextPaint(page);
  assert(await settings.isVisible(), 'dragging from inside dismissed Settings');
  await assertBackground();

  await page.mouse.down();
  await nextPaint(page);
  assert(await settings.isVisible(), 'backdrop mousedown dismissed before a completed click');
  assert.equal(await page.locator('#root').getAttribute('inert'), '');
  await page.mouse.up();
  await settings.waitFor({ state: 'hidden' });
  await focused(draft);
  await nextPaint(page);
  assert.equal(await draft.evaluate(element => document.activeElement === element), true, 'backdrop mouseup lost the restored composer focus');
  assert.equal(await page.locator('#root').getAttribute('inert'), null);
  await assertBackground();

  const projectMenu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Project settings', exact: true }) });
  const settingsItem = projectMenu.getByRole('menuitem', { name: 'Project settings', exact: true });
  const fileExplorerItem = projectMenu.getByRole('menuitem', { name: 'Open in File Explorer', exact: true });
  await projectRow.click({ button: 'right' });
  await projectMenu.waitFor();
  await focused(settingsItem);
  await page.keyboard.press('ArrowDown');
  await focused(fileExplorerItem);
  await page.keyboard.press('Escape');
  await projectMenu.waitFor({ state: 'hidden' });
  await focused(projectRow);
  await page.keyboard.press('Shift+F10');
  await projectMenu.waitFor();
  await focused(settingsItem);
  await page.keyboard.press('Escape');
  await projectMenu.waitFor({ state: 'hidden' });
  await focused(projectRow);
  // ContextMenu/Shift+F10 opens the same genuine menu, whose first safe item
  // opens Project settings. Never invoke Explorer, rename, or remove.
  await page.keyboard.press('ContextMenu');
  await projectMenu.waitFor();
  await focused(settingsItem);
  await page.keyboard.press('ArrowDown');
  await focused(fileExplorerItem);
  await page.keyboard.press('Home');
  await focused(settingsItem);
  await page.keyboard.press('Enter');
  await projectMenu.waitFor({ state: 'hidden' });
  const projectSettings = page.getByRole('dialog', { name: 'Project settings', exact: true });
  const projectHeading = projectSettings.getByRole('heading', { name: 'Project settings', exact: true });
  await projectHeading.waitFor();
  const verifyBlocking = async (modal, attemptedBackground) => {
    assert.equal(await modal.getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator('#root').getAttribute('inert'), '');
    assert(await focusIn(modal), 'opened blocking dialog left focus on the workbench');
    await attemptedBackground.evaluate(e => e.focus());
    assert(await focusIn(modal), 'a covered workbench action could steal focus');
    await page.keyboard.press('Tab');
    assert(await focusIn(modal), 'Tab reached the covered workbench');
    await page.keyboard.press('Shift+Tab');
    assert(await focusIn(modal), 'Shift+Tab reached the covered workbench');
    await assertBackground();
  };
  await verifyBlocking(projectSettings, await draft.elementHandle());
  await page.keyboard.press('Escape');
  await projectSettings.waitFor({ state: 'hidden' });
  await focused(projectRow);
  // Repeat through the genuine pointer-opened context menu: Enter must open
  // a modal, not leave focus on the project's workbench popup launcher.
  const coveredNewTask = await button(page, 'New task').elementHandle();
  await projectRow.click({ button: 'right' });
  await projectMenu.waitFor();
  await focused(settingsItem);
  await page.keyboard.press('Enter');
  await projectSettings.waitFor();
  await verifyBlocking(projectSettings, coveredNewTask);
  await page.keyboard.press('Escape');
  await projectSettings.waitFor({ state: 'hidden' });
  await focused(projectRow);

  // With an actual alternate project, the old move surface leaked Tab to
  // Archive. Check that the requested option is real, but never select it.
  const coveredArchive = await archive.elementHandle();
  const taskMenu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Move to project', exact: true }) });
  const move = page.getByRole('dialog', { name: 'Move to project', exact: true });
  const showMove = async () => {
    await taskButton.click({ button: 'right' });
    await taskMenu.getByRole('menuitem', { name: 'Move to project', exact: true }).click();
    await move.waitFor();
  };
  await showMove();
  await button(move, alternateProject.name).waitFor();
  await verifyBlocking(move, coveredArchive);
  await page.keyboard.press('Escape');
  await move.waitFor({ state: 'hidden' });
  await focused(taskButton);

  // Verify a real Enter after an attempted Archive focus, but only once a
  // known non-mutating modal action has proven it still owns the key.
  await showMove();
  const closeMove = button(move, 'Close');
  await closeMove.focus();
  await coveredArchive.evaluate(e => e.focus());
  await focused(closeMove);
  await page.keyboard.press('Enter');
  await move.waitFor({ state: 'hidden' });
  await focused(taskButton);
  assert.equal(writes.filter(write => write.method === 'PATCH' && write.route === '/api/tasks/' + task.id).length, 0,
    'keyboard reached Archive behind Move to project');
  await taskButton.waitFor();
  assert.equal(await page.locator('#root').getAttribute('inert'), null);
  await nextPaint(page);
  await assertBackground();
}

async function exerciseExecutionMode(page, url, touch = false) {
  const draft = draftBox(page);
  const prompt = touch ? 'Keep this touch mode draft' : 'Keep this keyboard mode draft';
  await draft.fill(prompt);
  const menu = page.getByRole('menu', { name: 'Execution mode', exact: true });
  const launch = name => button(page, name);
  const option = name => menu.getByRole('menuitemradio', { name, exact: true });
  const modeWrites = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/settings') {
      modeWrites.push(request.postDataJSON()?.canvas?.executionMode);
    }
  });
  const openState = async (current, initiallyFocused = current) => {
    await menu.waitFor();
    assert.equal(await launch(current).getAttribute('aria-haspopup'), 'menu');
    assert.equal(await launch(current).getAttribute('aria-expanded'), 'true');
    const menuId = await menu.getAttribute('id');
    assert(menuId && await launch(current).getAttribute('aria-controls') === menuId);
    assert.equal(await option(current).getAttribute('aria-checked'), 'true');
    assert.equal(await option(current === 'Autopilot' ? 'Plan first' : 'Autopilot').getAttribute('aria-checked'), 'false');
    await focused(option(initiallyFocused));
  };
  const closedState = async (current, expectedFocus) => {
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await launch(current).getAttribute('aria-expanded'), 'false');
    if (expectedFocus) await focused(expectedFocus);
    assert.equal(await draft.inputValue(), prompt);
  };
  const selectMode = async (act, expected, current) => {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings'
        && response.request().method() === 'PATCH' && response.request().postDataJSON()?.canvas?.executionMode === expected),
      act(),
    ]);
    assert(response.ok(), await response.text());
    assert.equal((await response.json()).settings.canvas.executionMode, expected);
    await closedState(current, launch(current));
  };

  if (touch) {
    await launch('Autopilot').tap();
    await openState('Autopilot');
    const hit = await inspectTarget(option('Plan first'));
    assert(hit.centerHit && hit.height >= 24, 'touch mode option is not a usable target');
    await selectMode(() => option('Plan first').tap(), 'plan_first', 'Plan first');
    assert.deepEqual(modeWrites, ['plan_first']);
    return;
  }

  await launch('Autopilot').click();
  await openState('Autopilot');
  await page.keyboard.press('ArrowDown');
  await focused(option('Plan first'));
  await page.keyboard.press('Home');
  await focused(option('Autopilot'));
  await page.keyboard.press('End');
  await focused(option('Plan first'));
  await page.keyboard.press('Escape');
  await closedState('Autopilot', launch('Autopilot'));
  assert.deepEqual(modeWrites, [], 'escape or navigation changed execution mode');

  // Space uses the native release activation; repeats while held must
  // preserve that exactly-once click without selecting a menu item.
  await launch('Autopilot').evaluate(element => {
    const win = element.ownerDocument.defaultView;
    win.__orkevaSpaceLauncherClicks = 0;
    element.addEventListener('click', event => {
      if (event.isTrusted) win.__orkevaSpaceLauncherClicks += 1;
    });
  });
  await page.keyboard.down('Space');
  try {
    await page.keyboard.down('Space');
    await nextPaint(page);
    assert.equal(await menu.count(), 0, 'Space launcher opened before the native release');
    assert.equal(await page.evaluate(() => window.__orkevaSpaceLauncherClicks), 0);
    assert.deepEqual(modeWrites, []);
  } finally { await page.keyboard.up('Space'); }
  await openState('Autopilot');
  assert.equal(await page.evaluate(() => window.__orkevaSpaceLauncherClicks), 1, 'held Space did not open exactly once on release');
  await page.keyboard.down('ArrowDown');
  try {
    await focused(option('Plan first'));
    await page.keyboard.down('ArrowDown');
    await focused(option('Autopilot')); // A native held arrow still navigates and wraps.
  } finally { await page.keyboard.up('ArrowDown'); }
  await page.keyboard.press('Escape');
  await closedState('Autopilot', launch('Autopilot'));
  assert.deepEqual(modeWrites, [], 'Space or native repeated navigation changed execution mode');

  // Enter moves focus from the real launcher to the checked option while
  // the physical key is still held. Native repeats now belong to that menu
  // item, but must not activate it, persist, or bounce back to the launcher.
  await page.keyboard.down('Enter');
  try {
    await openState('Autopilot');
    await menu.evaluate(element => {
      const win = element.ownerDocument.defaultView;
      win.__orkevaMenuRepeat = null;
      win.addEventListener('keydown', event => {
        win.__orkevaMenuRepeat = { key: event.key, repeat: event.repeat, targetInsideMenu: element.contains(event.target) };
      }, { capture: true, once: true });
    });
    await page.keyboard.down('Enter');
    await nextPaint(page);
    assert.deepEqual(await page.evaluate(() => window.__orkevaMenuRepeat), {
      key: 'Enter', repeat: true, targetInsideMenu: true,
    }, 'test did not dispatch a genuine native repeat to the focused menu item');
    assert(await menu.isVisible(), 'held Enter activated or reopened Execution mode');
    assert.deepEqual(modeWrites, [], 'a native Enter repeat wrote execution mode');
    await focused(option('Autopilot'));
  } finally { await page.keyboard.up('Enter'); }
  await openState('Autopilot');
  assert.deepEqual(modeWrites, [], 'releasing the opener Enter wrote execution mode');
  await page.keyboard.press('ArrowDown');
  await focused(option('Plan first'));
  await selectMode(() => page.keyboard.press('Enter'), 'plan_first', 'Plan first');

  await page.keyboard.press('ArrowUp');
  await openState('Plan first', 'Plan first');
  await page.keyboard.press('Tab');
  await closedState('Plan first', draft);

  await launch('Plan first').click();
  await openState('Plan first');
  await page.keyboard.press('Shift+Tab');
  await closedState('Plan first', button(page, 'Select project'));
  assert.deepEqual(modeWrites, ['plan_first'], 'Tab or Shift+Tab changed execution mode');

  await launch('Plan first').click();
  await openState('Plan first');
  const hit = await inspectTarget(option('Autopilot'));
  assert(hit.centerHit && hit.opacity > 0.9, 'mouse mode option is not visible/hit-testable');
  await selectMode(() => option('Autopilot').click(), 'autopilot', 'Autopilot');
  assert.deepEqual(modeWrites, ['plan_first', 'autopilot']);
}

export async function exerciseComponentAccessibility(browser, { url, projectRoot, alternateProjectRoot }) {
  const desktop = { viewport: { width: 1280, height: 820 } };
  const mobile = { isMobile: true, hasTouch: true, viewport: { width: 900, height: 800 } };
  await usePage(browser, url, desktop, async page => {
    const response = await page.request.get(url + '/api/projects');
    assert(response.ok(), await response.text());
    const { projects } = await response.json();
    const project = projects.find(project => project.repoPath === projectRoot);
    assert(project, 'the existing action-browser gate must create a synthetic local project');
    const alternate = await page.request.post(url + '/api/projects', { data: {
      repoPath: alternateProjectRoot, name: 'Component accessibility alternate fixture',
    } });
    assert(alternate.ok(), await alternate.text());
    const { project: alternateProject } = await alternate.json();
    const title = 'Component accessibility archive fixture';
    const seeded = await page.request.post(url + '/api/tasks', { data: { projectId: project.id, title } });
    assert(seeded.ok(), await seeded.text());
    const { task } = await seeded.json();
    await exerciseKeyboard(page, { url, project, alternateProject, task, title });
    await exerciseExecutionMode(page, url);
    await usePage(browser, url, mobile, async touch => {
      await exerciseTouch(touch, { url, project, task, title });
      await exerciseExecutionMode(touch, url, true);
    });
    await usePage(browser, url, { ...mobile, viewport: { width: 392, height: 760 } },
      narrow => exerciseNarrowTouchWorkbench(narrow, { url, project }));
    await exerciseWinningShortcutPresentation(page);
    await exerciseTransactionalControls(browser, { url, project, usePage });
    // These six persisted synthetic tasks must not displace the earlier
    // Action buttons QA task from the intentionally six-item recent list.
    // The mode test still uses a real separately registered local project.
    const modeRoot = join(alternateProjectRoot, 'isolated mode receipt fixtures');
    await mkdir(modeRoot);
    const modeFixture = await page.request.post(url + '/api/projects', { data: {
      repoPath: modeRoot, name: 'Component mode receipt isolated fixture',
    } });
    assert(modeFixture.ok(), await modeFixture.text());
    const { project: modeProject } = await modeFixture.json();
    assert.notEqual(modeProject.id, project.id);
    await exerciseComposerModeReceipt(browser, { url, project: modeProject, usePage });
    await exerciseComposerReasoning(browser, { url, usePage });
    await usePage(browser, url, desktop, renamePage => exerciseInlineCommit(renamePage, { url, project }));
  });
  console.log('Component accessibility: coarse touch Archive and PNG remove, compact mouse/keyboard actions, narrow Settings and nested focus isolation, desktop right-click and ContextMenu navigation, Project settings/Move to project isolation, execution-mode keyboard/pointer/touch with exact focus restore');
}
