import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, focused, hitSamples } from './dialog-tab-visibility-browser.mjs';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';

const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** A search can be actionable before all its sources are confirmed, but its
 * empty state cannot claim completeness when either collection is uncertain. */
export async function exerciseSearchProjectReadRecovery(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const width = zh ? 392 : 1280, height = zh ? 810 : 820;
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh, isMobile: zh, viewport: { width, height } });
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const project = { id: 'search-project-recovery', name: 'Shared search fixture project', repoPath: '/synthetic/search-project',
    description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1 };
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: 'search-task-' + i, title: 'Shared search fixture task ' + (i + 1),
    projectId: null, status: 'idle', archived: false, pinned: false, nodeCount: 0, hasGraph: false, model: '', createdAt: 1, updatedAt: 20 - i }));
  const errors = [], writes = [], reads = [];
  const stages = ['cold', 'retry-error', 'retry-success'].map(() => Promise.withResolvers());
  let projectReads = 0, jointProjectReads = 0, jointTaskReads = 0, jointFailure = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      writes.push([request.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'Synthetic search: no writes permitted' } });
    }
    reads.push(path);
    if (path === '/api/projects') {
      if (jointFailure) return ++jointProjectReads === 1 ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: { projects: [] } });
      const index = projectReads++;
      if (index >= stages.length) return route.fulfill({ status: 503, json: { error: 'Unexpected duplicate project read' } });
      await stages[index].promise;
      return index === 2 ? route.fulfill({ json: { projects: [project] } })
        : route.fulfill({ status: 503, json: { error: 'Synthetic project read failure' } });
    }
    if (path === '/api/tasks') {
      if (jointFailure) return ++jointTaskReads === 1 ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: { tasks: [] } });
      return route.fulfill({ json: { tasks } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
    return route.fulfill({ status: 404, json: {} });
  });
  const title = zh ? '随处搜索' : 'Search Everywhere';
  const palette = page.getByRole('dialog', { name: title, exact: true });
  const input = palette.getByRole('combobox');
  const resultList = palette.getByRole('listbox');
  const option = name => resultList.getByRole('option', { name, exact: true });
  const noResults = palette.getByText(zh ? '无匹配项' : 'No results found', { exact: true });
  const projectLoading = palette.getByRole('status').filter({ hasText: zh ? '正在加载项目' : 'Loading projects' });
  const projectError = palette.getByRole('alert').filter({ hasText: zh ? '无法加载项目。' : 'Could not load projects.' });
  const retry = palette.getByRole('button', { name: zh ? '重新加载项目' : 'Retry loading projects', exact: true });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Accessibility.enable');
  const active = async name => expectComboboxOption(page, cdp, { input, list: resultList,
    result: option(name), name, queryName: await input.getAttribute('aria-label') });
  const incomplete = async () => {
    await paint(page);
    assert.equal(await noResults.count(), 0, 'Search announced global emptiness while a project collection was unconfirmed');
    assert(await palette.isVisible());
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const expand = page.getByRole('button', { name: zh ? '展开侧边栏' : 'Expand sidebar', exact: true });
    if (await expand.isVisible()) await expand.click();
    const launcher = page.locator('#workbench-sidebar').getByRole('button', { name: title, exact: true });
    await launcher.click();
    await input.fill(tasks[0].title);
    await active(tasks[0].title); // Tasks already confirmed while projects are still pending.
    assert.equal(projectReads, 1);
    await input.fill(project.name);
    await incomplete();
    await projectLoading.waitFor();
    assert.equal(await input.getAttribute('aria-activedescendant'), null);
    stages[0].resolve();
    await projectError.waitFor();
    await incomplete();
    assert.equal(await input.inputValue(), project.name);
    await focused(page, input);

    // Retry joins the palette's ordinary Escape owner instead of creating
    // a Tab stop from which the search cannot be dismissed by keyboard.
    await input.press('Tab'); await focused(page, retry);
    await retry.press('Shift+Escape'); await incomplete();
    await retry.press('Escape'); await palette.waitFor({ state: 'hidden' });
    await focused(page, launcher);
    await launcher.click(); await projectError.waitFor(); await focused(page, input);
    assert.equal(projectReads, 1); // Dismissing/reopening is not a read retry.

    // Existing matches are still accessible in a short window with feedback.
    await input.fill('Shared search fixture');
    await active(tasks[0].title);
    await page.setViewportSize({ width, height: 320 });
    await paint(page);
    assert((await hitSamples(input)).center);
    const scroller = resultList.locator('..');
    assert(await scroller.evaluate(el => el.scrollHeight > el.clientHeight));
    for (let i = 1; i < tasks.length; i++) await page.keyboard.press('ArrowDown');
    await active(tasks.at(-1).title);
    assert((await hitSamples(option(tasks.at(-1).title))).center, 'feedback clipped the keyboard-selected option');
    await page.keyboard.press('Tab');
    await focused(page, retry);
    assert((await hitSamples(retry)).center, 'retry focus target clipped');
    await page.keyboard.press('Shift+Tab');
    await focused(page, input);
    await page.keyboard.press('Tab');
    await focused(page, retry);
    // A rapid double pointer activation must not activate an existing match
    // after the retry control turns into pending feedback.
    await retry.dblclick();
    await projectLoading.waitFor();
    await focused(page, input);
    await active(tasks.at(-1).title);
    assert.equal(await input.inputValue(), 'Shared search fixture');
    assert.equal(await retry.count(), 0);
    await incomplete();
    stages[1].resolve();
    await projectError.waitFor();
    await active(tasks.at(-1).title);
    assert.equal(projectReads, 2);

    // Retry via the keyboard as well. New matches must not retarget Enter.
    await page.setViewportSize({ width, height });
    await input.fill(project.name);
    await input.press('Tab'); await focused(page, retry);
    await retry.press('Enter');
    await projectLoading.waitFor();
    await focused(page, input);
    await incomplete();
    assert.equal(await input.inputValue(), project.name);
    assert.equal(projectReads, 3);
    await input.fill('Shared search fixture');
    await active(tasks[0].title);
    const previousActive = await input.getAttribute('aria-activedescendant');
    stages[2].resolve();
    await option(project.name).waitFor();
    await projectLoading.waitFor({ state: 'hidden' });
    // The new project ranks before the original first task. Keep its active
    // descendant by identity, not whatever now occupies the first index.
    assert.equal(await resultList.getByRole('option').first().getAttribute('aria-label'), project.name);
    assert.equal(await input.getAttribute('aria-activedescendant'), previousActive);
    await active(tasks[0].title);
    assert.equal(await input.inputValue(), 'Shared search fixture');
    assert.equal(await projectError.count(), 0);
    // The same palette remains a composition-safe editor. During real CDP
    // composition, even a matching active option must not execute or dismiss.
    for (const key of ['Escape', 'Enter']) {
      const prefix = 'Shared search fixture ';
      await input.fill(prefix); await input.press('End');
      await cdp.send('Input.imeSetComposition', { text: 'project', selectionStart: 7, selectionEnd: 7 });
      assert.equal(await input.inputValue(), project.name);
      await active(project.name);
      await page.keyboard.press(key); await paint(page);
      assert(await palette.isVisible(), 'composing ' + key + ' closed or activated the search');
      await focused(page, input);
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    }
    await input.fill('missing synthetic entry');
    await noResults.waitFor();
    assert.equal(await input.getAttribute('aria-activedescendant'), null);
    await input.press('Enter');
    await focused(page, input);
    await input.fill(project.name);
    await active(project.name);
    await input.press('Escape');
    await palette.waitFor({ state: 'hidden' });
    await focused(page, launcher);
    assert.equal(projectReads, 3);
    assert.equal(reads.filter(path => path === '/api/tasks').length, 1, 'project retry also reread tasks');
    // Independently failing sources each own their retry. Actual empty
    // project/task collections can be announced empty only after both return.
    jointFailure = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (await expand.isVisible()) await expand.click();
    await launcher.click();
    await input.fill('both collections are really empty');
    await projectError.waitFor();
    const taskError = palette.getByRole('alert').filter({ hasText: zh ? '无法加载任务列表。' : 'Could not load tasks.' });
    const taskRetry = palette.getByRole('button', { name: zh ? '重试任务列表' : 'Retry task list', exact: true });
    await taskError.waitFor();
    await incomplete();
    await page.setViewportSize({ width, height: 320 });
    await focused(page, input);
    await input.press('Tab'); await focused(page, retry);
    await retry.press('Tab'); await focused(page, taskRetry);
    assert((await hitSamples(taskRetry)).center);
    await taskRetry.press('Shift+Tab'); await focused(page, retry);
    await retry.press('Enter');
    await projectError.waitFor({ state: 'hidden' });
    await focused(page, input);
    await taskError.waitFor();
    await incomplete();
    assert.equal(jointProjectReads, 2);
    assert.equal(jointTaskReads, 1);
    assert.equal(await input.inputValue(), 'both collections are really empty');
    await input.press('Tab'); await focused(page, taskRetry);
    await taskRetry.press('Escape'); await palette.waitFor({ state: 'hidden' });
    await focused(page, launcher); await launcher.click(); await taskError.waitFor();
    assert.equal(jointTaskReads, 1, 'Escape/reopening retried the task collection');
    assert.equal(jointProjectReads, 2, 'Escape/reopening retried the project collection');
    await input.fill('both collections are really empty');
    await input.press('Tab'); await focused(page, taskRetry);
    await taskRetry.press('Enter');
    await noResults.waitFor();
    await focused(page, input);
    assert.equal(await input.inputValue(), 'both collections are really empty');
    assert.equal(jointTaskReads, 2);
    assert.equal(jointProjectReads, 2);
    assert.deepEqual({ writes, errors }, { writes: [], errors: [] });
    console.log(locale + ': Search project pending/503, independent GET-only retries, preserved keyboard/AX and query, both truly empty after confirmation, short viewport');
  } finally {
    for (const stage of stages) stage.resolve();
    await cdp.detach();
    await page.close();
  }
}
