import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const labels = {
  'en-US': { changes: 'Changes', title: 'Changes & Checkpoints', close: 'Close', ide: 'Open in Editor', repo: 'Working tree (1)', refresh: 'Refresh working tree', path: 'Directory path' },
  'zh-CN': { changes: '变更与快照', title: '变更与快照', close: '关闭', ide: '在编辑器中打开', repo: '工作区 Git (1)', refresh: '刷新工作区 Git', path: '仓库目录路径' },
};
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

const file = 'synthetic-diff.txt';
const rawPatch = '@@ raw preview @@\n' + 'x'.repeat(1500);
const patch = wide => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
  '@@ -1,2 +1,2 @@', '--- PREVIOUS_SQL_COMMENT', '+++ counter;', wide ? ' ' + 'long-context-'.repeat(120) : ' short',
].join('\n');

async function checkDiffReader(page, drawer, close, { locale, wide }) {
  // Use the hunk heading to locate even the prior, unnamed overflow box.
  const heading = drawer.getByText('@@ -1,2 +1,2 @@', { exact: true });
  const facts = await heading.evaluate(el => {
    let viewport = el.parentElement;
    while (viewport && !['auto', 'scroll'].includes(getComputedStyle(viewport).overflowX)) viewport = viewport.parentElement;
    const card = viewport?.parentElement;
    return {
      width: viewport?.clientWidth, content: viewport?.scrollWidth, tabIndex: viewport?.tabIndex,
      counts: card?.querySelector('.tabular-nums')?.textContent,
      removed: card?.textContent.includes('--- PREVIOUS_SQL_COMMENT'),
      added: card?.textContent.includes('+++ counter;'),
    };
  });
  const snapshot = await drawer.ariaSnapshot();
  assert(facts.removed && facts.added && facts.counts === '+1-1'
    && snapshot.includes('--- PREVIOUS_SQL_COMMENT') && snapshot.includes('+++ counter;'),
    'Hunk edits must reach the visual and accessible diff with correct counts: ' + JSON.stringify(facts));
  const region = drawer.getByRole('region', { name: (locale === 'zh-CN' ? '差异内容：' : 'Diff content: ') + file, exact: true });
  assert.equal(await region.count(), 1);
  assert.equal(facts.content > facts.width, wide, 'fixture geometry no longer exercises overflow');
  assert.equal(facts.tabIndex, wide ? 0 : -1);
  // Starting at the real initial focus, include only overflowing content
  // in the tab cycle. No focus(), injected key event or script scrolling.
  let reached = false;
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (await close.evaluate(el => el === document.activeElement)) break;
    if (await region.evaluate(el => el === document.activeElement)) {
      reached = true;
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(el => el.scrollLeft > 0 && el === document.activeElement, await region.elementHandle());
    }
  }
  assert.equal(reached, wide);
  await focused(page, close);
}

