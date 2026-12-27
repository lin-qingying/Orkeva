import assert from 'node:assert/strict';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const center = async locator => {
  const box = await locator.boundingBox();
  assert(box && box.width > 0 && box.height > 0, 'test control has no visible geometry');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const ownsHit = async (locator, point) => locator.evaluate((element, { x, y }) =>
  element.contains(element.ownerDocument.elementFromPoint(x, y)), point);

export async function exerciseTooltipHitTesting(browser, { url }) {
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
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const sidebar = page.locator('#workbench-sidebar');
    const taskButton = button(sidebar, task.title);
    if (!(await taskButton.isVisible())) await button(sidebar, project.name).click();
    await taskButton.click();
    const canvas = button(page, 'Add node');
    await canvas.waitFor();
    const draft = page.getByPlaceholder(/Describe your goal/);
    const search = button(page, 'Search Everywhere');
    const next = button(sidebar, 'New task');
    const tooltip = page.locator('[role=tooltip]').filter({ hasText: /^Search Everywhere/ });

    // At the exact reported coordinates the old popup swallowed the click
    // between these adjacent real workbench actions. No force or DOM click.
    await next.evaluate(element => {
      window.__orkevaTooltipNeighborEvents = [];
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        element.addEventListener(type, event => {
          window.__orkevaTooltipNeighborEvents.push({ type, trusted: event.isTrusted });
        }, { once: true });
      }
    });
    const first = await center(search);
    const second = await center(next);
    await page.mouse.move(first.x, first.y);
    await tooltip.waitFor();
    await page.mouse.move(second.x, second.y, { steps: 8 });
    assert(await ownsHit(next, second), 'the visible Search Everywhere tooltip intercepted the adjacent New task');
    await page.mouse.down();
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => window.__orkevaTooltipNeighborEvents), [
      { type: 'pointerdown', trusted: true }, { type: 'pointerup', trusted: true }, { type: 'click', trusted: true },
    ]);
    await canvas.waitFor({ state: 'hidden' });
    await draft.waitFor(); // Actual ordinary route changed; no task was submitted or created.

    const searchOnWelcome = await center(search);
    await page.mouse.move(searchOnWelcome.x, searchOnWelcome.y);
    await tooltip.waitFor();
    const content = await center(tooltip);
    assert.equal(await tooltip.evaluate(el => getComputedStyle(el).pointerEvents), 'none',
      'passive hover help still captures pointer events');
    assert.equal(await ownsHit(tooltip, content), false, 'popup text owns the real hit target instead of underlying UI');
    await page.mouse.move(content.x, content.y, { steps: 6 });
    // Stay over the help beyond tooltip's leave-to-enter grace period.
    await page.waitForTimeout(250);
    assert(await tooltip.isVisible(), 'moving to the tooltip from its trigger dismissed it early');
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('dialog', { name: 'Search Everywhere', exact: true }).count(), 0);

    await page.mouse.move(900, 140);
    for (let i = 0; i < 36 && !await search.evaluate(el => document.activeElement === el); i++) {
      await page.keyboard.press('Shift+Tab');
    }
    assert(await search.evaluate(el => document.activeElement === el && el.matches(':focus-visible')),
      'keyboard traversal could not focus Search Everywhere');
    await tooltip.waitFor();
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    assert(await search.evaluate(el => document.activeElement === el), 'dismissing help lost keyboard focus');
    assert.deepEqual(errors, []);
    console.log('Tooltip hit testing: physical Search Everywhere → neighboring New task delivers one trusted click and normal navigation; tooltip remains hoverable and keyboard-dismissible');
  } finally { await page.close(); }
}
