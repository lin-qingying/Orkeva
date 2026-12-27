import assert from 'node:assert/strict';
import { AppSettingsSchema, GraphSchema, ProjectSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

export async function exerciseEditorUri(browser, { url }, locale) {
  const zh = locale === 'zh-CN';
  const t = (en, cn) => zh ? cn : en;
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const project = ProjectSchema.parse({
    id: 'qa-editor-project', name: 'Synthetic editor project', repoPath: '/work/Design #2/synthetic folder',
    createdAt: 1, updatedAt: 1,
  });
  const ordinary = ProjectSchema.parse({
    id: 'qa-ordinary-project', name: 'Synthetic ordinary project', repoPath: '/work/ordinary',
    createdAt: 2, updatedAt: 2,
  });
  const literal = ProjectSchema.parse({
    id: 'qa-literal-project', name: 'Synthetic literal path project', repoPath: '/work/问 ? %2F/a\\b:19:4',
    createdAt: 3, updatedAt: 3,
  });
  const task = { id: 'qa-editor-task', projectId: project.id, title: 'Synthetic editor task', status: 'idle',
    pinned: false, archived: false, nodeCount: 3, hasGraph: true, model: '', createdAt: 1, updatedAt: 1 };
  const targets = [
    { id: 'editor-drive', path: 'C:\\Work\\设计 #2\\100%', normalized: '/C:/Work/设计 #2/100%',
      expected: 'vscode://file/C:/Work/%E8%AE%BE%E8%AE%A1%20%232/100%25' },
    { id: 'editor-unc', path: '\\\\server\\share\\设计 #2\\%2F', normalized: '//server/share/设计 #2/%2F',
      expected: 'vscode://file//server/share/%E8%AE%BE%E8%AE%A1%20%232/%252F' },
    { id: 'editor-fallback', normalized: project.repoPath, expected: 'vscode://file/work/Design%20%232/synthetic%20folder' },
  ];
  const graph = GraphSchema.parse({ id: 'qa-editor-graph', taskId: task.id, title: task.title, repoPath: project.repoPath,
    rootGoal: 'Never execute', status: 'idle', edges: [], createdAt: 1, updatedAt: 1,
    nodes: targets.map((target, index) => ({ id: target.id, title: 'Synthetic ' + target.id, type: 'code', nodeKind: 'process',
      prompt: 'Never execute', status: 'pending', position: { x: 80 + index * 450, y: 100 }, userPositioned: true,
      meta: target.path ? { worktreePath: target.path } : undefined })),
  });
  const writes = [], errors = [], observations = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.qaEditorOpens = [];
    // Never launch an installed editor or open a native protocol prompt.
    window.open = (...args) => { window.qaEditorOpens.push(args); return null; };
  });
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      writes.push([request.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'No fixture operations permitted' } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings } });
    if (path === '/api/projects') return route.fulfill({ json: { projects: [project, ordinary, literal] } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (path === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
    if (path === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (path === '/api/projects/' + literal.id) return route.fulfill({ json: { project: literal } });
    if (path === '/api/projects/' + ordinary.id) return route.fulfill({ json: { project: ordinary } });
    if (path === '/api/projects/' + project.id + '/git-changes') return route.fulfill({ json: { changes: [], diff: '' } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    if (path === '/api/catalog/status') return route.fulfill({ json: { status: { modelCount: 0, lastSyncAt: 0 } } });
    return route.fulfill({ status: 404, json: { error: 'No real fixture data' } });
  });
  const act = async control => {
    await control.scrollIntoViewIfNeeded(); await paint(page);
    assert((await hitSamples(control)).center, 'real control center must be reachable');
    if (zh) await control.tap(); else await control.click();
  };
  const openEditor = async (surface, name, expected, normalized) => {
    await act(button(surface, t('Open in Editor', '在编辑器中打开')));
    const calls = await page.evaluate(() => window.qaEditorOpens);
    assert.equal(calls.length, observations.length + 1);
    const [uri, target, options] = calls.at(-1), parsed = new URL(uri);
    observations.push({ name, uri, target, options, host: parsed.host, query: parsed.search, hash: parsed.hash,
      path: decodeURIComponent(parsed.pathname), expected, normalized });
  };
  const sidebar = page.locator('#workbench-sidebar');
  const settingsDialog = page.getByRole('dialog', { name: t('Project settings', '项目设置'), exact: true });
  const openSettings = async record => {
    const row = button(sidebar, record.name);
    await row.waitFor();
    const menu = button(row.locator('xpath=ancestor::*[@data-context-actions][1]'), t('Project actions: ', '项目操作：') + record.name);
    if (!zh) await row.hover();
    await act(menu);
    await act(page.getByRole('menuitem', { name: t('Project settings', '项目设置'), exact: true }));
    await settingsDialog.waitFor();
  };
  const close = async dialog => {
    await act(button(dialog, t('Close', '关闭'))); await dialog.waitFor({ state: 'hidden' });
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await openSettings(project);
    await openEditor(settingsDialog, 'project settings', targets[2].expected, project.repoPath);
    await close(settingsDialog);
    await openSettings(ordinary);
    await openEditor(settingsDialog, 'ordinary project', 'vscode://file/work/ordinary', ordinary.repoPath);
    await close(settingsDialog);
    await openSettings(literal);
    await openEditor(settingsDialog, 'literal POSIX project',
      'vscode://file/work/%E9%97%AE%20%3F%20%252F/a%5Cb%3A19%3A4', literal.repoPath);
    await close(settingsDialog);
    const row = button(sidebar, task.title);
    if (!await row.isVisible()) await act(button(sidebar, project.name));
    await act(row);
    const header = page.locator('header.orkeva-titlebar');
    if (zh) {
      const collapse = button(page, '收起侧边栏');
      if (await collapse.isVisible()) await act(collapse);
    }
    await act(button(header, t('Changes', '变更与快照')));
    const drawer = page.getByRole('dialog', { name: t('Changes & Checkpoints', '变更与快照'), exact: true });
    await openEditor(drawer, 'changes', targets[2].expected, project.repoPath);
    await close(drawer);
    for (const target of targets) {
      await act(button(page, t('Fit view', '适应视图')));
      const card = page.getByTestId('rf__node-' + target.id);
      await card.waitFor();
      // A node card has nested controls. Real pointer must land on its body.
      const point = await card.evaluate(el => {
        const r = el.getBoundingClientRect();
        for (const dy of [.4,.5,.7]) for (const dx of [.5,.25,.75]) {
          const x = r.x + r.width * dx, y = r.y + r.height * dy, hit = document.elementFromPoint(x,y);
          if (el.contains(hit) && !hit.closest('button')) return { x, y };
        }
        return null;
      });
      assert(point, 'actual node card must be visible');
      if (zh) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
      const inspector = page.locator('[data-node-inspector-region="' + target.id + '"]');
      await inspector.waitFor();
      await openEditor(inspector, target.id, target.expected, target.normalized);
      await act(button(inspector, t('Close node details', '关闭节点详情')));
      await inspector.waitFor({ state: 'hidden' });
    }
    console.log(locale, 'external editor URI observations', JSON.stringify(observations));
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    for (const observation of observations) {
      assert.equal(observation.uri, observation.expected, observation.name + ' exact URI');
      assert.equal(observation.host, 'file');
      assert.equal(observation.query, '');
      assert.equal(observation.hash, '');
      assert.equal(observation.path, observation.normalized);
      assert.equal(observation.target, '_blank');
      assert.equal(observation.options, 'noopener');
    }
  } finally { await page.close(); }
}
