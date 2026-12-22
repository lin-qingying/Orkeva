import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

// The app may animate top/left before the pointer menu is fully clamped.
// Compare actual hit geometry after any finite CSS movement has finished.
const settleMenuGeometry = target => target.evaluate(async panel => {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  await frame();
  for (;;) {
    const running = panel.getAnimations().filter(animation =>
      (animation.pending || animation.playState === 'running') &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime));
    if (running.length === 0) return;
    await Promise.allSettled(running.map(animation => animation.finished));
    await frame();
  }
});

export async function exerciseKeybindingMenuAnchors(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1140, height: 515 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settings, 'Keybindings').click();
    await button(settings, 'Expand all categories').click();
    const tree = settings.getByRole('tree');
    const scrollbox = tree.locator('..');
    const row = settings.locator('[data-keymap-command="toggleSidebar"]');
    const actions = button(settings, 'Actions: Toggle sidebar');
    const menu = page.getByRole('menu', { name: 'Actions', exact: true });
    const input = settings.getByRole('textbox', { name: /^Search by command, shortcut/ });
    const setup = () => row.evaluate(element => {
      const box = element.closest('[role=tree]').parentElement;
      const view = box.getBoundingClientRect();
      // Arrange a completely visible row near the foot of the real pane;
      // all movement under assertion below is from genuine wheel events.
      box.scrollTop += element.getBoundingClientRect().top - (view.bottom - 54);
    });
    const anchor = async () => {
      await row.hover();
      await actions.click();
      await menu.waitFor();
      await settleMenuGeometry(menu);
      const first = menu.getByRole('menuitem').first();
      await focused(page, first);
    };
    const scrollTop = () => scrollbox.evaluate(element => element.scrollTop);
    const scrollAmount = () => scrollbox.evaluate(element => element.scrollHeight - element.clientHeight);
    const clip = async () => {
      const bounds = await scrollbox.boundingBox();
      assert(bounds);
      return bounds;
    };
    const wheel = async delta => {
      const old = await scrollTop();
      const rect = await clip();
      const x = rect.x + 20, y = rect.y + rect.height / 2;
      assert(await scrollbox.evaluate((element, { x, y }) =>
        element.contains(document.elementFromPoint(x, y)), { x, y }), 'exterior wheel point is not in the real shortcut scroller');
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(({ element, old }) => element.scrollTop !== old,
        { element: await scrollbox.elementHandle(), old });
      await paint(page);
    };
    const isAnchorVisible = () => actions.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const clip = element.closest('[role=tree]').parentElement.getBoundingClientRect();
      return bounds.bottom > clip.top && bounds.top < clip.bottom && bounds.bottom > 0 && bounds.top < innerHeight;
    });

    await setup();
    await anchor();
    const initial = await menu.boundingBox();
    const before = await actions.boundingBox();
    const rect = await clip();
    assert(initial && before && await scrollAmount() >= 150, 'fixture lacks a genuinely scrollable command list');
    const top = await scrollTop();
    const down = Math.min(before.y + before.height - rect.y - 2, await scrollAmount() - top);
    const up = Math.min(rect.y + rect.height - before.y - 2, top);
    const moderate = up >= 16 ? -16 : 16;
    assert(Math.max(up, down) >= 16, 'no room for a genuine visible 16px move: ' + JSON.stringify({ up, down, top, before, rect }));
    await wheel(moderate);
    assert(await menu.isVisible() && await isAnchorVisible(), 'modest scrolling dismissed a still-visible opener');
    const moved = await actions.boundingBox();
    await settleMenuGeometry(menu);
    const movedMenu = await menu.boundingBox();
    assert(moved && movedMenu && Math.abs(moved.y - before.y) >= 10, 'modest wheel did not visibly reposition the actual opener');
    assert(Math.abs(movedMenu.y - initial.y) >= 10, 'anchored menu stayed at a stale screen point after its opener moved');
    const below = Math.abs(movedMenu.y - (moved.y + moved.height + 4)) <= 2;
    const above = Math.abs(movedMenu.y + movedMenu.height - (moved.y - 4)) <= 2;
    assert(below || above, 'moved menu no longer abuts its actual visible opener');
    const still = await scrollTop();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await focused(page, actions);
    await paint(page);
    assert.equal(await scrollTop(), still, 'Escape scrolled a still-visible opener to a different position');

    await anchor();
    await wheel(moderate < 0 ? -1400 : 1400);
    await menu.waitFor({ state: 'hidden' });
    await focused(page, input);
    assert.equal(await isAnchorVisible(), false, 'closing an offscreen menu forcibly scrolled the opener into view');
    const away = await scrollTop();
    await paint(page);
    assert.equal(await scrollTop(), away, 'visible search fallback moved the scroll pane');

    await setup();
    const rightClickAt = await row.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + 38, y: rect.y + rect.height / 2 };
    });
    await row.evaluate(element => {
      const win = element.ownerDocument.defaultView;
      win.__orkevaPointerMenuOpening = null;
      win.addEventListener('contextmenu', event => {
        win.__orkevaPointerMenuOpening = {
          x: event.clientX, y: event.clientY, trusted: event.isTrusted, onRow: element.contains(event.target),
        };
      }, { capture: true, once: true });
    });
    await page.mouse.click(rightClickAt.x, rightClickAt.y, { button: 'right' });
    await menu.waitFor();
    const opening = await page.evaluate(() => window.__orkevaPointerMenuOpening);
    assert(opening?.trusted && opening.onRow, 'real context menu did not open on its command row');
    assert(Math.abs(opening.x - rightClickAt.x) <= 1 && Math.abs(opening.y - rightClickAt.y) <= 1);
    await settleMenuGeometry(menu);
    const placed = await menu.boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert(placed);
    assert(Math.abs(placed.x - Math.max(8, Math.min(opening.x, viewport.width - placed.width - 8))) <= 1);
    assert(Math.abs(placed.y - Math.max(8, Math.min(opening.y, viewport.height - placed.height - 8))) <= 1,
      'the pointer menu did not use the real right-click coordinates');
    await page.mouse.move(placed.x + placed.width / 2, placed.y + placed.height / 2);
    await page.mouse.wheel(0, 28);
    await paint(page);
    assert(await menu.isVisible(), 'a wheel inside the actual pointer menu dismissed it');
    await wheel(moderate);
    await menu.waitFor({ state: 'hidden' });
    await focused(page, row);
    assert(await isAnchorVisible(), 'pointer-menu test scrolled the opener fully offscreen instead of testing any external wheel');

    assert.deepEqual(errors, []);
    console.log('Keybinding menu: real anchored wheel follows the visible opener, Escape returns without scroll, clipping focuses search, pointer coordinates remain correct and external scroll dismisses');
  } finally { await page.close(); }
}
