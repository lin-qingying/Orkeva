import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const focused = async target => target.page().waitForFunction(
  element => document.activeElement === element, await target.elementHandle());
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const actualHit = target => target.evaluate(el => {
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  return { hit: el.contains(document.elementFromPoint(x, y)), x, y, width: rect.width, height: rect.height };
});

export async function exerciseNarrowTouchWorkbench(page, { url, project }) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  assert(await page.evaluate(() => innerWidth === 392 && matchMedia('(any-pointer: coarse)').matches));
  const workspace = page.getByPlaceholder(/Describe your goal/);
  await workspace.waitFor();
  const collapse = button(page, 'Collapse sidebar');
  const expand = button(page, 'Expand sidebar');

  await collapse.tap();
  await expand.waitFor();
  const collapsedHit = await actualHit(expand);
  assert(collapsedHit.hit && collapsedHit.width >= 24 && collapsedHit.height >= 24, 'collapsed New task leaves no reachable touch launcher');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await workspace.waitFor();
  await expand.waitFor();
  await expand.tap();
  await collapse.waitFor();
  assert((await actualHit(collapse)).hit, 'restored sidebar has no reachable collapse control');

  await button(page, 'Settings').tap();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const rail = settings.getByRole('navigation', { name: 'Settings', exact: true });
  const navStats = await rail.evaluate(nav => {
    const buttons = Array.from(nav.querySelectorAll('button'));
    return {
      row: Math.max(...buttons.map(el => el.getBoundingClientRect().top))
        - Math.min(...buttons.map(el => el.getBoundingClientRect().top)),
      width: nav.clientWidth,
      scrollWidth: nav.scrollWidth,
      captions: buttons.map(el => el.innerText.trim()),
      scrollLeft: nav.scrollLeft,
    };
  });
  assert.equal(navStats.captions.length, 8);
  assert(navStats.captions.every(Boolean), 'a narrow touch navigation action has no visible caption');
  assert(navStats.row <= 3 && navStats.scrollWidth > navStats.width,
    'narrow touch Settings rail is not a single horizontally scrollable row');
  const general = button(rail, 'General & Appearance');
  const storage = button(rail, 'Storage');
  await general.tap();
  await settings.getByRole('heading', { name: 'General & Appearance', exact: true }).waitFor();
  assert.equal(await general.getAttribute('aria-current'), 'page');
  // Playwright scrolls the real overflowing rail and then sends a true touch tap.
  await storage.tap();
  await settings.getByRole('heading', { name: 'Storage', exact: true }).waitFor();
  assert.equal(await storage.getAttribute('aria-current'), 'page');
  assert(await rail.evaluate(nav => nav.scrollLeft > 0), 'far Settings item could not scroll into touch reach');
  assert.equal(await rail.locator('button[aria-current="page"]').count(), 1);
  await button(settings, 'Close').tap();
  await settings.waitFor({ state: 'hidden' });

  // Reuse the earlier dormant synthetic SQL task: no agents or new nodes run.
  const task = button(page, 'Action buttons QA task');
  if (!(await task.isVisible())) await button(page, project.name).tap();
  await task.tap();
  await collapse.waitFor();
  const addNode = button(page, 'Add node');
  const layout = button(page, 'Auto layout');
  await addNode.waitFor();
  await layout.waitFor();
  const hits = await Promise.all([actualHit(addNode), actualHit(layout)]);
  assert(hits.every(item => item.hit && item.x >= 0 && item.x < 392), 'sidebar obscured canvas actions: ' + JSON.stringify(hits));
  await addNode.tap();
  const dialog = page.getByRole('dialog', { name: 'Create canvas node', exact: true });
  await dialog.waitFor();
  await button(dialog, 'Close').tap();
  await dialog.waitFor({ state: 'hidden' });
  await focused(addNode);
  console.log('Responsive touch: reachable sidebar across collapse/reload, eight visible Settings captions with near/far taps, default-sidebar canvas toolbar hit and Add node/Close');
}

const logicalChord = (aria, letter) => (aria ?? '').split(/\s+/).some(chord => {
  const parts = chord.split('+');
  return parts.length === 3 && parts.includes('Control') && parts.includes('Alt') && parts.includes(letter);
});
const visibleBadge = (target, commandId) => target.locator('[data-shortcut-command="' + commandId + '"][data-shortcut-visible="true"]');

