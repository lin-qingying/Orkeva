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
    const projectMore = button(projectScope, 'Project actions: ' + project.name);
    const taskMore = button(taskScope, 'Task actions: ' + tasks[0].title + ' · ' + project.name);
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
      await paint(page);
      const rowEl = await row.elementHandle();
      const paneEl = await scrollbox.elementHandle();
      const readiness = await page.evaluate(([element, pane]) => {
        const box = element.getBoundingClientRect(), clip = pane.getBoundingClientRect();
        const position = { x: Math.floor(box.width * 0.34), y: Math.floor(box.height / 2) };
        const x = box.left + position.x, y = box.top + position.y;
        return { position, x, y, scroll: pane.scrollTop,
          hit: element.contains(document.elementFromPoint(x, y)),
          within: y >= clip.top && y < clip.bottom && x >= clip.left && x < clip.right,
          viewport: { width: innerWidth, height: innerHeight } };
      }, [rowEl, paneEl]);
      assert(readiness.hit && readiness.within, 'settled arranged row is not actually actionable: ' + JSON.stringify(readiness));
      await page.evaluate(([row, pane]) => {
        window.__sidebarQAPointer = null;
        window.addEventListener('contextmenu', event => {
          window.__sidebarQAPointer = { x: event.clientX, y: event.clientY, trusted: event.isTrusted,
            within: row.contains(event.target), scroll: pane.scrollTop, button: event.button, target: event.target?.tagName };
        }, { capture: true, once: true });
      }, [rowEl, paneEl]);
      await row.click({ button: 'right', position: readiness.position });
      const event = await page.evaluate(() => window.__sidebarQAPointer);
      const evidence = JSON.stringify({ readiness, event });
      assert(event?.trusted && event.within && event.button === 2, 'native contextmenu missed the exact arranged row: ' + evidence);
      assert.equal(event.scroll, readiness.scroll, 'right-click implicitly scrolled the previously arranged row: ' + evidence);
      assert(Math.abs(event.x - readiness.x) <= 2 && Math.abs(event.y - readiness.y) <= 2,
        'native point does not match the fixed visible row coordinate: ' + evidence);
      try { await menu.waitFor(); } catch (error) {
        throw new Error('trusted, correctly located right-click did not open its menu: ' + evidence, { cause: error });
      }
      await settled(menu);
      const bounds = await menu.boundingBox();
      assert(bounds);
      assert(Math.abs(bounds.x - Math.max(8, Math.min(event.x, readiness.viewport.width - bounds.width - 8))) <= 1);
      assert(Math.abs(bounds.y - Math.max(8, Math.min(event.y, readiness.viewport.height - bounds.height - 8))) <= 1);
      await rowEl.dispose();
      await paneEl.dispose();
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
    // Enter the menu with the pointer: the active ellipsis must remain
    // visible and hittable even though hover has left its underlying row.
    for (const [row, more, menu, title] of [
      [projectRow, projectMore, projectMenu, project.name],
      [taskRow, taskMore, taskMenu, tasks[0].title],
    ]) {
      await arrange(await row.elementHandle());
      await open(row, more, menu);
      const rename = menu.getByRole('menuitem', { name: 'Rename', exact: true });
      await rename.hover();
      const shown = await more.evaluate(element => {
        const style = getComputedStyle(element);
        return { enabled: Number(style.opacity) > 0.95, pointer: style.pointerEvents };
      });
      assert.deepEqual(shown, { enabled: true, pointer: 'auto' }, 'hovering the open menu faded its actual ellipsis trigger');
      assert((await hitSamples(more)).center, 'opened menu disabled the actual matching ellipsis hit target');
      await more.click();
      await closed(more, menu);
      await focused(page, more);

      for (const keyboard of [false, true]) {
        const original = await (keyboard ? row : more).elementHandle();
        if (keyboard) {
          await row.focus();
          await page.keyboard.press('Shift+F10');
          await menu.waitFor();
        } else await open(row, more, menu);
        await rename.click();
        const field = sidebar.getByRole('textbox', { name: 'Rename: ' + title, exact: true });
        await field.waitFor();
        await focused(page, field);
        await field.fill('Uncommitted row title to cancel');
        await page.keyboard.press('Escape');
        await field.waitFor({ state: 'hidden' });
        await page.waitForFunction(element => element.isConnected && element === document.activeElement, original);
        assert.equal(await row.count(), 1, 'canceled Rename changed the live model name');
        assert.deepEqual(writes, [], 'explicit Rename Escape attempted a hidden write');
      }
    }

    await arrange(await taskRow.elementHandle());
    await open(taskRow, taskMore, taskMenu);
    await taskMenu.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const field = sidebar.getByRole('textbox', { name: 'Rename: ' + tasks[0].title, exact: true });
    await field.fill('Dirty task title whose request is intercepted');
    const [blur] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks/' + tasks[0].id &&
        response.request().method() === 'PATCH'),
      button(sidebar, 'Settings').click(),
    ]);
    assert.equal(blur.status(), 409);
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.waitFor();
    // A failed blur commit retains the owned draft behind the modal.
    const retained = sidebar.locator('.orkeva-sidebar-task-row input[type=text]');
    assert.equal(await retained.inputValue(), 'Dirty task title whose request is intercepted');
    await paint(page);
    assert(await settings.evaluate(element => element.contains(document.activeElement)), 'Rename blur stole the deliberate Settings focus');
    assert.deepEqual(writes, [['PATCH', '/api/tasks/' + tasks[0].id]]);
    assert.deepEqual(errors, []);
    console.log('Sidebar anchored menus at 870x470: real wheel tracks/clips without rewind, visible focus restores, project/task ellipses toggle, native Tab continues, and point/keyboard menus distinct, canceled project/task Rename restores exact live opener, blur preserves deliberate focus; no real writes');
  } finally { await page.close(); }
}

