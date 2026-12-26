import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const names = {
  'en-US': { settings: 'Settings', general: 'General & Appearance', section: 'Language & Appearance', languageDescription: 'Switch interface language and date formatting',
    fontSize: 'Font size', small: 'Small', medium: 'Default', large: 'Large', close: 'Close', network: 'Network & Proxy',
    newTask: 'New task', collapse: 'Collapse sidebar', expand: 'Expand sidebar', welcome: 'What are we building today?', draft: /^Describe your goal/ },
  'zh-CN': { settings: '设置', general: '通用与外观', section: '语言与外观', languageDescription: '切换整个应用的界面语言与日期时间格式',
    fontSize: '字号缩放', small: '小', medium: '标准', large: '大', close: '关闭', network: '网络与出站代理',
    newTask: '新建任务', collapse: '收起侧边栏', expand: '展开侧边栏', welcome: '今天想构建什么？', draft: /^描述目标/ },
};
const reference = { heading: 14.5, nav: 12.5, section: 12.5, label: 12.5, description: 11.5, segment: 11.5,
  sidebar: 12.5, composer: 14.5, headline: 26 };
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 0.06, message + ': ' + actual + ' vs ' + expected);
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Exercise actual rendered glyphs (including DOM Range geometry), not merely
 * the root attribute; each write is an intercepted canonical settings PATCH. */