export async function exerciseWinningShortcutPresentation(page) {
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const settingsTrigger = button(page, 'Settings');
  const collapse = button(page, 'Collapse sidebar');
  const expand = button(page, 'Expand sidebar');
  const binding = (id, commandId, key, priority) => ({ op: 'bind', binding: {
    id, commandId, combo: 'Ctrl+Alt+' + key, scope: 'global', priority, allowWhileTyping: true,
  } });
  const openWinner = binding('openSettings', 'openSettings', 'U', 500);
  const sidebarLoser = binding('toggleSidebar', 'toggleSidebar', 'U', 5);
  const sidebarAlternative = binding('audit.sidebar-fallback', 'toggleSidebar', 'Y', 2);
  const importRules = async winner => {
    const user = [sidebarLoser, sidebarAlternative, ...(winner ? [openWinner] : [])];
    await button(settings, 'Keybindings').click();
    await button(settings, 'More shortcut actions').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: 'Import', exact: true }).click(),
    ]);
    const [imported] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings'
        && response.request().method() === 'PATCH' && response.request().postDataJSON()?.keymap?.user?.some(
          patch => patch.binding?.id === 'toggleSidebar')),
      chooser.setFiles({
        name: 'shortcut-owner-audit.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user } })),
      }),
    ]);
    assert(imported.ok(), await imported.text());
    const ids = (await imported.json()).settings.keymap.user.map(patch => patch.binding?.id);
    assert.equal(ids.includes('openSettings'), winner);
    assert(ids.includes('toggleSidebar') && ids.includes('audit.sidebar-fallback'));
    await settings.getByText('Keybinding configuration imported', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    // Let the app publish its current (non-modal) projection after the
    // trusted focus event settles, not halfway through its propagation.
    await paint(page);
  };

  const textWith = letter => new RegExp('(?=.*Ctrl)(?=.*Alt)(?=.*' + letter + ')', 'i');
  const checkSidebar = async (expected, other) => {
    const aria = await collapse.getAttribute('aria-keyshortcuts');
    assert(logicalChord(aria, expected), 'sidebar did not advertise its real available ' + expected + ' keyboard chord: ' + aria);
    if (other) assert(!logicalChord(aria, other), 'sidebar advertises shadowed ' + other + ' keyboard chord');
    const tooltip = page.locator('[role="tooltip"]').filter({ hasText: /Collapse sidebar/i });
    // Escape may restore keyboard focus to Collapse. Its focus tooltip is
    // independent of hover: move both pointer and keyboard focus off first.
    await page.mouse.move(840, 240);
    if (await collapse.evaluate(el => el.matches(':focus'))) {
      await page.keyboard.press('Tab');
      assert(!(await collapse.evaluate(el => el.matches(':focus'))), 'Tab did not leave Collapse sidebar');
    }
    await tooltip.waitFor({ state: 'hidden' });
    await collapse.hover();
    await tooltip.waitFor();
    const tip = (await tooltip.textContent()) ?? '';
    assert.match(tip, textWith(expected));
    if (other) assert.doesNotMatch(tip, /[+←→]\s*U\b/i);
    await page.mouse.move(840, 240);
    await tooltip.waitFor({ state: 'hidden' });
    await collapse.focus();
    await page.keyboard.down('Control');
    await page.keyboard.down('Alt');
    try {
      const badge = visibleBadge(collapse, 'toggleSidebar');
      await badge.waitFor();
      assert.match((await badge.textContent()) ?? '', textWith(expected));
      if (other) {
        const winner = visibleBadge(settingsTrigger, 'openSettings');
        await winner.waitFor();
        assert.match((await winner.textContent()) ?? '', textWith(other));
      }
    } finally {
      await page.keyboard.up('Alt');
      await page.keyboard.up('Control');
    }
    await paint(page);
    assert.equal(await visibleBadge(collapse, 'toggleSidebar').count(), 0);
  };

  await settingsTrigger.click();
  await settings.waitFor();
  await importRules(true);
  const advertisedSettings = await settingsTrigger.getAttribute('aria-keyshortcuts');
  assert(logicalChord(advertisedSettings, 'U'), 'winning Settings U chord was not advertised: ' + advertisedSettings);
  await checkSidebar('Y', 'U');
  await page.keyboard.press('Control+Alt+y');
  await expand.waitFor();
  assert.equal(await settings.count(), 0, 'sidebar alternative unexpectedly opened Settings');
  await page.keyboard.press('Control+Alt+y');
  await collapse.waitFor();
  await page.keyboard.press('Control+Alt+u');
  await settings.waitFor();

  // Remove exactly the competing winner through the same real v2 Import UI.
  await importRules(false);
  assert(!logicalChord(await settingsTrigger.getAttribute('aria-keyshortcuts'), 'U'));
  await checkSidebar('U');
  await page.keyboard.press('Control+Alt+u');
  await expand.waitFor();
  assert.equal(await settings.count(), 0, 'old winner still opened Settings after its import was removed');
  await expand.click();
  await collapse.waitFor();
  console.log('Shortcut presentation: real v2 Import proves only winning U advertises/dispatches, Y sidebar fallback works, U returns to sidebar when winner removed');
}
