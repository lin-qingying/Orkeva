import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const waitFor = async (predicate, label) => {
  const end = Date.now() + 8000;
  while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
  assert(predicate(), label);
};
const drop = (target, files, plainText) => target.evaluate((element, { files, plainText }) => {
  const transfer = new DataTransfer();
  for (const file of files) {
    const bytes = file.bytes === undefined ? file.text : new Uint8Array(file.bytes);
    transfer.items.add(new File([bytes], file.name, { type: file.type }));
  }
  if (plainText !== undefined) transfer.setData('text/plain', plainText);
  const r = element.getBoundingClientRect();
  const dispatch = type => element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true,
    dataTransfer: transfer, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
  const over = dispatch('dragover'), dropped = dispatch('drop');
  return { over, dropped, files: transfer.files.length };
}, { files, plainText });

export async function exerciseCanvasDropContract(browser, { url, projectRoot }, locale = 'en-US', { legacy = false } = {}) {
  const zh = locale === 'zh-CN';
  const words = zh ? { add: '新建节点', dialog: '新建画布节点', title: '节点标题', count: '一次最多拖入 4 个文件，未导入任何文件。',
    text: '文本文件超过 40000 字符限制，未导入任何文件。', size: '文件超过 25 MiB 限制，未导入任何文件。' }
    : { add: 'Add node', dialog: 'Create canvas node', title: 'Title', count: 'At most 4 files can be dropped at once. Nothing was imported.',
      text: 'A text file exceeds 40000 characters. Nothing was imported.', size: 'A file exceeds 25 MiB. Nothing was imported.' };
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: 1400, height: 900 } });
  const { settings } = await (await page.request.get(url + '/api/settings')).json();
  const now = Date.now();
  const project = { id: 'qa-drop-project', name: 'Synthetic drop project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 1, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const task = { id: 'qa-drop-task', projectId: project.id, title: 'Synthetic drop task', status: 'idle', hasGraph: true,
    nodeCount: 1, model: '', archived: false, pinned: false, createdAt: now, updatedAt: now };
  const graph = { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Synthetic only', repoPath: projectRoot,
    status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes: [{
      id: 'qa-drop-existing', title: 'Existing synthetic node', type: 'code', nodeKind: 'process', status: 'completed',
      prompt: 'Never execute', position: { x: 10, y: 40 }, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
      config: { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 },
    }] };
  const nodePath = '/api/tasks/' + task.id + '/nodes', assetPath = '/api/assets/' + task.id;
  const writes = [], unexpected = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  // Every non-GET is blocked or served from synthetic data BEFORE any drop.
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method !== 'GET') {
      if (method === 'POST' && pathname === nodePath) {
        const body = request.postDataJSON();
        writes.push({ path: pathname, body });
        return route.fulfill({ status: 201, json: { node: { ...body, id: 'never-persist-node-' + writes.length } } });
      }
      if (method === 'POST' && pathname === assetPath) {
        const body = request.postDataJSON();
        writes.push({ path: pathname, body });
        return route.fulfill({ status: 201, json: { asset: { assetUrl: '/synthetic/never-persist', fileName: body.fileName, mimeType: body.mimeType } } });
      }
      unexpected.push([method, pathname]);
      return route.fulfill({ status: 409, json: { error: 'Synthetic drop fixture blocks every other write' } });
    }
    if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
    if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
    return route.continue();
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar'), row = btn(sidebar, task.title);
    if (!await row.isVisible()) await btn(sidebar, project.name).click();
    await row.click();
    const canvas = page.locator('[data-canvas-workspace-surface]');
    const pane = canvas.locator('.react-flow__pane');
    await pane.waitFor();
    const five = Array.from({ length: 5 }, (_, i) => ({ name: 'synthetic-' + i + '.txt', type: 'text/plain', text: 'Content ' + i }));
    const long = { name: 'long.txt', type: 'text/plain', text: 'a'.repeat(40000) + 'FINAL' };
    // One count overflow, followed by a mixed valid/oversize text batch. Old
    // versions submit silently partial content; the candidate must reject atomically.
    assert.equal((await drop(pane, five)).files, 5);
    if (legacy) {
      await waitFor(() => writes.length === 4, 'legacy count truncation not reproduced');
      assert.deepEqual(writes.map(w => w.body.title), five.slice(0, 4).map(f => f.name));
      await drop(pane, [long]);
      await waitFor(() => writes.length === 5, 'legacy text truncation not reproduced');
      assert.equal(writes[4].body.artifactEntity.content, long.text.slice(0, 40000));
      assert.equal(writes[4].body.artifactEntity.revisions[0].content, long.text.slice(0, 40000));
    } else {
      await page.getByRole('alert').filter({ hasText: words.count }).waitFor();
      assert.deepEqual(writes, []);
      await drop(pane, [five[0], long]);
      await page.getByRole('alert').filter({ hasText: words.text }).waitFor();
      assert.deepEqual(writes, [], 'first valid file was imported before invalid text was discovered');
      await drop(pane, [five[0], { name: 'oversize.bin', type: 'application/octet-stream', bytes: 25 * 1024 * 1024 + 1 }]);
      await page.getByRole('alert').filter({ hasText: words.size }).waitFor();
      assert.deepEqual(writes, [], 'count/byte constraints must precede every write');
    }
    await btn(canvas, words.add).click();
    const dialog = page.getByRole('dialog', { name: words.dialog, exact: true });
    await dialog.waitFor();
    const title = dialog.getByRole('textbox', { name: words.title, exact: true });
    await title.fill('Synthetic unopened form draft');
    const before = writes.length;
    await drop(title, [five[4]]);
    if (legacy) {
      await waitFor(() => writes.length === before + 1, 'legacy foreground drop did not leak to canvas');
      assert.equal(writes.at(-1).body.title, five[4].name);
    } else {
      await paint(page);
      assert.equal(writes.length, before);
      assert.equal(await title.inputValue(), 'Synthetic unopened form draft');
    }
    // A non-file drag must not be prevented by a background canvas handler.
    const textOnly = await drop(title, [], 'Native editor text');
    if (legacy) assert.equal(textOnly.dropped, false);
    else assert.deepEqual(textOnly, { over: true, dropped: true, files: 0 });
    await page.keyboard.press('End');
    await page.keyboard.type(' and typing');
    assert.equal(await title.inputValue(), 'Synthetic unopened form draft and typing');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    if (legacy) {
      console.log(locale + ' legacy red: 5→4 files; 40005→40000 characters; foreground file drop triggers background node, native text drop cancelled');
      return;
    }
    // Valid mixed batch remains wholly processed. The entire boundary-sized
    // text and its initial revision must match, and the binary is mock-uploaded.
    const boundary = { name: 'boundary.txt', type: 'text/plain', text: 'b'.repeat(39997) + '末尾!' };
    const binary = { name: 'small.bin', type: 'application/octet-stream', bytes: 4 };
    await drop(pane, [boundary, binary, five[1], five[2]]);
    await waitFor(() => writes.length === 5, 'valid four-file import did not complete');
    assert.deepEqual(writes.map(w => w.path), [nodePath, assetPath, nodePath, nodePath, nodePath]);
    assert.equal(writes[0].body.artifactEntity.content, boundary.text);
    assert.equal(writes[0].body.artifactEntity.revisions[0].content, boundary.text);
    assert.equal(writes[1].body.fileName, binary.name);
    assert.deepEqual(writes.slice(2).map(w => w.body.title), [binary.name, five[1].name, five[2].name]);
    assert.deepEqual({ unexpected, errors }, { unexpected: [], errors: [] });
    console.log(locale + ' drop contract: atomic preflight rejects invalid count/text/size with zero writes; foreground form owns its drop; 4 valid files fully retained with synthetic asset upload');
  } finally { await page.close(); }
}
