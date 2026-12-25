import assert from 'node:assert/strict';

const path = '/api/settings';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const comboRules = [
  ['toggleSidebar', 'Hold:10000:Alt+J'],
  ['audit.gesture.chord', 'Hold:10000:J+K'],
  ['audit.gesture.down', 'X+Y'],
  ['audit.gesture.up', 'Up:U'],
  ['audit.gesture.repeat', 'Repeat:R'],
  ['audit.gesture.sequence', 'Seq:Ctrl+F9>>Ctrl+F10'],
];
const rules = comboRules.map(([id, combo], i) => ({
  op: 'bind', binding: { id, commandId: 'toggleSidebar', scope: 'global', combo, priority: 100 - i },
}));

/** Test the same production action, tooltip and settings tree in EN and ZH,
 * with and without the app's reduced-motion preference. No model/tool execution. */
export async function exerciseShortcutGestureLabels(browser, { url }, locale = 'en-US') {
  for (const reduceMotion of [true, false]) await exerciseGestureLabels(browser, { url }, locale, reduceMotion);
}

async function exerciseGestureLabels(browser, { url }, locale, reduceMotion) {
  const zh = locale === 'zh-CN';
  const ctx = await browser.newContext({ viewport: zh ? { width: 392, height: 735 } : { width: 1280, height: 800 },
    locale, reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  await ctx.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await ctx.routeWebSocket('**/*', socket => socket.close());
  const { settings: original } = await (await ctx.request.get(url + path)).json();
  const collapse = button(page, zh ? '收起侧边栏' : 'Collapse sidebar');
  const expand = button(page, zh ? '展开侧边栏' : 'Expand sidebar');
  const settingsName = zh ? '设置' : 'Settings';
  const holdText = zh ? '长按 10000 毫秒' : 'hold 10000 ms';
  const upText = zh ? '松开时' : 'on release';
  const repeatText = zh ? '重复时' : 'on repeat';
  const expectValid = text => assert.doesNotMatch(text, /(?:Hold:|Up:|Repeat:|Seq:|>>)/);
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  try {
    const update = await ctx.request.patch(url + path, { data: { locale, keybindings: {}, keymap: { version: 1, user: rules }, appearance: { reduceMotion } } });
    assert(update.ok(), await update.text());
    assert.equal((await update.json()).settings.appearance.reduceMotion, reduceMotion);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await collapse.waitFor();
    await page.locator('html[data-reduce-motion=' + reduceMotion + ']').waitFor();
    const controlDurations = await collapse.evaluate(control =>
      getComputedStyle(control).transitionDuration.split(',').map(duration => Number.parseFloat(duration)));
    assert(reduceMotion ? controlDurations.every(duration => duration === 0)
      : controlDurations.some(duration => duration > 0),
    'the same native action should have ordinary transitions only with reduced motion off: ' + controlDurations);
    await collapse.focus();
    await page.waitForFunction(({node, text}) => node.getAttribute('data-tooltip-content')?.includes(text), {node: await collapse.elementHandle(), text: holdText});
    // The active action's actual accessible description and hover content have the same phase.
    for (const attribute of ['aria-description', 'data-tooltip-content']) {
      const description = await collapse.getAttribute(attribute);
      expectValid(description);
      assert(description.includes(holdText), attribute + ': ' + description);
      assert(description.includes('Alt+J'), attribute + ': ' + description);
    }
    assert.equal(await collapse.getAttribute('aria-keyshortcuts'), null, 'ARIA chord must not promise a plain down action');
    const revealed = id => collapse.locator('[data-shortcut-binding="' + id + '"][data-shortcut-visible=true] kbd:visible');
    async function check(id, expected, phase) {
      const badge = revealed(id);
      await badge.waitFor();
      const text = await badge.innerText();
      expectValid(text);
      if (phase) assert(text.includes(phase), text);
      const actual = await badge.locator('span').evaluateAll(spans => spans.filter(el =>
        Number(getComputedStyle(el).fontWeight) >= 600).map(el => el.textContent));
      assert.deepEqual(actual, expected, text);
      // A reduced-motion preference must not introduce a transition on plain
      // text spans, which would briefly paint the previous held-key emphasis.
      const durations = await badge.locator('span').evaluateAll(spans =>
        spans.map(el => getComputedStyle(el).transitionDuration));
      assert(durations.length > 0, 'missing rendered keycap text');
      assert(durations.every(value => value.split(',').every(duration => Number.parseFloat(duration) === 0)),
        'plain keycap text must not start a transition: ' + JSON.stringify(durations));
    }
    async function release(keys) {
      for (const key of keys) await page.keyboard.up(key);
      await paint();
      assert.equal(await collapse.locator('[data-shortcut-visible=true]').count(), 0);
    }
    await page.keyboard.down('Alt');
    await check('toggleSidebar', ['Alt'], holdText);
    await page.keyboard.down('j');
    await check('toggleSidebar', ['Alt', 'J'], holdText);
    await release(['j', 'Alt']);

    for (const [first, second] of [['j', 'k'], ['k', 'j']]) {
      await collapse.focus();
      await page.keyboard.down(first);
      await check('audit.gesture.chord', [first.toUpperCase()], holdText);
      await page.keyboard.down(second);
      await check('audit.gesture.chord', ['J', 'K'], holdText);
      await release([second, first]);
      assert(await collapse.isVisible(), 'short hold unexpectedly executed the command');
    }
    await collapse.focus();
    await page.keyboard.down('u');
    await check('audit.gesture.up', ['U'], upText);
    await page.keyboard.up('u');
    await expand.waitFor();
    await expand.click();
    await collapse.focus();
    await page.keyboard.down('r');
    await check('audit.gesture.repeat', ['R'], repeatText);
    await release(['r']);
    await collapse.focus();
    await page.keyboard.down('Control');
    await check('audit.gesture.sequence', ['Ctrl'], '→');
    await release(['Control']);
    // Plain simultaneous commands dispatch on both orders; code does not change dispatch.
    for (const [first, second] of [['x', 'y'], ['y', 'x']]) {
      await collapse.focus();
      await page.keyboard.down(first);
      await check('audit.gesture.down', [first.toUpperCase()]);
      await page.keyboard.down(second);
      await expand.waitFor();
      await page.keyboard.up(second);
      await page.keyboard.up(first);
      await expand.click();
    }
    await button(page, settingsName).click();
    const settings = page.getByRole('dialog', { name: settingsName, exact: true });
    await button(settings, zh ? '快捷键' : 'Keybindings').click();
    const search = settings.getByRole('textbox', { name: zh ? /^按命令、快捷键/ : /^Search by command, shortcut/i });
    await search.fill('toggleSidebar');
    for (const [id, combo] of comboRules) {
      const preview = settings.locator('[data-keymap-binding="' + id + '"] span[title]').filter({ has: page.locator('kbd') });
      await preview.waitFor();
      await preview.scrollIntoViewIfNeeded();
      const clipped = await preview.evaluate(element => {
        const bounds = { left: 0, right: innerWidth, top: 0, bottom: innerHeight };
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(parent), rect = parent.getBoundingClientRect();
          if (/^(hidden|clip|auto|scroll)$/.test(overflowX)) {
            bounds.left = Math.max(bounds.left, rect.left); bounds.right = Math.min(bounds.right, rect.right);
          }
          if (/^(hidden|clip|auto|scroll)$/.test(overflowY)) {
            bounds.top = Math.max(bounds.top, rect.top); bounds.bottom = Math.min(bounds.bottom, rect.bottom);
          }
        }
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange();
        const outside = [];
        for (let node; (node = walker.nextNode());) {
          if (!node.textContent.trim()) continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) if (r.left < bounds.left - 1 || r.right > bounds.right + 1 ||
            r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1) outside.push(node.textContent);
        }
        return outside;
      });
      assert.deepEqual(clipped, [], id + ': visibly clipped keycap');
      const title = await preview.getAttribute('title');
      expectValid(title);
      const text = await preview.innerText();
      expectValid(text);
      const phase = combo.startsWith('Hold:') ? holdText : combo.startsWith('Up:') ? upText :
        combo.startsWith('Repeat:') ? repeatText : combo.startsWith('Seq:') ? '→' : null;
      if (phase) assert(title.includes(phase) && text.includes(phase), id + ': ' + title + ' / ' + text);
    }
    console.log('Gesture caps ' + locale + ' (reduceMotion=' + reduceMotion + '): shared phase/sequence labels, instant held emphasis, both simultaneous key orders and actual side bar command verified');
  } finally {
    await page.close();
    const restore = await ctx.request.patch(url + path, { data: { locale: original.locale, keymap: original.keymap, keybindings: original.keybindings, appearance: { reduceMotion: original.appearance.reduceMotion } } });
    try { assert(restore.ok(), await restore.text()); }
    finally { await ctx.close(); }
  }
}
