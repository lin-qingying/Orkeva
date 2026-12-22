import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

async function addItems(page, cdp, draft, text) {
  const launch = button(page, 'Add items');
  const popup = page.getByRole('dialog', { name: 'Add items', exact: true });
  const queryName = 'Type to filter items';
  const input = popup.getByRole('combobox', { name: queryName, exact: true });
  const list = popup.getByRole('listbox', { name: 'Available items', exact: true });
  const opt = name => list.getByRole('option', { name, exact: true });
  const expect = name => expectComboboxOption(page, cdp, { input, list, result: opt(name), name, queryName });
  const image = 'Add image';
  const file = 'Add file';
  const chooser = page.getByRole('dialog', { name: 'Select file', exact: true });
  const sidebar = page.locator('#workbench-sidebar');
  // Observe the browser event before the popup adds its owning capture
  // listener; production is allowed to stop the Escape from propagating.
  await page.evaluate(queryName => {
    window.__orkevaPopupEscapeRepeat = null;
    window.addEventListener('keydown', function capture(event) {
      if (event.key !== 'Escape' || !event.repeat) return;
      window.removeEventListener('keydown', capture, true);
      window.__orkevaPopupEscapeRepeat = {
        key: event.key,
        repeat: event.repeat,
        trusted: event.isTrusted,
        originalTarget: event.target === document.activeElement && event.target.getAttribute('aria-label') === queryName,
      };
    }, true);
  }, queryName);

  await launch.click();
  assert.equal(await launch.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await launch.getAttribute('aria-controls'), await popup.getAttribute('id'));
  await expect(image);
  await page.keyboard.press('ArrowDown');
  await expect(file);
  await page.keyboard.press('ArrowUp');
  await expect(image);
  await opt(file).hover();
  await expect(file);
  const sidebarShown = await sidebar.isVisible();
  await page.keyboard.press('Control+b');
  await paint(page);
  assert.equal(await sidebar.isVisible(), sidebarShown, 'attachment popover let a global sidebar shortcut through');
  await expect(file);

  await page.keyboard.type('not an available attachment type');
  await popup.getByRole('status').filter({ hasText: /^No matches$/ }).waitFor();
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await page.keyboard.press('Enter');
  assert.equal(await chooser.count(), 0, 'an empty attachment search launched the picker');
  await page.keyboard.press('Tab');
  const clear = button(popup, 'Clear');
  await focused(page, clear);
  await page.keyboard.press('Shift+Tab');
  await focused(page, input);
  await page.keyboard.press('Escape');
  assert.equal(await input.inputValue(), '');
  await paint(page);
  await page.keyboard.press('Tab');
  await popup.waitFor({ state: 'hidden' });
  assert(await page.evaluate(() => document.activeElement !== document.body), 'attachment popover Tab dropped focus');

  await launch.click();
  await focused(page, input);
  await page.keyboard.type('add ');
  await cdp.send('Input.imeSetComposition', { text: 'file', selectionStart: 4, selectionEnd: 4 });
  assert.equal(await input.inputValue(), 'add file');
  await expect(file);
  await page.keyboard.press('Enter');
  await paint(page);
  assert.equal(await chooser.count(), 0, 'IME confirmation triggered attachment selection');
  assert(await popup.isVisible());
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await input.fill('file');
  await page.keyboard.down('Escape');
  try {
    assert.equal(await input.inputValue(), '');
    assert(await popup.isVisible(), 'the original Escape skipped the query-clearing state');
    await focused(page, input);
    await page.keyboard.down('Escape');
    await paint(page);
    assert.deepEqual(await page.evaluate(() => window.__orkevaPopupEscapeRepeat), {
      key: 'Escape', repeat: true, trusted: true, originalTarget: true,
    });
    assert(await popup.isVisible(), 'auto-repeating the same held Escape closed the cleared popup');
    await focused(page, input);
  } finally { await page.keyboard.up('Escape'); }
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await focused(page, launch);
  assert.equal(await draft.inputValue(), text);

  await launch.click();
  await expect(image);
  await page.keyboard.press('ArrowDown');
  await expect(file);
  await page.keyboard.press('Enter');
  await popup.waitFor({ state: 'hidden' });
  await chooser.waitFor();
  await page.keyboard.press('Escape');
  await chooser.waitFor({ state: 'hidden' });
  assert.equal(await draft.inputValue(), text);
}

