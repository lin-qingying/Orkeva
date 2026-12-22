import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const pathOf = request => new URL(request.url()).pathname;
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exerciseInlineCommit(page, { url, project }) {
  const originalTitle = 'Synthetic rename before';
  const seeded = await page.request.post(url + '/api/tasks', { data: { projectId: project.id, title: originalTitle } });
  assert(seeded.ok(), await seeded.text());
  const { task } = await seeded.json();
  const configuration = await page.request.get(url + '/api/settings');
  assert(configuration.ok(), await configuration.text());
  const defaultPatterns = (await configuration.json()).settings.guardrails.blockedCommandPatterns;
  const marker = 'qa-fixture-marker-not-an-executable-pattern';
  assert(!defaultPatterns.includes(marker));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'PATCH') writes.push({ route: pathOf(request), patch: request.postDataJSON() });
  });
  const editor = page.getByRole('textbox').and(page.locator('[data-context-actions] input[type="text"]'));
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Rename', exact: true }) });
  const taskRow = button(page, originalTitle);
  if (!(await taskRow.isVisible())) await button(page, project.name).click();

  const cdp = await page.context().newCDPSession(page);
  const compositionSafe = async (field, draft, route) => {
    const before = writes.length;
    for (const key of ['Enter', 'Escape']) {
      await field.fill(draft);
      await field.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await field.inputValue(), draft + '中');
      await page.keyboard.press(key);
      await paint(page);
      assert(await field.isVisible(), 'composing ' + key + ' dismissed the active editor for ' + route);
      const retained = await field.inputValue();
      assert(retained.startsWith(key === 'Enter' ? draft + '中' : draft),
        'composing ' + key + ' discarded the draft for ' + route);
      assert.equal(writes.length, before, 'composing ' + key + ' emitted a PATCH for ' + route);
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
  };
  const submission = (route, act) => Promise.all([
    page.waitForResponse(response => pathOf(response) === route && response.request().method() === 'PATCH'),
    act(),
  ]);
  try {
    const rename = async (row, route, property, old, value) => {
      await row.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      await editor.waitFor();
      assert.equal(await editor.inputValue(), old);
      await compositionSafe(editor, value, route);
      await editor.fill(value);
      const [saved] = await submission(route, () => editor.press('Enter'));
      assert(saved.ok(), await saved.text());
      await editor.waitFor({ state: 'hidden' });
      await button(page, value).waitFor();
      assert.deepEqual(writes.filter(write => write.route === route).map(write => write.patch), [{ [property]: value }]);
    };
    await rename(taskRow, '/api/tasks/' + task.id, 'title', originalTitle, 'Synthetic task rename after');
    await rename(button(page, project.name), '/api/projects/' + project.id, 'name', project.name, 'Synthetic project rename after');

    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settings, 'Canvas & Execution').click();
    const pattern = settings.getByPlaceholder(/^Add pattern/);
    const path = '/api/settings';
    await compositionSafe(pattern, marker, path);
    await pattern.fill(marker);
    const [saved] = await submission(path, () => pattern.press('Enter'));
    assert(saved.ok(), await saved.text());
    const actual = (await saved.json()).settings.guardrails.blockedCommandPatterns;
    assert.deepEqual(actual, [...defaultPatterns, marker]);
    await settings.getByText(marker, { exact: true }).waitFor();
    assert.equal(await pattern.inputValue(), '');
    assert.deepEqual(writes.filter(write => write.route === path).map(write => write.patch.guardrails?.blockedCommandPatterns), [actual]);
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
  } finally { await cdp.detach(); }
  console.log('Inline commits: real task/project Rename and inert protected-pattern marker retain actual IME candidates on Enter/Escape; deliberate plain Enter writes once per editor');
}
