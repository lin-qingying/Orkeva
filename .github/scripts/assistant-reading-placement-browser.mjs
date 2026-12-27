import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, hitSamples, focused } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const image = { name: 'synthetic-reader.png', mimeType: 'image/png', buffer: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=', 'base64') };
const draft = 'Synthetic draft remains\nSecond line\nThird line';

export async function exerciseAssistantReadingPlacement(browser, { url }, locale, { legacy = false } = {}) {
  const zh = locale === 'zh-CN', t = (en, cn) => zh ? cn : en;
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  const settings = AppSettingsSchema.parse({ locale, filePickerProvider: 'system', roleModels: { assistant: 'fixture/reader' },
    appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const project = { id: 'qa-reading-project', name: 'Synthetic reading project', repoPath: '/synthetic/reading',
    createdAt: 1, updatedAt: 1, description: '', instructions: '', pinnedFiles: [], detectedDocs: [], taskCount: 2 };
  const tasks = ['A', 'B'].map((name, i) => ({ id: 'qa-reader-' + i, title: 'Synthetic reader ' + name, projectId: project.id,
    model: 'fixture/reader', status: 'idle', pinned: false, archived: false, hasGraph: false, nodeCount: 0,
    createdAt: i + 1, updatedAt: i + 1 }));
  const makeMessage = (task, i) => ({ id: 'same-message-id-' + i, taskId: task.id, role: 'assistant', eventKind: 'message',
    content: 'Synthetic anchor ' + task.title.at(-1) + ' ' + i + '\n\n' + ('Inert conversation history, never dispatch. '.repeat(9 + i % 7)),
    attachments: [], toolSteps: [], actionCards: [], createdAt: i + 1 });
  const records = tasks.map(task => ({ task, messages: Array.from({ length: 28 }, (_, i) => makeMessage(task, i)), revision: 1 }));
  const provider = ProviderConfigSchema.parse({ id: 'fixture', name: 'Synthetic no-dispatch', enabled: true,
    endpoints: { chat: url + '/never' }, models: [{ id: 'reader', displayName: 'Synthetic reader model', source: 'manual',
      picked: true, modalities: { input: ['text', 'image'] } }] });
  const errors = [], blocked = [], assets = [], sockets = new Map();
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws', socket => {
    sockets.set(socket, null);
    socket.onMessage(raw => { const event = JSON.parse(String(raw)); if (event.type === 'subscribe') sockets.set(socket, event.taskId); });
    socket.onClose(() => sockets.delete(socket));
  });
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/assets/' + tasks[0].id) {
      const payload = request.postDataJSON();
      assets.push(payload.fileName);
      assert.equal(payload.fileName, image.name);
      return route.fulfill({ json: { asset: { fileName: payload.fileName, mimeType: image.mimeType, assetUrl: payload.dataUrl } } });
    }
    if (request.method() !== 'GET') {
      blocked.push([request.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'No real operations permitted' } });
    }
    const record = records.find(r => path === '/api/tasks/' + r.task.id || path === '/api/tasks/' + r.task.id + '/messages');
    if (record) {
      const { task, messages, revision } = record;
      return route.fulfill({ json: path.endsWith('/messages') ? { messages, revision } :
        { task, project, graph: null, messages, runs: {}, chatRevision: revision } });
    }
    return route.fulfill({ json: path === '/api/settings' ? { settings } : path === '/api/projects' ? { projects: [project] } :
      path === '/api/projects/' + project.id ? { project } : path === '/api/tasks' ? { tasks } :
      path === '/api/providers' ? { providers: [provider] } : path === '/api/providers/presets' ? { presets: [] } :
      path === '/api/catalog/status' ? { status: null } : {} });
  });
  const scope = page.locator('[data-shortcut-scope="assistant"]');
  const drawer = page.locator('[data-assistant-drawer]');
  const editor = scope.getByPlaceholder(t(/^Reply,/, /^继续对话/));
  const scroll = scope.locator('.overflow-y-auto').filter({ hasText: /Synthetic anchor [AB] 0/ }).first();
  const dock = button(drawer, t('Dock on right', '固定停靠在右侧'));
  const floating = button(drawer, t('Switch to floating drawer', '切换为浮层抽屉'));
  const title = button(page, t('Chat', '对话'));
  const close = button(drawer, t('Close', '关闭'));
  const jump = button(scope, t('Jump to bottom', '回到底部'));
  const imageChip = button(scope, t('Remove attachment: ', '移除附件：') + image.name);
  const act = async control => {
    await control.scrollIntoViewIfNeeded(); await paint(page);
    assert((await hitSamples(control)).center, 'real control center must be reachable');
    if (zh) await control.tap(); else await control.click();
  };
  const stable = async () => scroll.evaluate(el => new Promise(resolve => {
    let y = el.scrollTop, h = el.clientHeight, n = 0;
    function sample() {
      const current = el.scrollTop, height = el.clientHeight;
      n = (current === y && height === h) ? n + 1 : 0;
      y = current; h = height;
      if (n >= 7) resolve(); else requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }));
  const read = () => scroll.evaluate(el => {
    const rect = el.getBoundingClientRect(), top = rect.top + el.clientTop;
    const rows = [...el.querySelectorAll('[data-context-actions]')].map(row => {
      const name = row.querySelector('p')?.textContent;
      const r = row.getBoundingClientRect();
      return { name, top: r.top - top, height: r.height };
    }).filter(row => row.name?.startsWith('Synthetic anchor '));
    const first = rows.find(row => row.top + row.height > 0 && row.top < el.clientHeight);
    const point = [.06, .2, .4, .7].flatMap(x => [.15, .3, .5, .7].map(y => ({
      x: rect.left + rect.width * x, y: rect.top + rect.height * y,
    }))).find(p => el.contains(document.elementFromPoint(p.x, p.y)));
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight, width: el.clientWidth, height: el.clientHeight,
      first: first && { ...first, clipped: Math.max(0, -first.top / first.height) }, rows, point };
  });
  const wheelUp = async () => {
    const before = await read();
    assert(before.point, 'history needs a real wheel surface');
    await page.mouse.move(before.point.x, before.point.y);
    await page.mouse.wheel(0, -1500);
    await jump.waitFor(); await stable();
    const after = await read();
    assert(after.max - after.top > 400 && after.first, 'reader must be away from tail with a real visible message');
    return after;
  };
  const bottom = async () => {
    await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2, await scroll.elementHandle());
    await stable();
    const state = await read();
    assert(state.max - state.top <= 2);
    return state;
  };
  const keepReader = (before, after, tag) => {
    assert.notEqual(after.width, before.width, 'test must change real message wrapping');
    console.log('assistant reading placement', locale, tag, JSON.stringify({
      before: { top: before.top, max: before.max, width: before.width, anchor: before.first },
      after: { top: after.top, max: after.max, width: after.width, anchor: after.first },
    }));
    if (legacy) {
      assert(after.max - after.top <= 2, 'baseline does not reproduce forced jump to end');
      return;
    }
    assert(after.max - after.top > 400, 'switch sent older reader to end');
    const restored = after.rows.find(row => row.name === before.first.name);
    assert(restored && restored.top < after.height && restored.top + restored.height > 0,
      'same named message is no longer visible');
    const expectedOffset = before.first.top < 0 ? -restored.height * before.first.clipped : before.first.top;
    assert(Math.abs(restored.top - expectedOffset) <= 4, 'message-relative reading anchor moved unexpectedly: ' +
      JSON.stringify({ expectedOffset, actual: restored.top, before: before.first, restored }));
  };
  const assertDraft = async control => {
    await focused(page, control);
    assert((await hitSamples(control)).center);
    assert.equal(await editor.inputValue(), draft);
    await imageChip.waitFor();
    assert.equal(assets.length, 1, 'same draft should not reupload on placement handoff');
  };
  const emitMessage = async record => {
    for (let i = 0; i < 100 && ![...sockets.values()].includes(record.task.id); i++) await page.waitForTimeout(20);
    const socket = [...sockets].find(([, id]) => id === record.task.id)?.[0];
    assert(socket, 'synthetic task subscription has not mounted');
    const message = makeMessage(record.task, record.messages.length);
    record.messages.push(message); record.revision++;
    socket.send(JSON.stringify({ type: 'chat.message', taskId: record.task.id, timestamp: Date.now(), revision: record.revision, message }));
    await page.getByText(message.content.split('\n')[0], { exact: true }).waitFor();
    return message;
  };
  const visit = async task => {
    const sidebar = page.locator('#workbench-sidebar'), expand = button(page, t('Expand sidebar', '展开侧边栏'));
    if (!await sidebar.isVisible()) await act(expand);
    const row = button(sidebar, task.title);
    if (!await row.isVisible()) await act(button(sidebar, project.name));
    await act(row);
    const firstMessage = page.getByText('Synthetic anchor ' + task.title.at(-1) + ' 0', { exact: true });
    const backToChat = button(page, t('Back to chat', '返回对话'));
    await firstMessage.or(backToChat).first().waitFor();
    // A forced canvas visit may legitimately survive returning to the same
    // task. Use its actual visible Back to chat action, never force a hidden feed.
    if (!await firstMessage.isVisible() && await backToChat.isVisible()) await act(backToChat);
    await firstMessage.waitFor();
    await editor.waitFor(); await scroll.waitFor();
    if (zh) {
      const collapse = button(page, '收起侧边栏');
      if (await collapse.isVisible()) await act(collapse);
    }
  };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' }); await visit(tasks[0]);
    await bottom();
    await editor.fill(draft);
    await act(button(scope, t('Add items', '添加素材或工具')));
    const picker = page.waitForEvent('filechooser');
    await page.getByText(t('Add image', '添加图片'), { exact: true }).click();
    await (await picker).setFiles([image]);
    await imageChip.waitFor();
    await act(button(page, t('Open canvas', '切换到画布')));
    await act(title); await dock.waitFor(); await bottom();
    const previous = await wheelUp();
    await act(dock); await floating.waitFor(); await stable(); const docked = await read();
    keepReader(previous, docked, 'dock');
    await assertDraft(floating);

    const older = await wheelUp();
    // Keyboard activation intentionally transfers focus to the replacement
    // toggle, not to the message row being restored.
    await floating.focus(); await page.keyboard.press('Enter');
    await dock.waitFor(); await stable(); const floated = await read();
    keepReader(older, floated, 'float');
    await assertDraft(dock);
    if (legacy) return;

    // New confirmed messages must not steal an existing up-reader's anchor.
    const reading = await read();
    await emitMessage(records[0]); await stable();
    const appended = await read();
    assert(Math.abs(reading.top - appended.top) <= 2 && appended.max > reading.max,
      'confirmed new message stole older reader');
    await focused(page, dock);

    // At the real tail, both placements keep the current end even as the
    // composer grows and new confirmed messages arrive.
    await act(jump); await bottom(); await act(dock); await floating.waitFor(); await bottom();
    await assertDraft(floating);
    await emitMessage(records[0]); await bottom();
    await act(floating); await dock.waitFor(); await bottom();
    await assertDraft(dock);

    // Being within the pill's 80px near-end threshold is not the same as
    // already at the end. Test a real 55px wheel move, then switch width.
    if (!zh) { await act(dock); await floating.waitFor(); await bottom(); }
    const tail = await read();
    await page.mouse.move(tail.point.x, tail.point.y); await page.mouse.wheel(0, -55); await stable();
    const near = await read();
    assert(near.max - near.top > 2 && near.max - near.top < 80 && near.first);
    await act(zh ? dock : floating); await (zh ? floating : dock).waitFor(); await stable();
    const nearRestored = await read();
    const nearRow = nearRestored.rows.find(row => row.name === near.first.name);
    assert(nearRow);
    const nearOffset = near.first.top < 0 ? -nearRow.height * near.first.clipped : near.first.top;
    const attainable = Math.max(0, Math.min(nearRestored.max, nearRestored.top + nearRow.top - nearOffset));
    assert(Math.abs(nearRestored.top - attainable) <= 4,
      'near-end reader was treated as pinned rather than restoring its addressable message');
    console.log('assistant near-end reading', locale, JSON.stringify({
      oldDistance: near.max - near.top, newDistance: nearRestored.max - nearRestored.top, anchor: near.first.name,
    }));
    await assertDraft(zh ? floating : dock);
    assert(nearRestored.max - nearRestored.top > 2, 'narrower destination must not falsely pin near-end reader');
    if (zh) { await act(floating); await dock.waitFor(); await stable(); await assertDraft(dock); }

    // A newer deliberate user read is not later overwritten by an old transfer.
    const newest = await wheelUp();
    await page.waitForTimeout(250);
    assert(Math.abs((await read()).top - newest.top) <= 2);

    // A deliberate close is not a transfer. Reopening starts the ordinary
    // current conversation tail; a different task with the SAME message IDs
    // must never claim this task instance's ephemeral reading anchor.
    await act(close); await close.waitFor({ state: 'hidden' });
    await act(title); await dock.waitFor(); await bottom();
    await act(close); await close.waitFor({ state: 'hidden' });
    await visit(tasks[1]); await bottom();
    assert.equal(await editor.inputValue(), '');
    assert.equal(await imageChip.count(), 0);
    assert((await read()).rows.every(row => row.name.startsWith('Synthetic anchor B')));
    await visit(tasks[0]); await bottom();
    assert.equal(await editor.inputValue(), draft);
    await imageChip.waitFor();
    assert((await read()).rows.every(row => row.name.startsWith('Synthetic anchor A')));
    assert.deepEqual(assets, [image.name]); assert.deepEqual(blocked, []); assert.deepEqual(errors, []);
    console.log('GREEN assistant reading placement', locale,
      'same-message dock/float anchor, toggle focus, draft/image ownership, new confirmed message, tail, explicit close and task visit');
  } finally { await page.close(); }
}