async function projectDropdown(page, cdp, { url, draft, text, projectRoot }) {
  const candidateName = 'QA 中文项目选择';
  const candidatePath = path.join(projectRoot, 'qa project dropdown fixture');
  await mkdir(candidatePath);
  const seed = await page.request.post(url + '/api/projects', {
    data: { name: candidateName, repoPath: candidatePath },
  });
  assert(seed.ok(), await seed.text());
  await page.reload({ waitUntil: 'domcontentloaded' }); // Load the genuinely registered fixture.
  await draft.fill(text);
  const launcher = button(page, 'Select project');
  const dialog = page.getByRole('dialog', { name: 'Select project', exact: true });
  const input = dialog.getByRole('combobox', { name: 'Search projects', exact: true });
  const list = dialog.getByRole('listbox', { name: 'Projects', exact: true });
  const create = button(dialog, 'New project');
  const selected = list.getByRole('option', { name: candidateName, exact: true });
  const mode = page.getByRole('button', { name: /^(Autopilot|Plan first)$/ });
  const sidebar = page.locator('#workbench-sidebar');
  const open = async () => { await launcher.click(); await focused(page, input); };

  await open();
  await page.keyboard.press('Tab');
  await focused(page, create);
  const sidebarVisible = await sidebar.isVisible();
  await page.keyboard.down('Control');
  try {
    await paint(page);
    assert.equal(await page.locator('[data-shortcut-visible=true]').evaluateAll(nodes =>
      nodes.filter(node => !node.closest('[role="dialog"]')).length), 0,
    'held Control inside Project dropdown displayed background command keycaps');
    await page.keyboard.press('b');
    await paint(page);
    assert.equal(await sidebar.isVisible(), sidebarVisible, 'Project dropdown let Ctrl+B toggle the background sidebar');
    await focused(page, create);
  } finally { await page.keyboard.up('Control'); }

  await page.keyboard.press('Shift+Tab');
  await focused(page, input);
  await page.keyboard.press('Tab');
  await focused(page, create);
  await page.keyboard.press('Tab');
  await dialog.waitFor({ state: 'hidden' });
  await focused(page, mode);
  assert.equal(await draft.inputValue(), text);

  await page.keyboard.press('Shift+Tab');
  await focused(page, launcher);
  // Learn the real predecessor with the popup closed. Reverse exit must
  // continue from the launcher, not from the body portal's DOM position.
  await page.keyboard.press('Shift+Tab');
  const predecessor = await page.evaluateHandle(() => document.activeElement);
  try {
    assert(await predecessor.evaluate(element => element && element !== document.body));
    await page.keyboard.press('Tab');
    await focused(page, launcher);
    await page.keyboard.press('Enter');
    await focused(page, input);
    await page.keyboard.press('Shift+Tab');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(element => element === document.activeElement, predecessor);
  } finally { await predecessor.dispose(); }

  const priorSelection = await launcher.innerText();
  await open();
  for (const key of ['Enter', 'Escape']) {
    await input.fill('');
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    assert.equal(await input.inputValue(), '中');
    await selected.waitFor();
    assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'));
    await page.keyboard.press(key);
    await paint(page);
    assert(await dialog.isVisible(), 'composing ' + key + ' dismissed the real project dropdown');
    await focused(page, input);
    assert.equal(await launcher.innerText(), priorSelection, 'provisional candidate switched project');
    assert.equal(await page.getByRole('dialog', { name: 'Select folder', exact: true }).count(), 0);
    assert.equal(await draft.inputValue(), text);
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await focused(page, launcher);
  assert(await launcher.evaluate(el => {
    const css = getComputedStyle(el);
    return el.matches(':focus-visible') && (
      css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) > 0 || css.boxShadow !== 'none'
    );
  }), 'Escape returned focus to the project launcher without a visible keyboard cue');

  await open();
  await input.fill(candidateName);
  await selected.waitFor();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await focused(page, launcher);
  assert.equal((await launcher.innerText()).trim(), candidateName);
  assert.equal(await draft.inputValue(), text);

  const projectsNow = await page.request.get(url + '/api/projects').then(res => res.json());
  await open();
  await page.keyboard.press('Tab');
  await focused(page, create);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  const chooser = page.getByRole('dialog', { name: 'Select folder', exact: true });
  await chooser.waitFor();
  await button(chooser, 'Cancel').click();
  await chooser.waitFor({ state: 'hidden' });
  await focused(page, launcher);
  assert.equal((await launcher.innerText()).trim(), candidateName);
  assert.equal(await draft.inputValue(), text);
  const after = await page.request.get(url + '/api/projects').then(res => res.json());
  assert.deepEqual(after.projects.map(item => item.id).sort(), projectsNow.projects.map(item => item.id).sort(),
    'launching and cancelling a real New project chooser created a project');
  console.log('Project dropdown: native forward/reverse Tab, isolated shortcuts and hints, IME without selection, exact visible focus restore, actual project selection and cancelled folder chooser');
}

