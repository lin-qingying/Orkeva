import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const focused = async (page, target) => page.waitForFunction(
  element => document.activeElement === element, await target.elementHandle());
const viewports = [
  { width: 1280, height: 820, touch: false },
  { width: 740, height: 360, touch: false },
  { width: 667, height: 320, touch: true },
  { width: 392, height: 760, touch: true },
  { width: 320, height: 730, touch: true, collapse: true },
];

async function sampleHit(target, side = 'center') {
  return target.evaluate((element, side) => {
    const rect = element.getBoundingClientRect();
    const edge = Math.min(5, rect.width / 4);
    const x = side === 'right' ? rect.right - edge : side === 'left' ? rect.left + edge : rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    const nearest = document.elementFromPoint(x, y);
    return { x, y, hit: element.contains(nearest), nearest: nearest?.closest('button')?.getAttribute('aria-label'),
      inViewport: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
        rect.right <= innerWidth && rect.bottom <= innerHeight };
  }, side);
}

export async function exerciseTitleBarHitTargets(browser, { url }) {
  for (const { width, height, touch, collapse } of viewports) {
    const page = await browser.newPage({
      locale: 'en-US', viewport: { width, height }, reducedMotion: 'reduce',
      hasTouch: touch, isMobile: touch, deviceScaleFactor: 1,
    });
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
      assert(task, 'missing dormant synthetic canvas task');
      const projects = await page.request.get(url + '/api/projects');
      assert(projects.ok(), await projects.text());
      const project = (await projects.json()).projects.find(item => item.id === task.projectId);
      assert(project);
      const edits = [];
      const editRoute = url + '/api/tasks/' + encodeURIComponent(task.id);
      await page.route(editRoute, route => {
        if (route.request().method() !== 'PATCH') return route.continue();
        edits.push(route.request().postDataJSON());
        return route.fulfill({ status: 409, json: { error: 'TitleBar hit test never saves the synthetic draft' } });
      });

      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const interact = async target => touch ? await target.tap() : await target.click();
      const at = async ({ x, y }) => touch ? await page.touchscreen.tap(x, y) : await page.mouse.click(x, y);
      const sidebar = page.locator('#workbench-sidebar');
      const expand = button(page, 'Expand sidebar'), hide = button(page, 'Collapse sidebar');
      await hide.or(expand).first().waitFor();
      if (!(await hide.isVisible())) await interact(expand);
      await hide.waitFor();
      const row = button(sidebar, task.title);
      if (!(await row.isVisible())) await interact(button(sidebar, project.name));
      await interact(row);
      await button(page, 'Add node').waitFor();
      if (collapse) {
        await interact(hide);
        await expand.waitFor();
      } else {
        assert(await hide.isVisible(), 'the intended open sidebar was not visible');
      }
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches]),
        [width, height, touch]);
      const renameName = 'Rename: ' + task.title;
      const rename = button(page, renameName);
      const chat = button(page, 'Chat');
      const editing = page.getByRole('textbox', { name: renameName, exact: true });
      const initiallyPressed = await chat.getAttribute('aria-pressed');
      assert(['true', 'false'].includes(initiallyPressed));
      for (const side of ['center', 'right']) {
        const hit = await sampleHit(rename, side);
        assert(hit.inViewport && hit.hit,
          width + '×' + height + ' Rename ' + side + ' is physically obstructed: ' + JSON.stringify(hit));
        await at(hit);
        await focused(page, editing);
        assert.equal(await editing.inputValue(), task.title);
        assert.equal(await chat.getAttribute('aria-pressed'), initiallyPressed, 'activating Rename toggled adjacent Chat');
        await page.keyboard.press('Escape');
        await editing.waitFor({ state: 'hidden' });
        await focused(page, rename);
      }
      for (const [index, side] of ['center', 'left'].entries()) {
        const hit = await sampleHit(chat, side);
        assert(hit.inViewport && hit.hit,
          width + '×' + height + ' Chat ' + side + ' is physically obstructed: ' + JSON.stringify(hit));
        await at(hit);
        const expected = index === 0 ? String(initiallyPressed === 'false') : initiallyPressed;
        await page.waitForFunction(({ element, expected }) =>
          element.getAttribute('aria-pressed') === expected, { element: await chat.elementHandle(), expected });
        assert.equal(await editing.count(), 0, 'activating Chat opened the adjacent Rename editor');
      }
      assert.deepEqual(edits, [], 'testing the real task-title draft wrote or replayed a title');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
  console.log('TitleBar: actual Rename and Chat center/near-edge produce the intended actions at 1280, 740×360, 667×320, 392 open and 320 collapsed; no title write');
}
