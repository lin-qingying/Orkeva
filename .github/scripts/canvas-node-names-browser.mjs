import assert from 'node:assert/strict';
import { focused, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function exerciseCanvasNodeNames(browser, { url, projectRoot }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: 1480, height: 940 } });
  // Fit is an asynchronous XYFlow animation, even with CSS reduced motion.
  // The product writes its viewport on onMoveEnd; observe that exact receipt
  // rather than treating two paints during the animation as completion.
  await page.addInitScript(() => {
    window.qaCanvasNamesFitReceipts = [];
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      const result = setItem.call(this, key, value);
      if (key === 'orkeva.canvas.viewport.v1:qa-canvas-names-task') {
        window.qaCanvasNamesFitReceipts.push(JSON.parse(value));
      }
      return result;
    };
  });
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const initial = await page.request.get(url + '/api/settings');
  assert(initial.ok(), await initial.text());
  const { settings } = await initial.json();
  const now = Date.now();
  const project = { id: 'qa-canvas-names-project', name: 'Synthetic node names project', repoPath: projectRoot,
    description: '', instructions: '', defaultModel: '', taskCount: 1, pinnedFiles: [], detectedDocs: [], createdAt: now, updatedAt: now };
  const shared = { userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0, status: 'pending',
    prompt: 'Synthetic names only; never execute', config: { model: '', reasoningEffort: '', inheritGoal: true,
      toolPermissions: 'read-only', budgetTokens: 16000 } };
  const tool = (id, command, position) => ({ ...shared, id, title: 'Shared terminal', type: 'tool', nodeKind: 'tool',
    position, toolConfig: { toolKind: 'terminal', command }, toolSnapshot: { status: 'idle', ports: [], logTail: [] } });
  const nodes = [
    { ...shared, id: 'qa-name-decision', title: 'Decision fixture', type: 'decision', nodeKind: 'decision',
      position: { x: 60, y: 80 }, decisionState: { question: 'Synthetic choice', options: [{ id: 'later', label: 'Later' }], allowCustom: true } },
    tool('qa-name-a', 'never-execute-synthetic-alpine', { x: 470, y: 80 }),
    tool('qa-name-b', 'never-execute-synthetic-beach', { x: 470, y: 330 }),
    { ...shared, id: 'qa-name-unnamed', title: '', type: 'code', nodeKind: 'process', position: { x: 60, y: 330 } },
  ];
  const task = { id: 'qa-canvas-names-task', projectId: project.id, title: 'Synthetic node names task',
    status: 'idle', archived: false, pinned: false, model: '', nodeCount: nodes.length, hasGraph: true, createdAt: now, updatedAt: now };
  const graph = { id: task.id + '-graph', taskId: task.id, title: task.title, rootGoal: 'Never dispatch',
    repoPath: projectRoot, status: 'idle', createdAt: now, updatedAt: now, edges: [], nodes };
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
    const request = route.request(), method = request.method(), pathname = new URL(request.url()).pathname;
    if (method !== 'GET') {
      writes.push([method, pathname]);
      return route.fulfill({ status: 409, json: { error: 'Synthetic names fixture forbids all execution and writes' } });
    }
    if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
    if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (pathname === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (pathname === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
    return route.continue();
  });
  const card = id => page.getByTestId('rf__node-' + id);
  const expected = ['Decision fixture', zh ? 'Shared terminal（节点 2）' : 'Shared terminal (node 2)',
    zh ? 'Shared terminal（节点 3）' : 'Shared terminal (node 3)', zh ? '未命名节点 4' : 'Unnamed node 4'];
  const openLabel = zh ? '打开交互工作台' : 'Open workbench';
  const actionLabel = target => openLabel + (zh ? '：' : ': ') + target;
  const groupName = target => (zh ? '工具操作：' : 'Tool actions: ') + target;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const row = button(sidebar, task.title);
    if (!(await row.isVisible())) await button(sidebar, project.name).click();
    await row.click();
    for (const node of nodes) await card(node.id).waitFor();
    const receiptCount = await page.evaluate(() => window.qaCanvasNamesFitReceipts.length);
    await button(page, zh ? '适应视图' : 'Fit view').click();
    await page.waitForFunction(count => {
      const receipt = window.qaCanvasNamesFitReceipts.slice(count).at(-1);
      const viewport = document.querySelector('.react-flow__viewport');
      if (!receipt || !viewport) return false;
      const matrix = new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
      return Math.abs(matrix.a - receipt.zoom) < 0.002 &&
        Math.abs(matrix.e - receipt.x) < 0.002 && Math.abs(matrix.f - receipt.y) < 0.002;
    }, receiptCount);
    // Read the real AX node corresponding to each actual focusable React Flow
    // wrapper (not a synthetic wrapper or the nested action group).
    const cdp = await page.context().newCDPSession(page);
    try {
      const { root } = await cdp.send('DOM.getDocument');
      for (let i = 0; i < nodes.length; i++) {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-testid="rf__node-' + nodes[i].id + '"]' });
        const { node } = await cdp.send('DOM.describeNode', { nodeId });
        const result = await cdp.send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
        const ax = result.nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
        assert.equal(ax?.name?.value, expected[i], locale + ' missing or incorrect wrapper target ' + nodes[i].id);
        assert.equal(ax?.role?.value, 'group');
        assert.equal(ax?.properties?.find(p => p.name === 'focusable')?.value?.value, true);
      }
    } finally { await cdp.detach(); }
    for (const i of [1, 2]) {
      const target = expected[i], wrapper = card(nodes[i].id), label = actionLabel(target);
      const actions = wrapper.getByRole('group', { name: groupName(target), exact: true });
      const icon = button(actions, label);
      const footer = button(wrapper, label).filter({ hasText: new RegExp('^' + openLabel + '$') });
      await icon.waitFor();
      await footer.waitFor();
      assert.equal(await button(wrapper, label).count(), 2, 'both distinct native controls must name the same target');
      assert.equal(await icon.textContent(), '');
      assert.equal(await footer.textContent(), openLabel);
      for (const opener of [icon, footer]) {
        assert.equal(await opener.getAttribute('data-tooltip-content'), label);
        assert.equal(await opener.getAttribute('title'), null);
        // Each opener is tested independently; clear the former opener's
        // restored keyboard focus and pointer hover before observing the next.
        await wrapper.focus();
        await focused(page, wrapper);
        await page.mouse.move(1, 1);
        const tooltip = page.locator('[role="tooltip"]').filter({ hasText: label });
        await tooltip.waitFor({ state: 'hidden' });
        // Use the painted center, not locator.hover()'s implicit scrollIntoView:
        // React Flow immediately reverses native scroll, so a pointer that hit
        // during that transient scroll can legitimately leave on the next frame.
        const element = await opener.elementHandle();
        const ready = await page.waitForFunction(async button => {
          const sample = () => {
            const root = button.closest('.react-flow');
            if (!root || !button.isConnected || root.scrollLeft !== 0 || root.scrollTop !== 0) return null;
            const rect = button.getBoundingClientRect();
            const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
            if (!rect.width || !rect.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ||
                !button.contains(document.elementFromPoint(x, y))) return null;
            return { x, y, width: rect.width, height: rect.height, transform: getComputedStyle(root.querySelector('.react-flow__viewport')).transform };
          };
          const first = sample();
          if (!first) return false;
          await new Promise(requestAnimationFrame);
          const second = sample();
          if (!second || first.transform !== second.transform ||
              ['x', 'y', 'width', 'height'].some(key => Math.abs(first[key] - second[key]) >= 0.1)) return false;
          return second;
        }, element);
        const center = await ready.jsonValue();
        await ready.dispose();
        const stillHits = () => page.evaluate(({ element, center }) =>
          element.isConnected && element.contains(document.elementFromPoint(center.x, center.y)), { element, center });
        assert(await stillHits(), 'stable pointer center must hit the exact named workbench opener');
        await page.mouse.move(center.x, center.y);
        await tooltip.waitFor();
        assert.equal(await tooltip.count(), 1);
        assert.equal(await tooltip.textContent(), label);
        assert(await stillHits(), 'tooltip was observed after the actual pointer left its opener');
        await element.dispose();
        // Enter must use the native button, open the exact owning workbench
        // and never execute the dormant terminal or select a similarly named node.
        // Traverse the real controls of the currently focused wrapper using
        // trusted Tab; the exact target must be reachable by keyboard.
        for (let steps = 0; steps < 12 && !await opener.evaluate(el => el === document.activeElement); steps++) {
          await page.keyboard.press('Tab');
        }
        await focused(page, opener);
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: nodes[i].title, exact: true });
        await dialog.waitFor();
        const input = dialog.getByRole('textbox', { name: zh ? '终端命令' : 'Terminal command', exact: true });
        await input.waitFor();
        assert.equal(await input.inputValue(), nodes[i].toolConfig.command, 'wrong duplicate workbench owner');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await focused(page, opener);
      }
    }
    assert.deepEqual({ writes, errors }, { writes: [], errors: [] });
    console.log(locale + ' canvas node names: actual AX wrappers distinct incl blank and duplicate, two scoped opening controls and tooltips per terminal, trusted Enter opens exact owner and Escape restores focus; zero writes');
  } finally { await page.close(); }
}
