import assert from 'node:assert/strict';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const path = '/api/settings';
const wide = { width: 1140, height: 770 };
const narrow = { width: 392, height: 735 };
const longer = ['Alt', 'Shift', 'PageDown'];
const sidebarAlt = 'audit.sidebar.long-alternate';
const pickerAlt = 'audit.picker.long-alternate';
const sidebarExtended = 'audit.sidebar.extended-alternate';
const pickerExtended = 'audit.picker.extended-alternate';
const extended = 'Ctrl+Shift+PageDown+PageUp+ArrowRight+Backspace';

const rule = (id, commandId, scope, combo, priority) =>
  ({ op: 'bind', binding: { id, commandId, scope, combo, priority } });

const rules = [
  rule('toggleSidebar', 'toggleSidebar', 'global', 'Ctrl+B', 40),
  rule(sidebarAlt, 'toggleSidebar', 'global', longer.join('+'), 10),
  rule('filePicker.refresh', 'filePicker.refresh', 'file-picker', 'F8', 40),
  rule(pickerAlt, 'filePicker.refresh', 'file-picker', 'Alt+Shift+PageUp', 10),
  rule(sidebarExtended, 'toggleSidebar', 'global', extended, 5),
  rule(pickerExtended, 'filePicker.refresh', 'file-picker', extended, 5),
];

const boundBadge = (control, binding) => control.locator(
  '[data-shortcut-binding="' + binding + '"][data-shortcut-visible=true]',
);
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const chord = expected => new RegExp('(?=.*Alt)(?=.*Shift)(?=.*' + expected + ')', 'i');

// The picker can already accept input before its dialog animation ends.
// Sample actual viewport geometry only after motion on the action's ancestor
// chain settles; do not skip clipping checks or soften the pixel assertion.
const settleActionGeometry = control => control.evaluate(async element => {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const geometry = new Set(['transform', 'transformOrigin', 'translate', 'scale', 'rotate',
    'left', 'right', 'top', 'bottom', 'width', 'height', 'margin', 'padding']);
  const affectsGeometry = animation => {
    const effect = animation.effect;
    return effect && Number.isFinite(effect.getComputedTiming().endTime)
      && (animation.pending || animation.playState === 'running')
      && effect.getKeyframes().some(keyframe => Object.keys(keyframe).some(key => geometry.has(key)));
  };
  await frame();
  for (;;) {
    const pending = [];
    for (let node = element; node; node = node.parentElement) {
      pending.push(...node.getAnimations().filter(affectsGeometry));
    }
    if (!pending.length) return;
    // A style change may cancel an animation; sample the new geometry after
    // the replacement motion instead of failing on the stale promise.
    await Promise.allSettled(pending.map(animation => animation.finished));
    await frame();
  }
});

async function checkPainted(badge, expected, { caption, wrapped }) {
  const keycap = badge.locator('kbd:visible');
  await keycap.waitFor({ state: 'visible' });
  assert.match((await keycap.innerText()).replace(/\s/g, ''), expected);
  assert.equal(await badge.getAttribute('aria-hidden'), 'true');
  const metrics = await keycap.evaluate(element => {
    const badge = element.closest('[data-shortcut-visible]');
    const rect = badge.getBoundingClientRect();
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const fragments = [];
    let current;
    const clip = { l: Math.max(rect.left, 0), r: Math.min(rect.right, document.documentElement.clientWidth),
      t: Math.max(rect.top, 0), b: Math.min(rect.bottom, document.documentElement.clientHeight) };
    // CSS clips established by scrolling/hidden ancestors can also crop a
    // child even if its immediate badge is wide enough.
    for (let parent = badge.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      const bb = parent.getBoundingClientRect();
      if (/^(?:hidden|clip|auto|scroll)$/.test(overflowX)) {
        clip.l = Math.max(clip.l, bb.left); clip.r = Math.min(clip.r, bb.right);
      }
      if (/^(?:hidden|clip|auto|scroll)$/.test(overflowY)) {
        clip.t = Math.max(clip.t, bb.top); clip.b = Math.min(clip.b, bb.bottom);
      }
    }
    while ((current = text.nextNode())) {
      if (!current.textContent.trim()) continue;
      range.selectNodeContents(current);
      const position = range.getBoundingClientRect();
      fragments.push({ text: current.textContent, l: position.left, r: position.right, t: position.top, b: position.bottom });
    }
    return { clip, fragments, width: rect.width };
  });
  assert(metrics.fragments.length >= 3, 'actual keycap glyph run not rendered');
  const epsilon = 1;
  const clipped = metrics.fragments.filter(r =>
    r.l < metrics.clip.l - epsilon || r.r > metrics.clip.r + epsilon ||
    r.t < metrics.clip.t - epsilon || r.b > metrics.clip.b + epsilon);
  assert.deepEqual(clipped, [], caption + ' clipped shortcut glyphs: ' + JSON.stringify(metrics));
  if (wrapped) assert(metrics.fragments.some(r => r.t - metrics.fragments[0].t > 5), caption + ' did not wrap');
  return Math.round(metrics.width);
}

