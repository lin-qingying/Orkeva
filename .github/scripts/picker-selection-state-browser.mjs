import assert from 'node:assert/strict';
import { makeIsolatedPage, focused } from './dialog-tab-visibility-browser.mjs';

const labels = {
  'en-US': { project: 'Select project', draft: /^Describe your goal/, browse: 'Browse project files…', file: 'Select file',
    add: 'Add local project', folder: 'Select folder', cancel: 'Cancel', retry: 'Try again', more: 'Load more', location: 'Location' },
  'zh-CN': { project: '选择项目', draft: /^描述目标/, browse: '浏览项目文件…', file: '选择文件',
    add: '添加本地项目', folder: '选择文件夹', cancel: '取消', retry: '重试', more: '加载更多', location: '位置' },
};
const root = '/synthetic-picker-root';
const project = { id: 'picker-state-project', name: 'Synthetic chooser project', repoPath: root,
  description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
const name = n => 'note-' + String(n).padStart(3, '0') + '.md';
const entry = n => ({ path: root + '/' + name(n), name: name(n), kind: 'file', hidden: false });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function exercisePickerSelectionState(browser, { url }, { locale = 'en-US', scenario = 'selection' } = {}) {
  const zh = locale === 'zh-CN';
  const t = labels[locale];
  const page = await makeIsolatedPage(browser, url, { viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  const requests = [], writes = [], errors = [];
  let failInitial = false, failPage = false;
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.request.get(url + '/api/settings');
    assert(response.ok(), await response.text());
    const { settings } = await response.json();
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (pathname === '/api/workspace/picker' && request.method() === 'POST') {
        const body = request.postDataJSON();
        requests.push(body);
        if (body.action === 'select') return route.fulfill({ json: { status: 'selected', kind: body.mode,
          path: body.path, relativePath: body.path?.split('/').at(-1) } });
        if ((!body.offset && failInitial) || (body.offset && failPage)) {
          if (body.offset) failPage = false; else failInitial = false;
          return route.fulfill({ status: 503, json: { error: 'Synthetic unavailable' } });
        }
        const rows = body.mode === 'file' ? Array.from({ length: body.offset ? 20 : 100 }, (_, i) => entry((body.offset ?? 0) + i + 1))
          : scenario === 'folder-cursor' ? [1, 2, 3].map(n => ({ name: 'folder-' + n, path: root + '/folder-' + n, kind: 'directory', hidden: false })) : [];
        return route.fulfill({ json: { status: 'listing', path: root, parentPath: null, breadcrumbs: [], locations: [],
          entries: rows, nextOffset: body.mode === 'file' && !body.offset ? 100 : null, truncated: false } });
      }
      if (request.method() !== 'GET') {
        writes.push(pathname);
        return route.fulfill({ status: 409, json: { error: 'Synthetic fixture blocks writes' } });
      }
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, filePickerProvider: 'orkeva',
        // Successful GETs use the server's normalized complete settings wire shape.
        keymap: { version: 1, user: [], profiles: [], workspaces: [] }, keybindings: {}, appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      if (pathname === '/api/projects/' + project.id + '/files') return route.fulfill({ json: { files: [] } });
      return route.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const selectCount = () => requests.filter(body => body.action === 'select').length;
    const openFile = async () => {
      await button(page, t.project).click();
      await page.getByRole('dialog', { name: t.project, exact: true }).getByRole('option').filter({ hasText: project.name }).click();
      const draft = page.getByPlaceholder(t.draft);
      await draft.fill('Keep synthetic draft ');
      await draft.press('End');
      await draft.press('@');
      await button(page, t.browse).click();
      const dialog = page.getByRole('dialog', { name: t.file, exact: true });
      const list = dialog.getByRole('listbox');
      await list.getByRole('option', { name: name(1), exact: true }).waitFor();
      await focused(page, list);
      return { dialog, list };
    };
    if (scenario === 'cursor' || scenario === 'folder-cursor') {
      // The row named to assistive technologies must be the same row moved by the first key.
      const directory = scenario === 'folder-cursor';
      const { dialog, list } = directory ? await (async () => {
        await button(page, t.add).click();
        const dialog = page.getByRole('dialog', { name: t.folder, exact: true });
        const list = dialog.getByRole('listbox');
        await list.getByRole('option', { name: 'folder-1', exact: true }).waitFor();
        await focused(page, list);
        return { dialog, list };
      })() : await openFile();
      const checkActive = async n => {
        const row = list.getByRole('option', { name: directory ? 'folder-' + n : name(n), exact: true });
        assert.equal(await list.getAttribute('aria-activedescendant'), await row.getAttribute('id'));
        await focused(page, list);
      };
      await checkActive(1);
      assert.equal(await list.getByRole('option', { selected: true }).count(), 0, 'initial focus is not a selection');
      await page.keyboard.press('ArrowDown'); await checkActive(2);
      await page.keyboard.press('ArrowUp'); await checkActive(1);
      await page.keyboard.press('ArrowUp'); await checkActive(1);
      await page.keyboard.press('End'); await checkActive(directory ? 3 : 100);
      await page.keyboard.press('Home'); await checkActive(1);
      assert.equal(selectCount(), 0, 'movement must not accept the file');
      await button(dialog, t.cancel).click();
    }
    if (scenario === 'selection') {
      const { dialog, list } = await openFile();
      const first = list.getByRole('option', { name: name(1), exact: true });
      const confirm = button(dialog, t.file);
      assert(await confirm.isDisabled(), 'initial highlight must not select');
      await page.keyboard.press('Space');
      assert.equal(await first.getAttribute('aria-selected'), 'true', 'first Space selects');
      assert(!(await confirm.isDisabled()));
      await page.keyboard.press('Space');
      assert.equal(await first.getAttribute('aria-selected'), 'false', 'second Space must cancel single selection');
      assert(await confirm.isDisabled(), 'cleared selection must disable Confirm');
      await page.keyboard.press('Control+Enter');
      await paint(page);
      assert.equal(selectCount(), 0, 'confirm after cancellation sent a selection request');
      assert(await dialog.isVisible());
      await page.keyboard.press('Space');
      await page.keyboard.press('Control+Enter');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(selectCount(), 1);
      assert.equal(requests.find(body => body.action === 'select').path, entry(1).path);
    }
    if (scenario === 'pagination') {
      const { dialog, list } = await openFile();
      await page.keyboard.press('Space'); // old highlight near start
      const box = await list.evaluateHandle(node => {
        for (let parent = node.parentElement; parent; parent = parent.parentElement)
          if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
        throw Error('Missing scrolling results');
      });
      await box.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await paint(page);
      const before = await box.evaluate(node => node.scrollTop);
      assert(before > 1000, 'fixture did not scroll to page-end');
      failPage = true;
      if (zh) await button(dialog, t.more).tap();
      else await button(dialog, t.more).click();
      await button(dialog, t.retry).waitFor();
      assert.equal(await box.evaluate(node => node.scrollTop), before, 'failed page jumped to highlight');
      if (zh) await button(dialog, t.retry).tap();
      else await button(dialog, t.retry).click();
      await list.getByRole('option', { name: name(120), exact: true }).waitFor();
      await paint(page);
      assert.equal(await box.evaluate(node => node.scrollTop), before, 'appending a page jumped to highlight');
      assert.equal(await list.getByRole('option').count(), 120);
      await focused(page, list);
      assert.equal(selectCount(), 0);
      await button(dialog, t.cancel).click();
    }
    if (scenario === 'retry') {
      failInitial = true;
      await button(page, t.add).click();
      const dialog = page.getByRole('dialog', { name: t.folder, exact: true });
      const retry = button(dialog, t.retry);
      await retry.waitFor();
      await retry.click();
      await page.waitForFunction(({ label, root }) => Array.from(document.querySelectorAll('input')).some(e => e.getAttribute('aria-label') === label && e.value === root), { label: t.location, root });
      const confirm = button(dialog, t.folder);
      assert(!(await confirm.isDisabled()), 'initial browse retry returned a list but cannot confirm');
      await focused(page, dialog.getByRole('listbox'));
      await button(dialog, t.cancel).click();
    }
    assert.deepEqual(writes, [], 'non-picker mutation');
    assert.deepEqual(errors, []);
    console.log(locale + ' picker ' + scenario + ' passed');
  } finally { await page.close(); }
}