async function projectFiles(page, cdp, { url, draft, text, project, files }) {
  await button(page, 'Select project').click();
  const projectMenu = page.getByRole('dialog', { name: 'Select project', exact: true });
  await projectMenu.getByRole('option').filter({ has: page.getByText(project.name, { exact: true }) }).click();
  await projectMenu.waitFor({ state: 'hidden' });
  const queryName = 'Search repository files…';
  const input = page.getByRole('combobox', { name: queryName, exact: true });
  const list = page.getByRole('listbox', { name: 'Project files', exact: true });
  const opt = name => list.getByRole('option', { name, exact: true });
  const expect = name => expectComboboxOption(page, cdp, { input, list, result: opt(name), name, queryName });
  const browse = button(page, 'Browse project files…');
  const open = async () => {
    await draft.fill(text);
    await draft.press('End');
    await draft.press('@');
    await focused(page, input);
    await input.fill('qa-popover-');
    await opt(files[0]).waitFor();
    await opt(files[1]).waitFor();
  };

  await open();
  const activeId = await input.getAttribute('aria-activedescendant');
  const firstId = await opt(files[0]).getAttribute('id');
  const secondId = await opt(files[1]).getAttribute('id');
  const initiallySelected = firstId === activeId ? files[0] : secondId === activeId ? files[1] : undefined;
  assert(initiallySelected);
  await expect(initiallySelected);
  const next = files.find(file => file !== initiallySelected);
  await page.keyboard.press('ArrowDown');
  await expect(next);
  await page.keyboard.press('ArrowUp');
  await expect(initiallySelected);
  await opt(next).hover();
  await expect(next);
  const sidebarShown = await page.locator('#workbench-sidebar').isVisible();
  await page.keyboard.press('Control+b');
  await paint(page);
  assert.equal(await page.locator('#workbench-sidebar').isVisible(), sidebarShown, 'file results leaked a global sidebar shortcut');
  await expect(next);

  await page.keyboard.press('Tab');
  await focused(page, button(page, 'Close file search'));
  await page.keyboard.press('Tab');
  await focused(page, browse);
  await page.keyboard.press('Tab');
  await input.waitFor({ state: 'hidden' });
  assert(await page.evaluate(() => document.activeElement !== document.body), 'file autocomplete Tab lost focus');
  assert.equal(await draft.inputValue(), text);
  await open();
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await focused(page, draft);

  await open();
  await input.press('End');
  await cdp.send('Input.imeSetComposition', { text: 'alpha', selectionStart: 5, selectionEnd: 5 });
  assert.equal(await input.inputValue(), 'qa-popover-alpha');
  await expect(files[0]);
  await page.keyboard.press('Enter');
  await paint(page);
  assert(await input.isVisible(), 'project-file IME confirmation selected the result');
  assert.equal(await button(page, files[0]).count(), 0);
  assert.equal(await input.inputValue(), 'qa-popover-alpha');
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });

  await open();
  await page.keyboard.press('Control+Enter');
  const chooser = page.getByRole('dialog', { name: 'Select file', exact: true });
  await chooser.waitFor();
  await chooser.getByRole('option', { name: files[0], exact: true }).waitFor();
  await button(chooser, 'Cancel').click();
  await chooser.waitFor({ state: 'hidden' });
  await focused(page, draft);
  assert.equal(await draft.inputValue(), text);

  await open();
  const target = files[1];
  await opt(target).hover();
  await expect(target);
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === url + '/api/workspace/picker' && res.request().method() === 'POST'
      && res.request().postDataJSON()?.action === 'select'),
    page.keyboard.press('Enter'),
  ]);
  assert(response.ok(), await response.text());
  assert.deepEqual(response.request().postDataJSON(), {
    action: 'select', mode: 'file', projectId: project.id, relativePath: target,
  });
  const selected = await response.json();
  assert.equal(selected.status, 'selected');
  assert.equal(selected.relativePath, target);
  await input.waitFor({ state: 'hidden' });
  await button(page, target).waitFor();
  await focused(page, draft);
  assert.equal(await draft.inputValue(), text);
}

export async function exerciseComposerPopovers(browser, { url, projectRoot }) {
  const files = ['qa-popover-alpha.txt', 'qa-popover-beta.txt'];
  await Promise.all(files.map(file => writeFile(path.join(projectRoot, file), 'synthetic composer popover fixture\n', { flag: 'wx' })));
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [], unexpected = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    await page.route(url + '/api/tasks**', route => {
      if (route.request().method() === 'GET') return route.continue();
      unexpected.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 409, json: { error: 'Composer popup fixture may never dispatch a task or tool' } });
    });
    const projects = await page.request.get(url + '/api/projects');
    assert(projects.ok(), await projects.text());
    // The earlier real Rename test may change the user-facing name. Resolve
    // this owned fixture by its registered root, then use the live UI label.
    const project = (await projects.json()).projects.find(item => path.relative(projectRoot, item.repoPath) === '');
    assert(project, 'earlier isolated browser gate did not register the temporary project');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const draft = page.getByPlaceholder(/Describe your goal/);
    const text = 'Preserve the composer draft ';
    await draft.fill(text);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Accessibility.enable');
    try {
      await addItems(page, cdp, draft, text);
      await projectDropdown(page, cdp, { url, draft, text, projectRoot });
      await projectFiles(page, cdp, { url, draft, text, project, files });
    } finally { await cdp.detach(); }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('Composer popovers: actual Chromium AX/options, keyboard and pointer, IME, controlled Tab/return focus, local scoped @ selection, no task or tool dispatch');
  } finally { await page.close(); }
}
