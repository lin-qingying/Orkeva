import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema } from '../../packages/shared/dist/index.js';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
export async function exerciseComposerFileSearch(browser, { url, projectRoot }, locale = 'en-US', { legacy = false } = {}) {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: zh ? 760 : 820 },
    hasTouch: zh, isMobile: zh, deviceScaleFactor: 1 });
  const click = el => zh ? el.tap() : el.click();
  const now = Date.now();
  const projects = ['Alpha', 'Beta'].map((name, i) => ProjectSchema.parse({ id: 'qa-search-' + i, name, repoPath: projectRoot + '/' + name,
    createdAt: now, updatedAt: now, taskCount: 0, defaultModel: '', pinnedFiles: [], detectedDocs: [] }));
  const settings = AppSettingsSchema.parse({ locale, filePickerProvider: 'system', appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const reads = [], select = [], denied = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws', () => {});
  await page.route('**/api/**', async route => {
    const req = route.request(), target = new URL(req.url()), path = target.pathname;
    if (req.method() === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path.match(/^\/api\/projects\/qa-search-\d\/files$/)) {
        const reply = Promise.withResolvers();
        reads.push({ req, reply, query: target.searchParams.get('q'), project: path.split('/')[3] });
        return route.fulfill(await reply.promise);
      }
      return route.continue();
    }
    if (req.method() === 'POST' && path === '/api/workspace/picker') {
      const data = req.postDataJSON(); select.push(data);
      assert.deepEqual(data, { action: 'select', mode: 'file', projectId: projects[1].id, relativePath: 'fresh.md' });
      return route.fulfill({ json: { status: 'selected', kind: 'file', path: projects[1].repoPath + '/fresh.md', relativePath: 'fresh.md' } });
    }
    denied.push([req.method(), path]); return route.fulfill({ status: 409, json: { error: 'Fixture blocks all actual mutations and tool execution' } });
  });
  const cdp = await page.context().newCDPSession(page);
  const ax = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n => !n.ignored).map(n => [n.role?.value, n.name?.value]);
  const input = page.getByRole('combobox', { name: zh ? '搜索项目文件…' : 'Search repository files…', exact: true });
  const list = page.getByRole('listbox', { name: zh ? '项目文件' : 'Project files', exact: true });
  const status = page.getByRole('status').filter({ hasText: zh ? '正在搜索' : 'Searching files' });
  const empty = page.getByRole('status').filter({ hasText: zh ? '未找到匹配文件' : 'No matching files' });
  const retry = button(page, zh ? '重试文件搜索' : 'Retry file search');
  const failure = page.getByRole('alert').filter({ hasText: zh ? '无法搜索项目文件' : 'Could not search project files' });
  const projectPickerLabel = zh ? '选择项目' : 'Select project';
  const projectPicker = button(page, projectPickerLabel);
  const draft = page.getByPlaceholder(zh ? /^描述目标/ : /^Describe your goal/);
  async function chooseProject(index) {
    await click(projectPicker);
    const dialog = page.getByRole('dialog', { name: projectPickerLabel, exact: true });
    await click(dialog.getByRole('option').filter({ hasText: projects[index].name }));
    await dialog.waitFor({ state: 'hidden' });
  }
  async function request(index, project, query) {
    const deadline = Date.now() + 10000;
    while (!reads[index] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert(reads[index], 'Expected request: ' + index);
    assert.deepEqual([reads[index].project, reads[index].query], [projects[project].id, query]);
    return reads[index];
  }
  async function resolve(item, receipt) {
    const received = page.waitForResponse(response => response.request() === item.req);
    item.reply.resolve(receipt);
    await (await received).finished(); await paint(page);
  }
  const failed = { status: 503, json: { error: 'Synthetic file index unavailable' } };
  const openSearch = async () => { await draft.press('End'); await draft.press('@'); await focused(page, input); };
  const search = async (query, index, project = 0) => { await input.fill(query); return request(index, project, query); };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await chooseProject(0);
    const draftText = 'Preserve actual draft ';
    await draft.fill(draftText); await openSearch();
    await resolve(await request(0, 0, ''), { json: { files: ['sample.md'] } });
    await list.getByRole('option', { name: 'sample.md' }).waitFor();
    const sampled = await search('sample', 1);
    await status.waitFor(); await resolve(sampled, failed);
    if (legacy) {
      await empty.waitFor();
      assert.equal(await retry.count(), 0);
      const tree = await ax();
      assert(tree.some(([role, name]) => name === (zh ? '未找到匹配文件' : 'No matching files')));
      console.log('AT SEARCH RED', locale, JSON.stringify({ reads: reads.length, falseEmpty: true, retry: 0, selections: select.length, denied, errors }));
      return;
    }
    await failure.waitFor(); assert.equal(await empty.count(), 0); await retry.waitFor();
    let tree = await ax();
    assert(tree.some(([role, name]) => role === 'alert'));
    assert(tree.some(([role, name]) => role === 'button' && name === (zh ? '重试文件搜索' : 'Retry file search')));
    assert.equal(await list.getByRole('option').count(), 0); assert.equal(await input.getAttribute('aria-activedescendant'), null);
    await focused(page, input);
    await input.press('Home'); await input.press('Shift+ArrowRight'); await input.press('Shift+ArrowRight');
    const selection = await input.evaluate(el => [el.selectionStart, el.selectionEnd]);
    assert.deepEqual(selection, [0, 2]);
    await click(retry); await focused(page, input);
    assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), selection);
    const exactRetry = await request(2, 0, 'sample'); await status.waitFor();
    await resolve(exactRetry, { json: { files: [] } }); await empty.waitFor();
    assert.equal(await failure.count(), 0); assert.equal(await retry.count(), 0);

    const oldSuccess = await search('outdated', 3);
    const newFailure = await search('new', 4);
    await resolve(newFailure, failed); await failure.waitFor();
    await resolve(oldSuccess, { json: { files: ['wrong.md'] } });
    await failure.waitFor(); assert.equal(await list.getByRole('option').count(), 0);
    await input.press('End'); await input.press('Tab'); await page.keyboard.press('Tab');
    await focused(page, retry); await page.keyboard.press('Enter'); await focused(page, input);
    const keyboardRetry = await request(5, 0, 'new');
    await resolve(keyboardRetry, { json: { files: ['retry.md'] } });
    await list.getByRole('option', { name:'retry.md' }).waitFor();
    const oldFailure = await search('obsolete', 6);
    const newSuccess = await search('valid', 7);
    await resolve(newSuccess, { json: { files: ['valid.md'] } });
    await list.getByRole('option', { name:'valid.md' }).waitFor();
    await resolve(oldFailure, failed);
    assert.equal(await failure.count(), 0);
    await list.getByRole('option', { name:'valid.md' }).waitFor();

    // Close/reopen and change project while the old request is held; the new
    // visit starts a genuinely fresh query and never offers the old path.
    const retired = await search('retired', 8);
    await page.keyboard.press('Escape'); await input.waitFor({ state:'hidden' });
    await chooseProject(1); await openSearch();
    const newProject = await request(9, 1, '');
    await status.waitFor();
    await resolve(retired, { json: { files: ['wrong-project.md'] } });
    await status.waitFor(); assert.equal(await list.getByRole('option').count(), 0);
    await resolve(newProject, { json: { files: ['second.md', 'fresh.md'] } });
    const fresh = list.getByRole('option', { name:'fresh.md', exact:true });
    await fresh.waitFor(); await input.press('ArrowDown');
    assert.equal(await fresh.getAttribute('aria-selected'), 'true');
    assert.equal(await input.getAttribute('aria-activedescendant'), await fresh.getAttribute('id'));
    await input.press('Enter'); await input.waitFor({ state:'hidden' });
    await button(page,'fresh.md').waitFor(); await focused(page,draft);
    assert.equal(await draft.inputValue(), draftText);
    assert.equal(select.length,1);
    assert.equal(reads.length,10);
    assert.deepEqual(denied,[]); assert.deepEqual(errors,[]);
    console.log('AT SEARCH GREEN', locale, JSON.stringify({ reads:reads.length, syntheticSelections:select.length, denied, errors }));
  } finally {
    for (const item of reads) item.reply.resolve({ status:409,json:{error:'fixture cleanup'} });
    await page.close();
  }
}
