import assert from 'node:assert/strict';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const frames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());
const interceptedError = 'Synthetic form request intercepted before creation';

async function withInterceptedCreates(page, url, routePath, test) {
  const destination = new URL(routePath, url).href;
  const attempts = [];
  const intercept = route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON());
    // A real keyboard/pointer form submission reaches this exact route, but
    // even deliberate fixture attempts never create a project/node or run it.
    return route.fulfill({ status: 409, json: { error: interceptedError } });
  };
  await page.route(destination, intercept);
  try {
    const expectAttempt = async action => {
      const before = attempts.length;
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === destination && res.request().method() === 'POST'),
        action(),
      ]);
      assert.equal(response.status(), 409);
      await frames(page);
      assert.equal(attempts.length, before + 1, routePath + ' did not receive exactly one real form submission');
      return attempts.at(-1);
    };
    await test(attempts, expectAttempt);
  } finally { await page.unroute(destination, intercept); }
}

async function composingFormStaysOpen(page, dialog, field, prefix, attempts) {
  const cdp = await page.context().newCDPSession(page);
  const before = attempts.length;
  try {
    for (const key of ['Enter', 'Escape']) {
      await field.fill(prefix);
      await field.press('End');
      await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
      assert.equal(await field.inputValue(), prefix + '中', 'native composition must reach the real form field');
      await page.keyboard.press(key);
      await frames(page);
      assert.equal(attempts.length, before, 'composing ' + key + ' submitted the native form');
      assert(await dialog.isVisible(), 'composing ' + key + ' dismissed the editor');
      // Native Escape may cancel the candidate, but not the surrounding draft.
      assert((await field.inputValue()).startsWith(key === 'Enter' ? prefix + '中' : prefix),
        'composing ' + key + ' lost the draft or committed it prematurely');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
  } finally { await cdp.detach(); }
}

async function registration(page, url) {
  const add = button(page, 'Add local project');
  await withInterceptedCreates(page, url, '/api/projects', async (attempts, expectAttempt) => {
    await add.click();
    const picker = page.getByRole('dialog', { name: 'Select folder', exact: true });
    await button(picker, 'Select folder').click();
    const form = page.getByRole('dialog', { name: 'Add local project', exact: true });
    const path = form.getByRole('textbox', { name: 'Directory path', exact: true });
    const repoPath = await path.inputValue();
    const name = form.getByRole('textbox', { name: 'Display name', exact: true });
    const description = form.getByRole('textbox', { name: 'Description', exact: true });
    const memo = 'Synthetic project registration draft, never created';
    await description.fill(memo);
    await composingFormStaysOpen(page, form, name, 'Synthetic project IME ', attempts);
    assert.equal(await description.inputValue(), memo);
    assert.equal(await path.inputValue(), repoPath);

    await page.keyboard.press('Tab');
    await focused(page, description);
    await page.keyboard.press('Shift+Tab');
    await focused(page, name);
    assert.deepEqual(attempts, [], 'native Tab navigation submitted registration');

    const create = button(form, 'Create');
    const keyboardName = 'Synthetic project via Enter';
    await name.fill(keyboardName);
    assert.deepEqual(await expectAttempt(() => name.press('Enter')), { repoPath, name: keyboardName, description: memo });
    await form.getByRole('alert').filter({ hasText: interceptedError }).waitFor();
    assert.equal(await name.inputValue(), keyboardName);
    const pointerName = 'Synthetic project via click';
    await name.fill(pointerName);
    assert.deepEqual(await expectAttempt(() => create.click()), { repoPath, name: pointerName, description: memo });
    assert.equal(await description.inputValue(), memo);
    assert.equal(attempts.length, 2);
    await button(form, 'Cancel').click();
    await form.waitFor({ state: 'hidden' });
    await focused(page, add);
  });
}

async function nodeCreation(page, url) {
  const tasks = await page.request.get(url + '/api/tasks');
  assert(tasks.ok(), await tasks.text());
  const { tasks: taskList } = await tasks.json();
  const task = taskList.find(item => item.title === 'Action buttons QA task');
  assert(task, 'the earlier real action-browser gate must own this synthetic canvas');
  const projects = await page.request.get(url + '/api/projects');
  assert(projects.ok(), await projects.text());
  const project = (await projects.json()).projects.find(item => item.id === task.projectId);
  assert(project, 'synthetic canvas fixture is missing its local project');
  const sidebar = page.locator('#workbench-sidebar');
  const ranked = taskList.filter(item => item.projectId === project.id && !item.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const rank = ranked.findIndex(item => item.id === task.id);
  assert(rank >= 0 && rank < 6, 'Action buttons QA task was displaced from the project recent list: rank ' +
    (rank + 1) + '/' + ranked.length + '; ' + JSON.stringify(ranked.map(item => item.title)));
  const projectRow = button(sidebar, project.name);
  await projectRow.waitFor();
  const expanded = await projectRow.getAttribute('aria-expanded');
  assert(['true', 'false'].includes(expanded), 'fixture project is not a real expandable Sidebar row');
  if (expanded === 'false') await projectRow.click();
  assert.equal(await projectRow.getAttribute('aria-expanded'), 'true');
  const taskRow = button(sidebar, task.title);
  await taskRow.waitFor();
  await taskRow.click();

  await withInterceptedCreates(page, url, '/api/tasks/' + encodeURIComponent(task.id) + '/nodes',
    async (attempts, expectAttempt) => {
      const addNode = button(page, 'Add node');
      await addNode.click();
      const form = page.getByRole('dialog', { name: 'Create canvas node', exact: true });
      const title = form.locator('form input[type="text"]');
      const prompt = form.getByPlaceholder(/Describe the exact goal/);
      const create = button(form, 'Create node');
      assert.equal(await title.count(), 1, 'default code composer must have one single-line title');
      const memo = 'Synthetic no-op node prompt, never created or run';
      await prompt.fill(memo);
      const runImmediately = form.getByRole('switch', { name: 'Run immediately after creating', exact: true });
      assert.equal(await runImmediately.getAttribute('aria-checked'), 'false');
      await composingFormStaysOpen(page, form, title, 'Synthetic node IME ', attempts);
      assert.equal(await prompt.inputValue(), memo);

      await page.keyboard.press('Tab');
      await focused(page, prompt);
      await prompt.press('End');
      await page.keyboard.press('Enter');
      assert.equal(await prompt.inputValue(), memo + '\n', 'native textarea Enter should insert a newline, not submit');
      await prompt.fill(memo);
      await page.keyboard.press('Shift+Tab');
      await focused(page, title);
      assert.deepEqual(attempts, [], 'textarea or Tab submitted the canvas form');

      const postTitle = async (value, action) => {
        await title.fill(value);
        const payload = await expectAttempt(action);
        assert.equal(payload.title, value);
        assert.equal(payload.prompt, memo);
        assert.equal(payload.type, 'code');
        assert.equal(payload.autoRun, false);
        assert.equal(await title.inputValue(), value);
      };
      await postTitle('Synthetic node via Enter', () => title.press('Enter'));
      await postTitle('Synthetic node via click', () => create.click());
      assert.equal(attempts.length, 2);
      assert.equal(await prompt.inputValue(), memo);
      await button(form, 'Cancel').click();
      await form.waitFor({ state: 'hidden' });
      await focused(page, addNode);
    });
}

export async function exerciseNativeEditorForms(page, { url }) {
  await registration(page, url);
  await nodeCreation(page, url);
  console.log('Native forms: actual project and node IME Enter/Escape, Tab and multiline edit keep drafts/no POST; deliberate plain Enter and pointer submit exactly once each, intercepted before creation');
}
