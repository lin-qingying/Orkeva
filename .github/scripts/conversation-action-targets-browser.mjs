import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function exerciseConversationActionTargets(browser, { url, projectRoot }, {
  legacy = false, markdownLocale = '', withMarkdown = Boolean(markdownLocale),
} = {}) {
  const page = await makeIsolatedPage(browser, url, { viewport: { width: 1200, height: 820 } });
  const errors = [], intercepted = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const state = await page.request.get(url + '/api/settings');
    assert(state.ok(), await state.text());
    const { settings } = await state.json();
    const now = Date.now();
    const project = { id: 'qa-target-chat-project', name: 'QA conversation target project', repoPath: projectRoot,
      description: '', instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [],
      createdAt: now, updatedAt: now };
    const task = { id: 'qa-target-chat-task', projectId: project.id, title: 'QA conversation target task',
      status: 'idle', archived: false, pinned: false, model: '', nodeCount: 0, hasGraph: false, createdAt: now, updatedAt: now };
    const fences = ['qa safe fenced sample one', 'qa safe fenced sample two'];
    const markdown = fences.map(code => '\n\n```txt\n' + code + '\n```').join('');
    const append = (role, index) => ({ id: 'qa-internal-' + role + '-' + index, taskId: task.id, role,
      content: 'Synthetic ' + role + ' message number ' + index + (withMarkdown && role === 'assistant' && index === 1 ? markdown : ''),
      eventKind: 'message',
      toolSteps: [], attachments: [], actionCards: [], createdAt: now + index });
    const messages = [append('user', 1), append('assistant', 1), append('user', 2), append('assistant', 2)];
    const messagesPath = '/api/tasks/' + task.id + '/messages';
    await page.addInitScript(() => {
      window.qaCopiedConversation = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text) { window.qaCopiedConversation.push(text); },
      } });
    });
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() !== 'GET') {
        intercepted.push({ method: req.method(), path, body: req.postDataJSON() });
        return route.fulfill({ status: 409, json: { error: 'Blocked all model, tool and message writes in conversation QA' } });
      }
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale: markdownLocale || 'en-US',
        appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
      if (path === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph: null, messages,
        chatRevision: 3, runs: {} } });
      if (path === messagesPath) return route.fulfill({ json: { messages, revision: 3 } });
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const taskRow = btn(sidebar, task.title);
    if (!(await taskRow.isVisible())) await btn(sidebar, project.name).click();
    await taskRow.click();
    const msg = index => page.getByText(messages[index].content.split('\n')[0], { exact: true });
    await msg(3).waitFor();
    if (withMarkdown) {
      const zh = markdownLocale === 'zh-CN';
      const copyAction = number => (zh ? `复制第 1 条回复中的第 ${number} 个代码块` : `Copy code block ${number} in reply 1`);
      const simple = zh ? '复制' : 'Copy';
      const copied = zh ? '已复制第 1 条回复中的第 2 个代码块' : 'Copied code block 2 in reply 1';
      const codeOwner = msg(1).locator('xpath=ancestor::*[@data-context-actions][1]');
      const codeBlock = index => codeOwner.locator('pre').filter({ hasText: fences[index] }).locator('xpath=ancestor::div[.//button][1]');
      const first = btn(codeBlock(0), legacy ? simple : copyAction(1));
      const second = btn(codeBlock(1), legacy ? simple : copyAction(2));
      for (const [index, trigger] of [first, second].entries()) {
        assert((await trigger.ariaSnapshot()).includes('button "' + (legacy ? simple : copyAction(index + 1)) + '"'));
        assert.equal((await trigger.innerText()).trim(), simple);
      }
      const owner = await second.elementHandle();
      await second.click();
      await page.waitForFunction(() => window.qaCopiedConversation.length === 1);
      assert.deepEqual(await page.evaluate(() => window.qaCopiedConversation), [fences[1]]);
      const updated = btn(codeBlock(1), legacy ? (zh ? '已复制' : 'Copied') : copied);
      await focused(page, updated);
      assert(await page.evaluate(el => el.isConnected && document.activeElement === el, owner));
      assert((await first.ariaSnapshot()).includes('button "' + (legacy ? simple : copyAction(1)) + '"'));
      assert.deepEqual(intercepted, []);
      assert.deepEqual(errors, []);
      console.log((legacy ? 'Old exact generic labels' : 'Localized ordinal labels') + ': only second code fence copied in ' + (markdownLocale || 'en-US') + ' and exact focus stayed on its trigger');
      return;
    }
    const defs = [['Copy message ', 'Copy'], ['Edit & resend message ', 'Edit & resend'],
      ['Copy reply ', 'Copy reply'], ['Regenerate reply ', 'Regenerate']];
    if (legacy) {
      for (const [, plain] of defs) {
        const actions = btn(page, plain);
        assert.equal(await actions.count(), 2, plain);
        for (const action of await actions.all()) assert((await action.ariaSnapshot()).includes('button "' + plain + '"'));
      }
    } else {
      for (const [prefix, plain] of defs) {
        for (const index of [1, 2]) {
          const labeled = btn(page, prefix + index);
          assert.equal(await labeled.count(), 1);
          assert((await labeled.ariaSnapshot()).includes('button "' + prefix + index + '"'));
          assert.equal(await labeled.getAttribute('data-tooltip-content'), plain);
        }
      }
    }
    const copy = legacy ? btn(page, 'Copy').last() : btn(page, 'Copy message 2');
    await msg(2).hover();
    await copy.click();
    await page.waitForFunction(() => window.qaCopiedConversation.length === 1);
    assert.deepEqual(await page.evaluate(() => window.qaCopiedConversation), [messages[2].content]);

    const edit = legacy ? btn(page, 'Edit & resend').last() : btn(page, 'Edit & resend message 2');
    await edit.focus();
    await page.keyboard.press('Enter');
    const edited = page.locator('[data-context-actions]').filter({ has: btn(page, 'Save & resend') });
    const input = edited.getByRole('textbox');
    await focused(page, input);
    assert.equal(await input.inputValue(), messages[2].content);
    await btn(edited, 'Cancel').click();
    await input.waitFor({ state: 'hidden' });
    assert.deepEqual(intercepted, [], 'inspecting an edit draft wrote or restarted a conversation');

    const regenerate = legacy ? btn(page, 'Regenerate').first() : btn(page, 'Regenerate reply 1');
    const firstPath = messagesPath + '/' + messages[1].id + '/regenerate';
    const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === firstPath);
    await msg(1).hover();
    await regenerate.click();
    if (!legacy) {
      const confirm = page.getByRole('dialog', { name: 'Regenerate earlier reply?', exact: true });
      await confirm.waitFor();
      assert.deepEqual(intercepted, [], 'earlier regeneration wrote before confirmation');
      await btn(confirm, 'Regenerate and replace later messages').click();
    }
    assert.equal((await response).status(), 409);
    if (!legacy) assert.match(intercepted[0]?.body.chatTurnId, /^[0-9a-f]{32}$/);
    assert.deepEqual(intercepted.map(({ body: { chatTurnId, ...body }, ...entry }) => ({ ...entry, body })), [{ method: 'POST', path: firstPath, body: { expectedChatRevision: 3, ...(!legacy && { expectedTaskCreatedAt: task.createdAt }) } }]);
    assert.deepEqual(errors, []);
    console.log(legacy ? 'Old exact Chromium: repeated message/reply actions have identical AX labels but real earlier Regenerate requests the exact blocked message.'
      : 'Conversation: ordinal message and reply AX actions retain short tips; fake clipboard and edit pick the exact later message, earlier Regenerate hits only its precise intercepted endpoint.');
  } finally {
    await page.close();
  }
}

export async function exerciseConversationCodeFences(browser, context, { legacy = false } = {}) {
  for (const markdownLocale of ['en-US', 'zh-CN']) {
    await exerciseConversationActionTargets(browser, context, { legacy, markdownLocale });
  }
}
