import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function settled(target) {
  await target.evaluate(async element => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    const motion = element.getAnimations().filter(animation => (animation.pending || animation.playState === 'running') &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(motion.map(animation => animation.finished));
    await frame();
  });
}

export async function exerciseSidebarMenuAnchors(browser, { url, projectRoot }) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 870, height: 470 } });
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const now = Date.now();
    const projects = Array.from({ length: 48 }, (_, index) => ({
      id: 'qa-sidebar-project-' + index, name: 'Sidebar menu fixture project ' + (101 + index), repoPath: projectRoot,
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [],
      taskCount: index === 10 ? 2 : 0, createdAt: now + index, updatedAt: now + index,
    }));
    const project = projects[10];
    const tasks = Array.from({ length: 2 }, (_, index) => ({
      id: 'qa-sidebar-task-' + index, projectId: project.id, title: 'Sidebar menu fixture task ' + (101 + index),
      status: 'idle', pinned: false, archived: false, nodeCount: 0, hasGraph: false, model: '',
      createdAt: now + index, updatedAt: now + index,
    }));
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const pathname = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        writes.push([route.request().method(), pathname]);
        return route.fulfill({ status: 409, json: { error: 'Sidebar fixture never writes any records' } });
      }
      if (pathname === '/api/projects') return route.fulfill({ json: { projects } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks } });
      return route.continue();
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const projectRow = button(sidebar, project.name);
    const taskRow = button(sidebar, tasks[0].title);
    const projectScope = projectRow.locator('xpath=ancestor::*[@data-context-actions][1]');
    const taskScope = taskRow.locator('xpath=ancestor::*[@data-context-actions][1]');
    const projectMore = button(projectScope, 'Project actions');
    const taskMore = button(taskScope, 'Task actions');
    const projectMenu = page.getByRole('menu', { name: 'Project actions: ' + project.name, exact: true });
    const taskMenu = page.getByRole('menu', { name: 'Task actions: ' + tasks[0].title, exact: true });
    const stable = button(sidebar, 'New task');
    const scrollbox = sidebar.locator('div.overflow-y-auto').filter({ has: button(page, project.name) });
    await projectRow.waitFor();
    assert.equal(await sidebar.getByRole('button', { name: /^Sidebar menu fixture project [1-9][0-9]+$/ }).count(), 48);
    const arrange = target => scrollbox.evaluate((element, row) => {
      element.scrollTop += row.getBoundingClientRect().top - (element.getBoundingClientRect().top + 88);
    }, target);
    const scrollTop = () => scrollbox.evaluate(node => node.scrollTop);
    const wheel = async delta => {
      const old = await scrollTop();
      const bounds = await scrollbox.boundingBox();
      assert(bounds);
      const point = { x: bounds.x + 12, y: bounds.y + bounds.height / 2 };
      assert(await scrollbox.evaluate((node, { x, y }) => node.contains(document.elementFromPoint(x, y)), point));
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(({ node, old }) => node.scrollTop !== old, { node: await scrollbox.elementHandle(), old });
      await paint(page);
    };
    const open = async (row, more, menu) => {
      await row.hover();
      await more.click();
      await menu.waitFor();
      await settled(menu);
      await focused(page, menu.getByRole('menuitem').first());
      assert.equal(await more.getAttribute('aria-haspopup'), 'menu');
      assert.equal(await more.getAttribute('aria-expanded'), 'true');
      assert.equal(await more.getAttribute('aria-controls'), await menu.getAttribute('id'));
    };
    const closed = async (more, menu) => {
      await menu.waitFor({ state: 'hidden' });
      assert.equal(await more.getAttribute('aria-expanded'), 'false');
      assert.equal(await more.getAttribute('aria-controls'), null);
    };

    await arrange(await projectRow.elementHandle());
    await open(projectRow, projectMore, projectMenu);
    const before = await projectMore.boundingBox();
    const menuBefore = await projectMenu.boundingBox();
    assert(before && menuBefore && (await hitSamples(projectMore)).center);
    await wheel(24);
    const scrolled = await scrollTop();
    await projectRow.hover(); // A contextual fine-pointer ellipsis is painted while its row is hovered.
    assert.equal(await scrollTop(), scrolled, 'the hover should not move the still-visible row');
    assert((await hitSamples(projectMore)).center, 'modest wheel accidentally clipped the project ellipsis');
    await settled(projectMenu);
    const after = await projectMore.boundingBox();
    const menuAfter = await projectMenu.boundingBox();
    assert(after && menuAfter && before.y - after.y >= 16);
    assert(Math.abs((menuAfter.y - menuBefore.y) - (after.y - before.y)) <= 2, 'visible project menu stayed at its old fixed point');
    const visibleScroll = await scrollTop();
    await page.keyboard.press('Escape');
    await closed(projectMore, projectMenu);
    await focused(page, projectMore);
    assert.equal(await scrollTop(), visibleScroll, 'Escape scrolled the still-visible project row');

    await open(projectRow, projectMore, projectMenu);
    await projectMore.click();
    await closed(projectMore, projectMenu);
    await focused(page, projectMore);
    await open(projectRow, projectMore, projectMenu);
    const previous = await scrollTop();
    await wheel(890);
    assert.equal((await hitSamples(projectMore)).hits, 0, 'full wheel did not actually clip the project ellipsis');
    const clippedBox = await projectRow.boundingBox(), clip = await scrollbox.boundingBox();
    assert(clippedBox && clip && clippedBox.y + clippedBox.height <= clip.y, 'lost hover without a genuinely clipped row');
    await closed(projectMore, projectMenu);
    await focused(page, stable);
    const clippedAt = await scrollTop();
    assert(clippedAt > previous + 200, 'sidebar automatically rewound to re-focus the invisible ellipsis');
    assert((await hitSamples(stable)).center);
    await paint(page);
    assert.equal(await scrollTop(), clippedAt);

    await arrange(await projectRow.elementHandle());
    await projectRow.click();
    await taskRow.waitFor();
    await arrange(await taskRow.elementHandle());
    await open(taskRow, taskMore, taskMenu);
    await taskMore.click();
    await closed(taskMore, taskMenu);
    await focused(page, taskMore);
    await page.keyboard.press('Tab');
    const naturalNext = await page.evaluateHandle(() => document.activeElement);
    await open(taskRow, taskMore, taskMenu);
    await page.keyboard.press('Tab');
    await closed(taskMore, taskMenu);
    await page.waitForFunction(element => document.activeElement === element, naturalNext);
    await naturalNext.dispose();

    for (const [row, more, menu] of [[projectRow, projectMore, projectMenu], [taskRow, taskMore, taskMenu]]) {
      await arrange(await row.elementHandle());
      const requested = await row.evaluate(element => {
        const box = element.getBoundingClientRect();
        return { x: box.left + box.width * 0.34, y: box.top + box.height / 2 };
      });
      await row.evaluate(row => {
        window.__sidebarQAPointer = null;
        window.addEventListener('contextmenu', event => {
          window.__sidebarQAPointer = { x: event.clientX, y: event.clientY, trusted: event.isTrusted, within: row.contains(event.target) };
        }, { capture: true, once: true });
      });
      await page.mouse.click(requested.x, requested.y, { button: 'right' });
      await menu.waitFor();
      await settled(menu);
      const event = await page.evaluate(() => window.__sidebarQAPointer);
      const bounds = await menu.boundingBox();
      assert(event?.trusted && event.within && bounds);
      assert(Math.abs(bounds.x - Math.max(8, Math.min(event.x, 870 - bounds.width - 8))) <= 1);
      assert(Math.abs(bounds.y - Math.max(8, Math.min(event.y, 470 - bounds.height - 8))) <= 1);
      assert.equal(await more.getAttribute('aria-expanded'), 'false', 'right-click falsely reported the ellipsis as expanded');
      assert.equal(await more.getAttribute('aria-controls'), null);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      await focused(page, row);
      await page.keyboard.press('Shift+F10');
      await menu.waitFor();
      await focused(page, menu.getByRole('menuitem').first());
      assert.equal(await more.getAttribute('aria-expanded'), 'false');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      await focused(page, row);
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Sidebar anchored menus at 870x470: real wheel tracks/clips without rewind, visible focus restores, project/task ellipses toggle, native Tab continues, and point/keyboard context menus remain distinct; zero writes');
  } finally { await page.close(); }
}