export async function exerciseShortcutAlternatePaint(browser, { url }) {
  const ctx = await browser.newContext({ viewport: wide, locale: 'en-US', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await ctx.route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort());
  await ctx.routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  const { settings: original } = await (await ctx.request.get(url + path)).json();
  try {
    const baseline = await ctx.request.patch(url + path, { data: { locale: 'en-US', filePickerProvider: 'system' } });
    assert(baseline.ok(), await baseline.text());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await button(settings, 'Keybindings').click();
    await button(settings, 'More shortcut actions').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Import', exact: true }).click(),
    ]);
    const [update] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'PATCH' &&
        r.request().postDataJSON()?.keymap?.user?.some(p => p.binding?.id === sidebarAlt)),
      chooser.setFiles({
        name: 'shortcut-paint-audit.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({
          format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user: rules },
        })),
      }),
    ]);
    assert(update.ok(), await update.text());
    const imported = (await update.json()).settings.keymap.user.map(p => p.binding?.id);
    assert.deepEqual(imported, rules.map(p => p.binding.id));
    await settings.getByText('Keybinding configuration imported', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await paint(page);

    const collapse = button(page, 'Collapse sidebar');
    const expand = button(page, 'Expand sidebar');
    const checkWidth = async (width, selected, primary, label, held = ['Alt'], wrapped = false) => {
      const primaryCombo = await width.getAttribute('aria-keyshortcuts');
      assert.equal(primaryCombo, primary);
      await settleActionGeometry(width);
      const layout = () => width.evaluate(el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
      const initialLayout = await layout();
      const initial = await width.boundingBox();
      assert(initial);
      const badge = boundBadge(width, selected);
      assert.equal(await badge.count(), 0);
      for (const key of held) await page.keyboard.down(key);
      try {
        await settleActionGeometry(width);
        const measured = await checkPainted(badge, label, { caption: selected, wrapped });
        assert.deepEqual(await layout(), initialLayout, 'alternate changed the action layout');
        const current = await width.boundingBox();
        for (const prop of ['x', 'y', 'width', 'height']) {
          assert(Math.abs(current[prop] - initial[prop]) <= 0.05, 'alternate moved the action by more than visual rounding: ' + prop);
        }
        return measured;
      } finally {
        for (const key of [...held].reverse()) await page.keyboard.up(key);
        await paint(page);
        assert.equal(await badge.count(), 0, 'release left the alternate exposed');
      }
    };

    await collapse.focus();
    const sidebarWidth = await checkWidth(collapse, sidebarAlt, 'Control+B', chord('PageDown'));
    const veryLong = /(?=.*Ctrl)(?=.*Shift)(?=.*PageDown)(?=.*PageUp)(?=.*Backspace)/i;
    const extendedWidth = await checkWidth(collapse, sidebarExtended, 'Control+B', veryLong, ['Control', 'Shift']);
    assert(extendedWidth > 192, 'an unconstrained wide badge was capped to the former arbitrary width');
    await page.keyboard.press(longer.join('+'));
    await expand.waitFor();
    await expand.click();

    // Import uses the browser's real System byte picker; project paths exercise
    // the built-in picker, after saving and reloading the preference.
    const setPicker = await ctx.request.patch(url + path, { data: { filePickerProvider: 'orkeva' } });
    assert(setPicker.ok(), await setPicker.text());
    await page.setViewportSize(narrow);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await button(page, 'Add items').waitFor();
    await paint(page);
    if (!(await collapse.isVisible())) await expand.click();
    await collapse.focus();
    const narrowSidebarWidth = await checkWidth(collapse, sidebarAlt, 'Control+B', chord('PageDown'));

    await button(page, 'Add local project').click();
    const picker = page.getByRole('dialog', { name: 'Select folder', exact: true });
    const list = picker.getByRole('listbox', { name: 'Folders', exact: true });
    await list.getByRole('option').first().waitFor();
    await page.waitForFunction(node => node === document.activeElement, await list.elementHandle());
    const refresh = button(picker, 'Refresh location');
    const narrowPickerWidth = await checkWidth(refresh, pickerAlt, 'F8', chord('PageUp'));
    const pickerExtendedWidth = await checkWidth(refresh, pickerExtended, 'F8', veryLong, ['Control', 'Shift'], true);
    assert(pickerExtendedWidth < extendedWidth, 'narrow picker did not keep its explicit bound');
    const [refreshed] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/workspace/picker' &&
        r.request().postDataJSON()?.refresh === true),
      page.keyboard.press('Alt+Shift+PageUp'),
    ]);
    assert(refreshed.ok(), await refreshed.text());
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await button(page, 'Settings').click();
    await button(settings, 'Keybindings').click();
    const search = settings.getByRole('textbox', { name: /^Search by command, shortcut/i });
    await search.fill('filePicker.refresh');
    await settings.locator('[data-keymap-command="filePicker.refresh"] button[data-keymap-binding]').first().click();
    const editor = page.getByRole('dialog', { name: 'Keyboard Shortcut', exact: true });
    const confirm = button(editor, 'OK');
    const stroke = button(editor, 'First stroke');
    const layout = () => confirm.evaluate(e => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]);
    await confirm.waitFor();
    const originalLayout = await layout();
    assert.equal(await confirm.locator('kbd').count(), 0);
    await stroke.click();
    await editor.locator('[data-shortcut-capture=active]').waitFor();
    const fixedCap = confirm.locator('kbd');
    await fixedCap.waitFor({ state: 'visible' });
    assert.equal(await fixedCap.innerText(), 'Enter');
    assert.deepEqual(await layout(), originalLayout);
    const place = await fixedCap.evaluate(k => {
      const { left, right, top, bottom } = k.getBoundingClientRect();
      const b = k.closest('button').getBoundingClientRect();
      return { inViewport: left >= 0 && right <= innerWidth && top >= 0, outsidePointerTarget: bottom <= b.top,
        transparent: getComputedStyle(k).pointerEvents === 'none' };
    });
    assert.deepEqual(place, { inViewport: true, outsidePointerTarget: true, transparent: true });
    await page.keyboard.press('Tab');
    assert.equal(await fixedCap.count(), 0);
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    console.log('Shortcut alternate paint: fully visible real glyphs and stationary actions at 1140px Sidebar (' +
      sidebarWidth + 'px), 392px Sidebar (' + narrowSidebarWidth + 'px), and 392px file picker (' +
      narrowPickerWidth + 'px); actual longer chords run and release hides');
  } finally {
    await page.close();
    const restore = await ctx.request.patch(url + path, { data: {
      locale: original.locale, filePickerProvider: original.filePickerProvider,
      keymap: original.keymap, keybindings: original.keybindings,
      keybindingTapIntervalMs: original.keybindingTapIntervalMs,
    } });
    try { assert(restore.ok(), await restore.text()); }
    finally { await ctx.close(); }
  }
}
