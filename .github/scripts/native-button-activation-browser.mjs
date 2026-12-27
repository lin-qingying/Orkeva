import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

async function enterRepeatProof(page, buttonName) {
  await page.evaluate(buttonName => {
    window.__orkevaNativeRepeat = null;
    window.addEventListener('keydown', function capture(event) {
      if (event.key !== 'Enter' || !event.repeat) return;
      window.removeEventListener('keydown', capture, true);
      window.__orkevaNativeRepeat = {
        key: event.key, repeat: event.repeat, trusted: event.isTrusted,
        targetIsLauncher: event.target === document.activeElement &&
          event.target.closest('button')?.getAttribute('aria-label') === buttonName,
      };
    }, true);
  }, buttonName);
}
const checkRepeat = async page => assert.deepEqual(await page.evaluate(() => window.__orkevaNativeRepeat), {
  key: 'Enter', repeat: true, trusted: true, targetIsLauncher: true,
});

export async function exerciseNativeButtonActivation(browser, { url, projectRoot }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    const response = await page.request.get(url + '/api/projects');
    assert(response.ok(), await response.text());
    const project = (await response.json()).projects.find(entry => entry.repoPath === projectRoot);
    assert(project, 'no isolated action fixture project');
    const start = 'Native activation QA title';
    const end = 'Native activation QA title committed once';
    const seed = await page.request.post(url + '/api/tasks', { data: { projectId: project.id, title: start } });
    assert(seed.ok(), await seed.text());
    const { task } = await seed.json();
    const endpoint = url + '/api/tasks/' + encodeURIComponent(task.id);
    const seedNode = await page.request.post(endpoint + '/nodes', {
      data: { title: 'Native activation dormant QA node', type: 'code', autoRun: false, position: { x: 120, y: 96 } },
    });
    assert(seedNode.ok(), await seedNode.text());
    const titleWrites = [];
    await page.route(endpoint, route => {
      const request = route.request();
      if (request.method() !== 'PATCH') return route.continue();
      const patch = request.postDataJSON();
      titleWrites.push(patch);
      if (titleWrites.length === 1 && Object.keys(patch).length === 1 && patch.title === end) {
        return route.continue(); // Exactly one intended update to this disposable fixture.
      }
      return route.fulfill({ status: 409, json: { error: 'Unexpected fixture title mutation blocked' } });
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const row = button(sidebar, start);
    if (!(await row.isVisible())) await button(sidebar, project.name).click();
    await row.click();
    await button(page, 'Add node').waitFor();
    const before = button(page, 'Rename: ' + start);
    const after = button(page, 'Rename: ' + end);
    const editor = page.getByRole('textbox', { name: /^Rename: Native activation QA title/ });
    await before.click();
    await focused(page, editor);
    await editor.fill(end);
    const saved = page.waitForResponse(res => res.url() === endpoint && res.request().method() === 'PATCH');
    void saved.catch(() => {});
    await page.keyboard.down('Enter');
    try {
      const result = await saved;
      assert(result.ok(), await result.text());
      assert.equal((await result.json()).task.title, end);
      await editor.waitFor({ state: 'hidden' });
      await focused(page, after);
      const restored = await after.elementHandle();
      await enterRepeatProof(page, 'Rename: ' + end);
      await page.keyboard.down('Enter');
      await paint(page);
      await checkRepeat(page);
      assert.equal(await editor.count(), 0, 'the held Enter clicked the restored title launcher and reopened Rename');
      assert(await restored.evaluate(element => element.isConnected && document.activeElement === element),
        'the held Enter moved focus off the restored title launcher');
      assert.deepEqual(titleWrites, [{ title: end }]);
    } finally { await page.keyboard.up('Enter'); }

    // A normal native Space still activates the ordinary (non-popup)
    // launcher on release. Then Escape cancels this unchanged local draft.
    await page.keyboard.down('Space');
    try {
      await page.keyboard.down('Space');
      await paint(page);
      assert.equal(await editor.count(), 0, 'native Space activated before release');
    } finally { await page.keyboard.up('Space'); }
    await focused(page, editor);
    assert.equal(await editor.inputValue(), end);
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    await focused(page, after);
    assert.deepEqual(titleWrites, [{ title: end }]);

    const chat = button(page, 'Chat');
    const pressed = await chat.getAttribute('aria-pressed');
    assert(['true', 'false'].includes(pressed));
    const changed = String(pressed === 'false');
    const state = async value => page.waitForFunction(({ element, value }) =>
      element.getAttribute('aria-pressed') === value, { element: await chat.elementHandle(), value });
    await chat.focus();
    await chat.evaluate(element => {
      const win = element.ownerDocument.defaultView;
      win.__orkevaChatActivationCount = 0;
      element.addEventListener('click', event => {
        if (event.isTrusted) win.__orkevaChatActivationCount++;
      });
    });
    await page.keyboard.down('Enter');
    try {
      await state(changed);
      await page.keyboard.down('Enter');
      await paint(page);
      assert.equal(await chat.getAttribute('aria-pressed'), changed, 'ordinary Chat button repeated the same held activation');
      assert.equal(await page.evaluate(() => window.__orkevaChatActivationCount), 1);
    } finally { await page.keyboard.up('Enter'); }
    await page.keyboard.press('Enter');
    await state(pressed);
    assert.equal(await page.evaluate(() => window.__orkevaChatActivationCount), 2);
    assert.deepEqual(errors, []);
    console.log('Native button activation: one real accepted title commit, trusted held Enter stays on the restored launcher, Space gets one normal release activation, ordinary Chat activates only on deliberate presses');
  } finally { await page.close(); }
}