export async function exerciseFontScale(browser, { url }, { legacy = false } = {}) {
  for (const locale of ['en-US', 'zh-CN']) {
    const zh = locale === 'zh-CN', t = names[locale];
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: zh ? 560 : 820 },
      ...(zh ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}) });
    const settingsAddress = url + '/api/settings';
    const writes = [], denied = [], errors = [];
    let reads = 0;
    page.on('pageerror', error => errors.push(error.message));
    try {
      const original = await page.request.get(settingsAddress);
      assert(original.ok(), await original.text());
      const { settings } = await original.json();
      let current = { ...settings, locale, filePickerProvider: 'orkeva', appearance: {
        ...settings.appearance, fontScale: 'md', startupBehavior: 'new_task', reduceMotion: true,
      } };
      await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
        const req = route.request(), pathname = new URL(req.url()).pathname;
        if (pathname === '/api/settings') {
          if (req.method() === 'GET') { reads++; return route.fulfill({ json: { settings: current } }); }
          assert.equal(req.method(), 'PATCH');
          const patch = req.postDataJSON();
          writes.push(patch);
          assert.deepEqual(Object.keys(patch), ['appearance']);
          assert.deepEqual(Object.keys(patch.appearance), ['fontScale']);
          current = { ...current, appearance: { ...current.appearance, ...patch.appearance } };
          return route.fulfill({ json: { settings: current } });
        }
        if (req.method() !== 'GET') {
          denied.push([req.method(), pathname]);
          return route.fulfill({ status: 409, json: { error: 'Font sizing fixture denies non-settings writes' } });
        }
        if (pathname === '/api/projects') return route.fulfill({ json: { projects: [] } });
        if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
        if (pathname === '/api/providers') return route.fulfill({ json: { providers: [] } });
        if (pathname === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
        if (pathname === '/api/catalog/status') return route.fulfill({ json: { status: null } });
        return route.continue();
      });
      await page.routeWebSocket('**/*', socket => socket.close());
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const dialog = page.getByRole('dialog', { name: t.settings, exact: true });
      const nav = dialog.getByRole('navigation', { name: t.settings, exact: true });
      const group = dialog.getByRole('group', { name: t.fontSize, exact: true });
      const sidebar = page.locator('#workbench-sidebar');
      const newTask = button(sidebar, t.newTask);
      const draft = page.getByPlaceholder(t.draft);
      const sample = zh ? '字号测试' : 'Glyph sample';
      // Real pointer/touch activation; when the target is in a short scroller,
      // the browser must expose a genuine hit point after normal scrolling.
      const hit = async target => {
        await target.scrollIntoViewIfNeeded();
        assert(await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          return r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight &&
            el.contains(document.elementFromPoint(x, y));
        }), 'visible real pointer hit is not on ' + (await target.getAttribute('aria-label') ?? await target.innerText()));
      };
      const activate = async target => {
        await hit(target);
        await (zh ? target.tap() : target.click());
      };
      const rootSize = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      const waitRoot = size => page.waitForFunction(wanted => parseFloat(getComputedStyle(document.documentElement).fontSize) === wanted, size);
      const metric = async target => {
        await target.scrollIntoViewIfNeeded();
        const result = await target.evaluate(el => {
          const css = getComputedStyle(el);
          const size = parseFloat(css.fontSize);
          if (el instanceof HTMLTextAreaElement) {
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            context.font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(' ');
            const glyph = context.measureText(Array.from(el.value)[0] ?? 'M');
            return { size, width: glyph.width, height: glyph.actualBoundingBoxAscent + glyph.actualBoundingBoxDescent, fits: context.measureText(el.value).width <= el.clientWidth };
          }
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const offset = node.textContent.search(/\S/u);
            if (offset < 0) continue;
            const range = document.createRange();
            range.setStart(node, offset); range.setEnd(node, offset + Array.from(node.textContent.slice(offset))[0].length);
            const box = range.getBoundingClientRect();
            if (box.width && box.height) {
              const whole = document.createRange();
              whole.selectNodeContents(el);
              const bounds = el.getBoundingClientRect();
              const fits = [...whole.getClientRects()].every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
              return { size: parseFloat(getComputedStyle(node.parentElement).fontSize), width: box.width, height: box.height, fits };
            }
          }
          throw Error('No painted text range');
        });
        assert(result.width > 0 && result.height > 0, 'expected real glyph geometry');
        return result;
      };
      const openSidebar = async () => {
        if (!await newTask.isVisible()) await activate(button(page, t.expand));
        await newTask.waitFor();
      };
      const closeSettings = async () => {
        await activate(button(dialog, t.close)); await dialog.waitFor({ state: 'hidden' });
      };
      const openSettings = async () => {
        await openSidebar();
        await activate(button(sidebar, t.settings));
        await group.waitFor();
      };
      const measureSettings = async () => {
        const heading = dialog.getByRole('heading', { name: t.general, exact: true });
        const navCaption = button(nav, t.general).getByText(t.general, { exact: true });
        return {
          heading: await metric(heading),
          nav: await metric(navCaption),
          section: await metric(dialog.getByRole('heading', { name: t.section, exact: true })),
          description: await metric(dialog.getByText(t.languageDescription, { exact: true })),
          label: await metric(dialog.getByText(t.fontSize, { exact: true })),
          segment: await metric(button(group, t.medium)),
        };
      };
      const measureWorkspace = async () => {
        await openSidebar();
        const sidebarMetric = await metric(newTask.getByText(t.newTask, { exact: true }));
        await activate(button(sidebar, t.collapse));
        const title = page.getByRole('heading', { name: t.welcome, exact: true });
        await title.waitFor();
        if (!await draft.inputValue()) await draft.fill(sample);
        assert.equal(await draft.inputValue(), sample, 'theme preference changes must not erase active composer text');
        const composer = await metric(draft), headline = await metric(title);
        await openSidebar();
        return { sidebar: sidebarMetric, composer, headline };
      };
      const sampleScale = async (value, root) => {
        await waitRoot(root);
        assert.equal(await rootSize(), root);
        const settings = await measureSettings();
        const selected = { md: t.medium, sm: t.small, lg: t.large }[value];
        await hit(button(group, selected));
        assert.equal(await button(group, selected).getAttribute('aria-pressed'), 'true');
        await closeSettings();
        return { ...settings, ...await measureWorkspace() };
      };
      await waitRoot(14);
      await openSettings();
      const md = await sampleScale('md', 14);
      const setScale = async (value, root, label) => {
        await openSettings();
        const response = page.waitForResponse(res => res.url() === settingsAddress && res.request().method() === 'PATCH');
        await activate(button(group, label));
        assert((await response).ok());
        assert.equal(current.appearance.fontScale, value);
        await waitRoot(root); await paint(page);
        // Ensure large/short touch navigation remains reachable and operable,
        // then return to the exact size control before collecting metrics.
        if (value === 'lg') {
          await activate(button(nav, t.network));
          await dialog.getByRole('heading', { name: t.network, exact: true }).waitFor();
          await activate(button(nav, t.general)); await group.waitFor();
          for (const size of [t.small, t.medium, t.large]) await hit(button(group, size));
        }
        return sampleScale(value, root);
      };
      const sm = await setScale('sm', 13, t.small), lg = await setScale('lg', 15.5, t.large);
      assert.deepEqual(writes, [{ appearance: { fontScale: 'sm' } }, { appearance: { fontScale: 'lg' } }]);
      console.log(locale, JSON.stringify({ md, sm, lg }));
      for (const [name, base] of Object.entries(reference)) {
        near(md[name].size, base, name + ' original default typography');
        if (legacy) {
          near(sm[name].size, base, name + ' old small stayed fixed');
          near(lg[name].size, base, name + ' old large stayed fixed');
        } else {
          near(sm[name].size, base * 13 / 14, name + ' small proportional glyph');
          near(lg[name].size, base * 15.5 / 14, name + ' large proportional glyph');
          assert(lg[name].width > sm[name].width * 1.06, name + ' did not actually enlarge its painted glyph');
          assert(lg[name].fits, name + ' large text is clipped by its own control or label bounds');
        }
      }
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitRoot(15.5);
      assert(reads >= 2, 'reload did not recover saved settings from a new GET');
      await openSettings();
      const reloaded = await sampleScale('lg', 15.5);
      for (const name of Object.keys(reference)) near(reloaded[name].size, lg[name].size, name + ' persisted after reload');
      assert.equal(writes.length, 2, 'reload or control navigation generated unexpected setting writes');
      assert.deepEqual(denied, []);
      assert.deepEqual(errors, []);
      console.log(locale + (legacy ? ' RED: original glyphs remain fixed despite root scale' : ' GREEN: every measured glyph scales and persists; controls remain hittable'));
    } finally { await page.close(); }
  }
}
