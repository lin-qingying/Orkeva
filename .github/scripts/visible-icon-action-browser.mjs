import assert from 'node:assert/strict';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });

/** Exercise real production controls using synthetic local-only task data. */
export async function exerciseVisibleIconActions(browser, { url, projectRoot }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, {
    viewport: zh ? { width: 392, height: 735 } : { width: 1280, height: 820 },
    locale, hasTouch: zh, reducedMotion: 'reduce',
  });
  const writes = [], errors = [], pickerReads = [];
  page.on('pageerror', error => errors.push(error.message));
  const activate = async control => {
    if (zh) await control.tap();
    else { await control.focus(); await page.keyboard.press('Enter'); }
  };
  try {
    const { settings } = await (await page.request.get(url + '/api/settings')).json();
    const now = Date.now(), project = { id: 'qa-visible-icon-project', name: 'QA icon project', repoPath: projectRoot,
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], gitStatus: { dirtyCount: 1 },
      createdAt: now, updatedAt: now };
    const task = { id: 'qa-visible-icon-task', projectId: project.id, title: 'QA icon task', status: 'idle', archived: false,
      pinned: false, model: '', nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now };
    const messages = Array.from({ length: 32 }, (_, i) => ({
      id: 'qa-visible-icon-message-' + i, taskId: task.id, role: i % 2 ? 'assistant' : 'user',
      content: ('Synthetic local icon fixture ' + i + '. ').repeat(15), eventKind: 'message', toolSteps: [],
      attachments: i === 0 ? [{ kind: 'file', label: 'qa-icon-file.txt', value: 'qa-icon-file.txt', content: 'Synthetic attachment contents' }] : [],
      actionCards: i === 1 ? [{ id: 'qa-icon-card', kind: 'node_forked', title: 'QA node card',
        detail: 'Synthetic node details', targetNodeIds: [], targetEdgeIds: [] }] : [], createdAt: now + i,
    }));
    const taskPath = '/api/tasks/' + task.id;
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === 'POST' && path === '/api/workspace/picker' && req.postDataJSON()?.action === 'browse') {
        pickerReads.push(req.postDataJSON());
        return route.fulfill({ json: { status: 'listing', path: projectRoot, parentPath: null, breadcrumbs: [],
          locations: [{ kind: 'project', path: projectRoot, name: 'Synthetic root' }],
          entries: [], nextOffset: null, truncated: false } });
      }
      if (req.method() !== 'GET') {
        writes.push({ method: req.method(), path });
        return route.fulfill({ status: 409, json: { error: 'All writes blocked in visible icon QA' } });
      }
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, filePickerProvider: 'orkeva',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (path === taskPath) return route.fulfill({ json: { task, project, graph: null, messages, chatRevision: 1, runs: {} } });
      if (path === taskPath + '/messages') return route.fulfill({ json: { messages, revision: 1 } });
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const draft = page.getByPlaceholder(zh ? /^描述目标/ : /^Describe your goal/);
    await draft.waitFor();
    const assertDecorative = async (control, label) => {
      await control.waitFor();
      const glyphs = await control.locator('svg').evaluateAll(svgs => svgs.map(svg => !!svg.closest('[aria-hidden="true"]')));
      assert(glyphs.length && glyphs.every(Boolean), 'decorative icon is exposed: ' + label);
      const ax = await control.ariaSnapshot();
      assert.doesNotMatch(ax, /\bimg\b|graphics-symbol/i, 'anonymous glyph in AX tree: ' + ax);
    };
    const check = async (control, label) => {
      await control.waitFor();
      await control.scrollIntoViewIfNeeded();
      assert.equal(await control.getAttribute('data-tooltip-content'), label, 'shared tooltip missing');
      assert.equal(await control.getAttribute('title'), null, 'duplicate native tooltip');
      assert.equal(await control.getAttribute('aria-keyshortcuts'), null, 'invented shortcut');
      await assertDecorative(control, label);
      if (!zh) {
        await control.hover();
        await page.locator('[role="tooltip"]').filter({ hasText: label }).waitFor();
      }
    };
    const projectSelector = btn(page, zh ? '选择项目' : 'Select project');
    await activate(projectSelector);
    const picker = page.getByRole('dialog', { name: zh ? '选择项目' : 'Select project', exact: true });
    const newLabel = zh ? '新建项目' : 'New project';
    const newProject = btn(picker, newLabel);
    await check(newProject, newLabel);
    await activate(newProject);
    const folderPicker = page.getByRole('dialog', { name: zh ? '选择文件夹' : 'Select folder', exact: true });
    await folderPicker.waitFor();
    await page.waitForFunction(node => !!node.querySelector('[role="listbox"]') && !node.querySelector('[aria-busy="true"]'),
      await folderPicker.elementHandle());
    assert(pickerReads.length >= 1 && pickerReads.every(req => req.mode === 'directory'));
    const currentSort = folderPicker.getByRole('button', { name: zh ? /名称升序/ : /Name A–Z/ });
    const nextSort = folderPicker.getByRole('button', { name: zh ? /名称降序/ : /Name Z–A/ });
    await check(currentSort, zh ? '名称升序' : 'Name A–Z');
    const sortReceipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/workspace/picker' &&
      response.request().postDataJSON()?.sort === 'name-desc');
    await activate(currentSort);
    assert((await sortReceipt).ok(), 'sort failed to read next listing');
    await check(nextSort, zh ? '名称降序' : 'Name Z–A');
    await page.keyboard.press('Escape');
    await folderPicker.waitFor({ state: 'hidden' });
    if (!(await picker.isVisible())) await activate(projectSelector);
    const option = picker.getByRole('option', { name: /QA icon project/ });
    await option.click();
    await picker.waitFor({ state: 'hidden' });
    const starters = zh ? [
      ['审查改动 (1)', /审查当前仓库/], ['梳理项目架构', /梳理这个项目/], ['补充并运行测试', /检查当前测试覆盖/], ['启动服务与预览', /创建一个实时终端节点/],
    ] : [
      ['Review diff (1)', /Review all uncommitted/], ['Explore codebase', /Explore and map/],
      ['Write & verify tests', /Audit test coverage/], ['Run & preview', /Create a live terminal node/],
    ];
    for (const [label, expected] of starters) {
      const control = btn(page, label);
      await check(control, label);
      await activate(control);
      await page.waitForFunction(({ element, source }) => new RegExp(source).test(element.value),
        { element: await draft.elementHandle(), source: expected.source });
      await draft.fill('');
      assert.equal(await draft.inputValue(), '', 'clearing the accepted starter did not clear the editor: ' + label);
    }

    // A new starter selects its caret as part of that exact rendered update,
    // not in a stray frame after the user has begun editing the visible draft.
    // Also cover mouse activation here (the loop above uses keyboard / touch).
    const [editLabel, editExpected] = starters[1];
    await btn(page, editLabel).click();
    await page.waitForFunction(({ element, source }) => new RegExp(source).test(element.value),
      { element: await draft.elementHandle(), source: editExpected.source });
    await draft.press('ControlOrMeta+a');
    const selected = await draft.inputValue();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.deepEqual(await draft.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
      [true, 0, selected.length], 'a starter reset the user’s later selection');
    await page.keyboard.press('Backspace');
    assert.equal(await draft.inputValue(), '', 'a real select-all and Backspace must clear the accepted starter');

    // A new focus target remains the owner, even if the starter was just
    // committed. Then preserve the deliberate nonempty-draft confirmation.
    await btn(page, editLabel).click();
    await page.waitForFunction(({ element, source }) => new RegExp(source).test(element.value),
      { element: await draft.elementHandle(), source: editExpected.source });
    await activate(projectSelector);
    await picker.waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert(await picker.evaluate(el => el.contains(document.activeElement)), 'late starter focus escaped the project picker');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await draft.fill('Synthetic text that must be preserved');
    await draft.press('ControlOrMeta+a');
    await activate(btn(page, editLabel));
    const confirmation = page.getByRole('dialog', { name: zh ? '替换当前草稿？' : 'Replace current draft?', exact: true });
    await confirmation.waitFor();
    await activate(btn(confirmation, zh ? '取消' : 'Cancel'));
    await confirmation.waitFor({ state: 'hidden' });
    await page.waitForFunction(el => document.activeElement === el, await draft.elementHandle());
    assert.equal(await draft.inputValue(), 'Synthetic text that must be preserved');
    assert.deepEqual(await draft.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
      [true, 0, 'Synthetic text that must be preserved'.length]);
    await draft.fill('');
    assert.equal(await draft.inputValue(), '');

    // The slash item is a genuine filtered suggestion, not a tool run.
    await draft.fill('/browser');
    const slash = page.getByRole('option', { name: zh ? '/browser 添加内置浏览器' : '/browser Add browser node', exact: true });
    await assertDecorative(slash, '/browser');
    await draft.fill('');
    assert.equal(await draft.inputValue(), '');

    const collapse = btn(page, zh ? '展开侧边栏' : 'Expand sidebar');
    if (await collapse.isVisible()) await activate(collapse);
    const sidebar = page.locator('#workbench-sidebar');
    await assertDecorative(btn(sidebar, zh ? '新建任务' : 'New task').first(), 'new task');
    await assertDecorative(btn(sidebar, zh ? '随处搜索' : 'Search Everywhere'), 'search');
    await assertDecorative(btn(sidebar, zh ? '设置' : 'Settings'), 'settings');
    const taskRow = btn(sidebar, task.title);
    if (!(await taskRow.isVisible())) await btn(sidebar, project.name).click();
    await taskRow.click();
    const file = btn(page, 'qa-icon-file.txt');
    await file.waitFor();
    await assertDecorative(btn(page, zh ? '变更与快照' : 'Changes'), 'changes');
    await check(file, 'qa-icon-file.txt');
    await activate(file);
    const preview = page.getByRole('dialog', { name: 'qa-icon-file.txt', exact: true });
    await preview.getByText('Synthetic attachment contents', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    const card = page.getByRole('button', { name: /QA node card.*Synthetic node details/ });
    await check(card, 'QA node card');
    const jumpLabel = zh ? '回到底部' : 'Jump to bottom';
    // The attachment is at the conversation start. Its scroll causes the
    // jump control, whose genuine click must return to the last message.
    const jump = btn(page, jumpLabel);
    await file.scrollIntoViewIfNeeded();
    await check(jump, jumpLabel);
    await activate(jump);
    await jump.waitFor({ state: 'hidden' });
    const last = page.getByText(messages.at(-1).content.trim(), { exact: true });
    await last.waitFor();
    await page.waitForFunction(node => {
      for (let owner = node.parentElement; owner; owner = owner.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(owner).overflowY) && owner.scrollHeight > owner.clientHeight + 80) {
          return owner.scrollHeight - owner.scrollTop - owner.clientHeight < 80;
        }
      }
      return false;
    }, await last.elementHandle());

    const settingsLabel = zh ? '设置' : 'Settings';
    await btn(page, settingsLabel).click();
    const dlg = page.getByRole('dialog', { name: settingsLabel, exact: true });
    await btn(dlg, zh ? '供应商与模型' : 'Providers & Models').click();
    const addLabel = zh ? '添加供应商' : 'Add provider';
    const add = btn(dlg, addLabel);
    await check(add, addLabel);
    await activate(add);
    const chooser = page.getByRole('dialog', { name: zh ? '添加模型供应商' : 'Add model provider', exact: true });
    await chooser.waitFor();
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, [], 'display/actions unexpectedly wrote or ran model/tools');
    assert.deepEqual(errors, []);
    console.log('Visible icon actions ' + locale + ': actual starter prompts, attachment preview, jump, new-project and provider actions, semantic glyphs and tooltip shared; no writes');
  } finally { await page.close(); }
}