export async function exerciseSidebarActionNames(browser, { url }, { legacy = false } = {}) {
  const fixtures = [
    { locale: 'en-US', touch: false, archive: 'Archive', taskMore: 'Task actions', projectMore: 'Project actions',
      archivePrefix: 'Archive task: ', taskPrefix: 'Task actions: ', projectPrefix: 'Project actions: ', rename: 'Rename' },
    { locale: 'zh-CN', touch: true, archive: '归档', taskMore: '任务操作', projectMore: '项目操作',
      archivePrefix: '归档任务：', taskPrefix: '任务操作：', projectPrefix: '项目操作：', rename: '重命名' },
  ];
  for (const lang of fixtures) {
    const page = await makeIsolatedPage(browser, url, { isMobile: lang.touch, hasTouch: lang.touch,
      viewport: { width: lang.touch ? 430 : 1024, height: 750 } });
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const response = await page.request.get(url + '/api/settings');
      assert(response.ok(), await response.text());
      const { settings } = await response.json();
      const now = Date.now();
      const title = 'Shared visible title 中';
      const projects = [1, 2].map(index => ({
        id: 'internal-project-tag-' + index, name: 'Visible Project ' + index + ' 项目',
        repoPath: '/not-read/sidebar-qa-private-path-' + index, description: '', instructions: '',
        defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 1, createdAt: now + index, updatedAt: now + index,
      }));
      const tasks = projects.map((project, index) => ({
        id: 'internal-task-tag-' + index, projectId: project.id, title, status: 'idle', pinned: false, archived: false,
        nodeCount: 0, hasGraph: false, model: '', createdAt: now + index, updatedAt: now + index,
      }));
      await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
        const req = route.request(), pathname = new URL(req.url()).pathname;
        if (req.method() !== 'GET') {
          writes.push({ method: req.method(), pathname, body: req.postDataJSON() });
          return route.fulfill({ status: 409, json: { error: 'Sidebar name test intercepted a synthetic action' } });
        }
        if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: lang.locale,
          appearance: { ...settings.appearance, reduceMotion: true } } } });
        if (pathname === '/api/projects') return route.fulfill({ json: { projects } });
        if (pathname === '/api/tasks') return route.fulfill({ json: { tasks } });
        if (/^\/api\/projects\/internal-project-tag-\d+\/git/.test(pathname)) return route.fulfill({ json: {} });
        return route.continue();
      });

      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const sidebar = page.locator('#workbench-sidebar');
      const interact = target => lang.touch ? target.tap() : target.click();
      for (const project of projects) {
        const row = button(sidebar, project.name);
        await row.waitFor();
        if (await row.getAttribute('aria-expanded') !== 'true') await interact(row);
      }
      const taskRows = sidebar.getByRole('button', { name: title, exact: true });
      await taskRows.last().waitFor();
      assert.equal(await taskRows.count(), 2);

      if (legacy) {
        for (const label of [lang.archive, lang.taskMore, lang.projectMore]) {
          const matching = button(sidebar, label);
          assert.equal(await matching.count(), 2);
          for (const row of await matching.all()) assert((await row.ariaSnapshot()).includes('button "' + label + '"'));
        }
        assert.deepEqual(writes, []);
        console.log('Old exact sidebar ' + lang.locale + ': real AX shows two identical Archive/task/project action names');
        continue;
      }

      for (const [index, project] of projects.entries()) {
        const qualifiedTask = title + ' · ' + project.name;
        const projectName = lang.projectPrefix + project.name;
        const moreName = lang.taskPrefix + qualifiedTask;
        const archiveName = lang.archivePrefix + qualifiedTask;
        const projectMore = button(sidebar, projectName);
        const taskMore = button(sidebar, moreName);
        const archive = button(sidebar, archiveName);
        const ownTask = taskMore.locator('xpath=ancestor::*[@data-context-actions][1]');
        const ownTaskNav = button(ownTask, title);
        for (const [control, expected, short] of [[projectMore, projectName, lang.projectMore],
          [taskMore, moreName, lang.taskMore], [archive, archiveName, lang.archive]]) {
          assert.equal(await control.count(), 1);
          assert((await control.ariaSnapshot()).includes('button "' + expected + '"'));
          assert.equal(await control.getAttribute('data-tooltip-content'), short);
          assert(!/(?:internal-(?:task|project)|sidebar-qa-private-path)/.test(expected));
          if (lang.touch) {
            assert((await hitSamples(control)).center);
          }
        }
        const singleMenu = (kind, label) => page.getByRole('menu', { name: kind + ': ' + label, exact: true });
        for (const [more, menu, inputRoot, navigate, displayTitle] of [
          [projectMore, singleMenu(lang.projectMore, project.name), projectMore.locator('xpath=ancestor::*[@data-context-actions][1]'), button(sidebar, project.name), project.name],
          [taskMore, singleMenu(lang.taskMore, title), ownTask, ownTaskNav, title],
        ]) {
          if (lang.touch) await interact(more);
          else if (index === 0) {
            await navigate.hover();
            await more.hover();
            const expectedTip = await more.getAttribute('data-tooltip-content');
            await page.locator('[role=tooltip]').filter({ hasText: new RegExp('^' + expectedTip + '$') }).waitFor();
            await more.click();
          } else {
            await more.focus();
            await page.keyboard.press('Enter');
          }
          await menu.waitFor();
          await focused(page, menu.getByRole('menuitem').first());
          assert.equal(await more.getAttribute('aria-expanded'), 'true');
          assert.equal(await more.getAttribute('aria-controls'), await menu.getAttribute('id'));
          const originalRow = await inputRoot.elementHandle();
          await interact(menu.getByRole('menuitem', { name: lang.rename, exact: true }));
          const field = sidebar.getByRole('textbox', { name: lang.rename + ': ' + displayTitle, exact: true });
          await focused(page, field);
          assert(await page.evaluate(([row, input]) => row.isConnected && row.contains(input),
            [originalRow, await field.elementHandle()]), 'Rename focus belonged to a different row than the scoped action');
          await originalRow.dispose();
          assert.equal(await field.inputValue(), displayTitle);
          await page.keyboard.press('Escape');
          await focused(page, more);
        }

        const archivePath = '/api/tasks/' + tasks[index].id;
        const intercepted = page.waitForResponse(res => res.request().method() === 'PATCH' && new URL(res.url()).pathname === archivePath);
        if (lang.touch) await archive.tap();
        else {
          await ownTaskNav.focus();
          await page.keyboard.press('Tab');
          await focused(page, archive);
          assert((await hitSamples(archive)).center);
          await page.keyboard.press('Enter');
        }
        assert.equal((await intercepted).status(), 409);
        assert.equal(writes.length, index + 1);
        assert.deepEqual(writes[index], { method: 'PATCH', pathname: archivePath, body: { archived: true } });
      }
      assert.deepEqual(errors, []);
      console.log('Sidebar ' + lang.locale + ': two actual project/task rows have unique target-rich AX names, short tooltip, exact keyboard/pointer/touch ownership and only blocked archive fixture requests');
    } finally {
      await page.close();
    }
  }
}