export async function exerciseChangesDrawerLayout(browser, { url, projectRoot }, { locale = 'en-US', width = 1280, overflowPath = false } = {}) {
  const text = labels[locale];
  const page = await makeIsolatedPage(browser, url, { viewport: { width, height: width < 500 ? 700 : 820 }, locale, hasTouch: width < 500 });
  const errors = [], writes = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const original = await page.request.get(url + '/api/settings');
    const { settings } = await original.json();
    const repoPath = overflowPath
      ? projectRoot + '/' + Array.from({ length: 5 }, (_, index) => 'long-source-目录-' + String(index) + '-' + 'a'.repeat(120)).join('/')
      : projectRoot;
    const project = { id: 'synthetic-long-changes-project', name: 'Synthetic long directory', repoPath,
      description: '', instructions: '', pinnedFiles: [], defaultModel: '', detectedDocs: [],
      gitStatus: { isGitRepo: true, branch: 'synthetic', dirtyCount: 1, ahead: 0, behind: 0 }, createdAt: 1, updatedAt: 1, taskCount: 1 };
    const task = { id: 'synthetic-long-changes-task', projectId: project.id, title: 'Synthetic long directory task',
      status: 'idle', pinned: false, archived: false, model: '', nodeCount: 0, hasGraph: false, createdAt: 1, updatedAt: 1 };
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        writes.push([request.method(), pathname]);
        return route.fulfill({ status: 409, json: { error: 'synthetic fixture rejects all writes' } });
      }
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph: null, messages: [], chatRevision: 0, runs: {} } });
      if (pathname.startsWith('/api/tasks/' + task.id + '/')) return route.fulfill({ json: { messages: [], revision: 0 } });
      if (pathname === '/api/projects/' + project.id + '/git-changes') {
        reads.push(pathname);
        return route.fulfill({ json: { changes: [{ path: file, status: 'M', staged: false }], diff: overflowPath ? '' : reads.length === 3 ? rawPatch : patch(reads.length === 1) } });
      }
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const action = button(sidebar, task.title);
    if (!(await action.isVisible())) await button(sidebar, project.name).click();
    await action.click();
    const changes = button(page, text.changes);
    const drawer = page.getByRole('dialog', { name: text.title, exact: true });
    const close = button(drawer, text.close);
    const ide = button(drawer, text.ide);
    const checkHeader = async () => {
      await drawer.getByText(file, { exact: true }).first().waitFor();
      await paint(page);
      await focused(page, close);
      for (const [label, control] of [[text.ide, ide], [text.repo, button(drawer, text.repo)]]) {
        assert.equal(await control.getAttribute('data-tooltip-content'), label, 'labeled icon must share the button tooltip');
        assert(await control.locator('svg').evaluate(svg => !!svg.closest('[aria-hidden="true"]')), 'decorative icon must stay out of the accessible name');
      }
      assert.equal(await button(drawer, text.repo).getAttribute('aria-pressed'), 'true');
      for (const control of [close, ide, button(drawer, text.refresh), button(drawer, text.repo)]) {
        const hit = await hitSamples(control);
        assert.equal(hit.hits, 9, 'unreachable changes action ' + await control.getAttribute('aria-label') + ': ' + JSON.stringify(hit));
        assert(hit.rect.left >= 0 && hit.rect.right <= width + 0.5, 'actions must stay within viewport');
      }
      assert(await close.locator('svg').isVisible(), 'close glyph is not visible');
      const glyph = await close.locator('svg').evaluate(node => {
        const rect = node.getBoundingClientRect();
        return node.closest('button')?.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      });
      assert(glyph, 'close glyph center is not physically actionable');
      assert(await drawer.getByText(repoPath, { exact: true }).isVisible(), 'the full source path was removed');
      const region = drawer.getByRole('region', { name: text.path, exact: true });
      assert.equal(await region.textContent(), repoPath, 'source path must not be shortened or altered');
      const pathGeometry = await region.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = node.getBoundingClientRect();
        return { withinWidth: Array.from(range.getClientRects()).every(row => row.left >= rect.left - 1 && row.right <= rect.right + 1),
          width: node.clientWidth, scrollWidth: node.scrollWidth, height: node.clientHeight, scrollHeight: node.scrollHeight };
      });
      assert(pathGeometry.withinWidth, 'path glyphs overflow their horizontal boundary');
      assert(pathGeometry.scrollWidth <= pathGeometry.width + 1, 'path introduced horizontal overflow');
      assert.equal(await region.evaluate(node => node.tabIndex), overflowPath ? 0 : -1, 'only actual path overflow should add a keyboard stop');
      if (overflowPath) {
        assert(pathGeometry.scrollHeight > pathGeometry.height, 'long path fixture must require keyboard scrolling');
        await page.keyboard.press('Tab');
        await focused(page, region);
        await page.keyboard.press('End');
        await page.waitForFunction(node => node.scrollTop > 0, await region.elementHandle());
        // Even scrolling the entire path never moves the header actions.
        assert.equal((await hitSamples(close)).hits, 9);
        await page.keyboard.press('Shift+Tab');
        await focused(page, close);
      } else {
        await page.keyboard.press('Tab');
        assert(!(await region.evaluate(node => node === document.activeElement)), 'a short path unexpectedly consumed Tab');
        await page.keyboard.press('Shift+Tab');
        await focused(page, close);
      }
    };
    await changes.click();
    await checkHeader();
    if (!overflowPath) await checkDiffReader(page, drawer, close, { locale, wide: true });
    await page.keyboard.press('Enter');
    await drawer.waitFor({ state: 'hidden' });
    await focused(page, changes);
    await changes.click();
    await checkHeader();
    if (!overflowPath) {
      await checkDiffReader(page, drawer, close, { locale, wide: false });
      // Some artifacts have no git file headers. Their unaltered raw text is
      // readable via the same native overflow mechanism.
      await button(drawer, text.refresh).click();
      const raw = drawer.getByRole('region', { name: locale === 'zh-CN' ? '差异内容' : 'Diff content', exact: true });
      await raw.waitFor();
      assert.equal(await raw.locator('pre').textContent(), rawPatch);
      // Refresh can briefly disable its control; follow real Tab order
      // rather than assuming refresh retained focus.
      for (let i = 0; i < 12 && !(await raw.evaluate(el => document.activeElement === el)); i++)
        await page.keyboard.press('Tab');
      await focused(page, raw);
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(el => el.scrollLeft > 0, await raw.elementHandle());
    }
    if (width < 500) await close.tap();
    else await close.click();
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(reads.length, overflowPath ? 2 : 3);
    assert.deepEqual(writes, [], 'drawer exercise tried to mutate a user workspace');
    assert.deepEqual(errors, []);
    console.log('Changes drawer', locale, width, overflowPath ? 'long path' : 'official path', 'passed');
  } finally { await page.close(); }
}
