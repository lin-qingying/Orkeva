import assert from 'node:assert/strict';
import { ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const btn = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const model = (id, maker) => ({ id, displayName: id, maker, source: 'fetched', metadataSource: 'upstream', userEdited: false, picked: false,
  modalities: { input: ['text'], output: ['text'] }, capabilities: {}, reasoningConfig: { supportedEfforts: [], defaultEffort: '' }, limit: {} });

async function chromiumNode(page, selector) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument');
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    assert(nodeId, 'missing exact DOM target for AX inspection: ' + selector);
    const { node } = await session.send('DOM.describeNode', { nodeId });
    const { nodes } = await session.send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
    return nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
  } finally { await session.detach(); }
}

async function chromiumState(page, selector, role, name, property, expected) {
  const exposed = await chromiumNode(page, selector);
  assert.equal(exposed?.ignored, false);
  assert.equal(exposed?.role?.value, role);
  assert.equal(exposed?.name?.value, name);
  assert.equal(String(exposed.properties?.find(item => item.name === property)?.value?.value), String(expected));
}

async function fixture(browser, { url, projectRoot }, locale, width) {
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width, height: 840 }, hasTouch: width < 500 });
  const zh = locale === 'zh-CN', { settings } = await (await page.request.get(url + '/api/settings')).json();
  const project = { id: 'qa-selection-project', name: 'QA Selection project', repoPath: projectRoot, description: '', instructions: '',
    pinnedFiles: [], detectedDocs: [], defaultModel: '', taskCount: 1, createdAt: 1, updatedAt: 1 };
  const task = { id: 'qa-selection-task', projectId: project.id, title: 'QA Selection task', status: 'idle', model: '',
    pinned: false, archived: false, nodeCount: 2, hasGraph: true, createdAt: 1, updatedAt: 1 };
  const config = { model: '', reasoningEffort: '', inheritGoal: true, toolPermissions: 'read-only', budgetTokens: 16000 };
  const tool = { id: 'qa-selection-browser', title: 'Synthetic browser card', type: 'tool', nodeKind: 'tool', status: 'idle',
    position: { x: 80, y: 80 }, config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    prompt: 'Read only fixture', toolConfig: { toolKind: 'browser', url: url + '/qa-selection-preview', viewport: 'desktop' } };
  const code = { id: 'qa-selection-code', title: 'Synthetic code card', type: 'code', nodeKind: 'process', status: 'completed',
    position: { x: 470, y: 110 }, config, userPositioned: true, activeTools: [], completedTools: [], tokensUsed: 0,
    prompt: 'Synthetic node prompt', artifact: { summary: 'Synthetic artifact summary', decisions: [], openQuestions: [], files: [],
      filesChanged: 0, insertions: 0, deletions: 0 } };
  const graph = { id: 'qa-selection-graph', taskId: task.id, title: task.title, rootGoal: 'Never dispatch', repoPath: projectRoot,
    status: 'idle', createdAt: 1, updatedAt: 1, nodes: [tool, code], edges: [] };
  const provider = ProviderConfigSchema.parse({ id: 'qa-selection-provider', name: 'Synthetic selection provider', enabled: true,
    primaryProtocol: 'chat', endpoints: { chat: url + '/never-provider-dispatch' }, models: [] });
  let catalog = [model('qa-alpha-1', 'Maker A'), model('qa-alpha-2', 'Maker A'), model('qa-beta', 'Maker B'), model('qa-literal-all', 'ALL')];
  const writes = [], unexpected = [], errors = [], previewRequests = [];
  const previewUrl = url + '/qa-selection-preview';
  page.on('pageerror', error => errors.push(error.message));
  // Both the visited document and a later uncommitted address are local
  // fixtures. Record actual document requests, not just iframe attributes.
  await page.route(candidate => candidate.href.startsWith(previewUrl), route => {
    previewRequests.push([route.request().method(), route.request().url()]);
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
      <h1>Synthetic local preview only</h1><button id="increment">Increment local preview state</button>
      <p id="count">Synthetic count: 0</p><script>
      window.syntheticCount = 0;
      document.getElementById('increment').addEventListener('click', () => {
        document.getElementById('count').textContent = 'Synthetic count: ' + (++window.syntheticCount);
      });
      </script></body></html>` });
  });
  await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', () => {});
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') {
      writes.push([req.method(), path]);
      if (req.method() === 'POST' && path === '/api/providers/' + provider.id + '/fetch-models') {
        return route.fulfill({ json: { result: { ok: true, protocol: 'chat', endpointTested: provider.endpoints.chat, latencyMs: 5,
          message: 'Synthetic catalog only', fetchedModels: catalog } } });
      }
      unexpected.push([req.method(), path]);
      return route.fulfill({ status: 409, json: { error: 'No real tool execution, provider or model actions authorized' } });
    }
    if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale,
      appearance: { ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task' } } } });
    if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
    if (path === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
    if (path === '/api/tasks') return route.fulfill({ json: { tasks: [task] } });
    if (path === '/api/tasks/' + task.id) return route.fulfill({ json: { task, project, graph, messages: [], runs: {}, chatRevision: 0 } });
    if (path.startsWith('/api/tasks/' + task.id + '/')) return route.fulfill({ json: { messages: [], revision: 0 } });
    if (path === '/api/providers') return route.fulfill({ json: { providers: [provider] } });
    if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
    return route.continue();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return { page, zh, project, task, tool, code, provider, writes, unexpected, errors, previewUrl, previewRequests, setCatalog: value => { catalog = value; } };
}

async function checkWorkbenchAndTabs(f) {
  const { page, zh, project, task, tool, code } = f;
  const text = zh ? { open: '打开交互工作台：', live: '实时交互', snapshot: '真实截图', modeGroup: '浏览器显示模式',
    livePreview: '实时浏览器预览', snapshotPreview: '浏览器截图预览', address: '浏览器地址',
    pan: ['向左滚动预览', '向右滚动预览', '向上滚动预览', '向下滚动预览'],
    placeholder: '点击上方「刷新探测」由无头浏览器捕获真实页面截图与控制台诊断', close: '关闭',
    inspector: '节点详情', tabs: '节点详情页面', changes: '代码变更', context: '上下文', execution: '执行', config: '设置',
    next: '当前图 · 下次输入预览', latest: '最新执行', title: '节点标题', expand: '放大查看完整内容' }
    : { open: 'Open workbench: ', live: 'Live', snapshot: 'Snapshot', modeGroup: 'Browser display mode',
      livePreview: 'Live browser preview', snapshotPreview: 'Browser snapshot preview', address: 'Browser address',
      pan: ['Scroll preview left', 'Scroll preview right', 'Scroll preview up', 'Scroll preview down'],
      placeholder: 'Click Reload to capture a real headless browser screenshot & diagnostics', close: 'Close',
      inspector: 'Node details', tabs: 'Node details pages', changes: 'Changes', context: 'Context', execution: 'Execution', config: 'Config',
      next: 'Current graph · Next input preview', latest: 'Latest run', title: 'Node title', expand: 'Expand focus view' };
  const sidebar = page.locator('#workbench-sidebar'), projectRow = btn(sidebar, project.name);
  await projectRow.waitFor();
  if (await projectRow.getAttribute('aria-expanded') === 'false') await projectRow.click();
  await btn(sidebar, task.title).click();
  const card = page.getByTestId('rf__node-' + tool.id);
  await card.waitFor();
  await paint(page);
  assert.deepEqual(f.previewRequests, [], 'unopened browser workbench navigated Live');
  const opener = btn(card, text.open + tool.title).first();
  await opener.click();
  const workbench = page.getByRole('dialog', { name: tool.title, exact: true });
  await workbench.waitFor();
  const live = btn(workbench, text.live), snapshot = btn(workbench, text.snapshot);
  const livePreview = workbench.getByRole('region', { name: text.livePreview, exact: true });
  const snapshotPreview = workbench.getByRole('region', { name: text.snapshotPreview, exact: true });
  const iframe = workbench.locator('iframe'), frame = workbench.frameLocator('iframe');
  const placeholder = workbench.getByText(text.placeholder, { exact: true });
  await frame.getByText('Synthetic local preview only').waitFor();
  await livePreview.waitFor();
  assert.equal(await snapshotPreview.count(), 0);
  assert.equal(await placeholder.count(), 0, 'unopened Snapshot was mounted');
  assert.deepEqual(f.previewRequests, [['GET', f.previewUrl]]);
  // Change the page via a real pointer action, then retain references to the
  // actual outer frame, its window, and its document, not a copy of its URL.
  const increment = frame.getByRole('button', { name: 'Increment local preview state', exact: true });
  await increment.click();
  await frame.getByText('Synthetic count: 1', { exact: true }).waitFor();
  const original = await iframe.evaluateHandle(el => ({ element: el, window: el.contentWindow, document: el.contentDocument }));
  const expectOriginalDocument = async (count = 1) => {
    assert.equal(await iframe.count(), 1);
    assert.deepEqual(await iframe.evaluate((el, ref) => ({
      element: el === ref.element, window: el.contentWindow === ref.window, document: el.contentDocument === ref.document,
      url: el.contentWindow.location.href, count: el.contentWindow.syntheticCount,
    }), original), { element: true, window: true, document: true, url: f.previewUrl, count });
    assert.deepEqual(f.previewRequests, [['GET', f.previewUrl]], 'passive mode change navigated the preview');
  };
  await expectOriginalDocument();
  const mode = workbench.getByRole('group', { name: text.modeGroup, exact: true });
  assert.equal(await mode.getByRole('button').count(), 2);
  assert.equal(await live.getAttribute('aria-pressed'), 'true'); assert.equal(await snapshot.getAttribute('aria-pressed'), 'false');
  assert((await mode.ariaSnapshot()).includes('"' + text.live + '" [pressed]'));
  await chromiumState(page, '[role="group"][aria-label=' + JSON.stringify(text.modeGroup) + '] > button:first-child',
    'button', text.live, 'pressed', true);
  await live.focus(); await page.keyboard.press('Tab'); await focused(page, snapshot);
  await page.keyboard.press('Space');
  await snapshotPreview.getByText(text.placeholder, { exact: true }).waitFor();
  assert.equal(await livePreview.count(), 0, 'hidden Live is still exposed as a reading region');
  assert.equal(await iframe.isVisible(), false);
  assert(await iframe.evaluate(el => {
    const pane = el.closest('[hidden][inert][aria-hidden="true"]');
    return pane?.hidden && pane.inert && el.tabIndex === -1 && el.getClientRects().length === 0;
  }), 'retained Live is not truly hidden/inert');
  const iframeSelector = 'iframe[title=' + JSON.stringify(tool.title) + ']';
  assert.equal((await chromiumNode(page, iframeSelector))?.ignored, true, 'hidden iframe is exposed to Chromium accessibility');
  const ax = await workbench.ariaSnapshot();
  assert(ax.includes(text.snapshotPreview) && ax.includes(text.placeholder), 'active Snapshot is not exposed to accessibility');
  assert(!ax.includes(text.livePreview) && !ax.includes('Synthetic local preview only') && !ax.includes('Increment local preview state'),
    'hidden Live content remains in the dialog accessibility tree');
  for (const name of text.pan) {
    const pan = btn(workbench, name);
    assert.equal(await pan.count(), 1, 'hidden Live duplicates the active preview controls');
    assert.equal(await pan.getAttribute('aria-controls'), await snapshotPreview.getAttribute('id'));
  }
  await expectOriginalDocument();
  assert.equal(await snapshot.getAttribute('aria-pressed'), 'true'); assert.equal(await live.getAttribute('aria-pressed'), 'false');
  await focused(page, snapshot);
  await chromiumState(page, '[role="group"][aria-label=' + JSON.stringify(text.modeGroup) + '] > button:nth-child(2)',
    'button', text.snapshot, 'pressed', true);

  // A complete real Tab ring in each direction must stay in the modal and
  // exclude the retained frame and its child controls. An AX/visibility check
  // alone would not catch a hidden sequentially focusable browsing context.
  const owner = await workbench.elementHandle(), selected = await snapshot.elementHandle();
  for (const key of ['Tab', 'Shift+Tab']) {
    let wrapped = false, steps = 0;
    for (; steps < 40; steps++) {
      await page.keyboard.press(key);
      const focus = await page.evaluate(({ owner, selected }) => {
        const active = document.activeElement;
        return { valid: document.hasFocus() && owner.contains(active) && active.tagName !== 'IFRAME'
          && !active.closest('[hidden], [inert], [aria-hidden="true"]'), selected: active === selected };
      }, { owner, selected });
      assert(focus.valid, key + ' escaped Snapshot into an inactive surface');
      if (focus.selected) { wrapped = true; break; }
    }
    assert(wrapped && steps > 0, key + ' did not traverse the active modal and return to Snapshot');
  }

  // Editing the address while Live is hidden is not a request to load it.
  // Keep the original keyboard activation/pressed/focus contract on return.
  await workbench.getByRole('textbox', { name: text.address, exact: true }).fill(f.previewUrl + '-uncommitted');
  await snapshot.click(); await focused(page, snapshot);
  await expectOriginalDocument();
  assert.deepEqual(f.writes, []);
  await page.keyboard.press('Shift+Tab'); await focused(page, live); await page.keyboard.press('Enter');
  await frame.getByText('Synthetic local preview only').waitFor();
  await livePreview.waitFor();
  assert.equal(await snapshotPreview.count(), 0);
  assert.equal(await placeholder.isVisible(), false);
  assert.equal(await live.getAttribute('aria-pressed'), 'true');
  assert.equal(await snapshot.getAttribute('aria-pressed'), 'false');
  await focused(page, live);
  assert.equal((await chromiumNode(page, iframeSelector))?.ignored, false, 'restored Live is not accessible');
  await expectOriginalDocument();
  // The original document is visible and actually usable, not just retained.
  await increment.click();
  await frame.getByText('Synthetic count: 2', { exact: true }).waitFor();
  await expectOriginalDocument(2);
  await original.dispose();
  await btn(workbench, text.close).click(); await workbench.waitFor({ state: 'hidden' });
  await focused(page, opener);
  console.log('Browser display selection', zh ? 'zh-CN' : 'en-US',
    'exclusive Snapshot visibility/AX/Tab; retains and restores exact Live element, window, document and user state; one preview GET, no writes');
  await page.getByTestId('rf__node-' + code.id).click();
  const details = page.getByRole('region', { name: text.inspector, exact: true });
  await details.getByText(code.artifact.summary, { exact: true }).waitFor();
  const tab = name => details.getByRole('tab', { name: new RegExp('^' + name + '(?:\\s|$)') });
  const tablist = details.getByRole('tablist', { name: text.tabs, exact: true });
  assert.equal(await tablist.getByRole('tab').count(), 4);
  async function check(name) {
    const active = tab(name);
    const controls = await active.getAttribute('aria-controls');
    assert(controls);
    const panel = details.getByRole('tabpanel');
    assert.equal(await panel.getAttribute('id'), controls); assert.equal(await panel.getAttribute('aria-labelledby'), await active.getAttribute('id'));
    assert.equal(await active.getAttribute('aria-selected'), 'true');
    assert.equal(await active.getAttribute('tabindex'), '0');
    assert.equal(await tablist.locator('[aria-selected=true]').count(), 1);
    assert.equal(await tablist.locator('[tabindex="-1"]').count(), 3);
    for (const id of await tablist.getByRole('tab').evaluateAll(items => items.map(item => item.getAttribute('aria-controls')))) {
      assert.equal(await page.locator('[id="' + id + '"]').count(), 1, 'tab control relationship references a missing panel');
    }
    assert((await tablist.ariaSnapshot()).includes('[selected]'));
    const currentName = (await active.locator('span').allTextContents()).filter(Boolean).join(' ').trim();
    await chromiumState(page, '[id=' + JSON.stringify(await active.getAttribute('id')) + ']', 'tab', currentName, 'selected', true);
    return panel;
  }
  await check(text.changes);
  await tab(text.changes).focus(); await page.keyboard.press('ArrowRight'); await focused(page, tab(text.context));
  await (await check(text.context)).getByRole('region', { name: text.next, exact: true }).waitFor();
  await page.keyboard.press('ArrowRight'); await focused(page, tab(text.execution));
  await (await check(text.execution)).getByRole('region', { name: text.latest, exact: true }).waitFor();
  await page.keyboard.press('End'); await focused(page, tab(text.config));
  await (await check(text.config)).getByRole('textbox', { name: text.title, exact: true }).waitFor();
  await page.keyboard.press('ArrowRight'); await focused(page, tab(text.changes)); await check(text.changes);
  await page.keyboard.press('ArrowLeft'); await focused(page, tab(text.config)); await check(text.config);
  await page.keyboard.press('Home'); await focused(page, tab(text.changes));
  const panel = await check(text.changes);
  await page.keyboard.press('Tab'); await focused(page, panel);
  await tab(text.execution).click(); await check(text.execution); await focused(page, tab(text.execution));
  await page.keyboard.press('Home'); await check(text.changes);
  // Expand preserves the selected page and retains independently valid relationships.
  const expand = btn(details, text.expand);
  await expand.click();
  const expanded = page.getByRole('dialog', { name: text.inspector, exact: true });
  const expandedTabs = expanded.getByRole('tablist', { name: text.tabs, exact: true });
  await expandedTabs.waitFor();
  assert.equal(await expandedTabs.locator('[aria-selected=true]').getAttribute('aria-controls'), await expanded.getByRole('tabpanel').getAttribute('id'));
  await expandedTabs.getByRole('tab', { name: text.context, exact: false }).click();
  await expanded.getByRole('tabpanel').getByRole('region', { name: text.next, exact: true }).waitFor();
  await page.keyboard.press('Escape'); await expanded.waitFor({ state: 'hidden' });
  await check(text.context);
  assert.deepEqual(f.writes, []);
}

async function checkMaker(f) {
  const { page, zh, provider } = f;
  const text = zh ? { settings: '设置', providers: '供应商与模型', fetch: '拉取并选择上游模型', catalog: /^选择上游模型 ·/,
    group: '模型厂商筛选', all: '全部厂商', refresh: '重新拉取' }
    : { settings: 'Settings', providers: 'Providers & Models', fetch: 'Fetch & pick models', catalog: /^Browse Models ·/,
      group: 'Model maker filter', all: 'All', refresh: 'Refresh' };
  await btn(page, text.settings).click();
  const settings = page.getByRole('dialog', { name: text.settings, exact: true });
  await btn(settings, text.providers).click();
  await settings.getByRole('button', { name: new RegExp('^' + provider.name) }).click();
  await btn(settings, text.fetch).click();
  const catalog = page.getByRole('dialog', { name: text.catalog });
  const row = id => catalog.getByRole('button', { name: new RegExp('^' + id + '(?:\\s|$)') });
  await row('qa-alpha-1').waitFor();
  const all = btn(catalog, text.all), maker = btn(catalog, 'Maker A (2)'), other = btn(catalog, 'Maker B (1)'), literalAll = btn(catalog, 'ALL (1)');
  const group = catalog.getByRole('group', { name: text.group, exact: true });
  assert.equal(await group.getByRole('button').count(), 4);
  assert.equal(await all.getAttribute('aria-pressed'), 'true'); assert.equal(await literalAll.getAttribute('aria-pressed'), 'false');
  assert.equal(await group.locator('[aria-pressed=true]').count(), 1);
  assert((await group.ariaSnapshot()).includes('"' + text.all + '" [pressed]'));
  await chromiumState(page, '[role="group"][aria-label=' + JSON.stringify(text.group) + '] > button:first-child',
    'button', text.all, 'pressed', true);
  await all.focus(); await page.keyboard.press('Tab'); await focused(page, maker);
  await page.keyboard.press('Space');
  await row('qa-alpha-2').waitFor(); assert.equal(await row('qa-beta').count(), 0);
  assert.equal(await maker.getAttribute('aria-pressed'), 'true'); assert.equal(await all.getAttribute('aria-pressed'), 'false');
  await chromiumState(page, '[role="group"][aria-label=' + JSON.stringify(text.group) + '] > button:nth-child(2)',
    'button', 'Maker A (2)', 'pressed', true);
  await page.keyboard.press('Tab'); await focused(page, other); await page.keyboard.press('Enter');
  await row('qa-beta').waitFor(); assert.equal(await row('qa-alpha-1').count(), 0);
  assert.equal(await other.getAttribute('aria-pressed'), 'true'); assert.equal(await maker.getAttribute('aria-pressed'), 'false');
  if (zh) await literalAll.tap(); else await literalAll.click();
  await row('qa-literal-all').waitFor();
  assert.equal(await row('qa-alpha-1').count(), 0, 'literal maker ALL must not be confused with the unfiltered option');
  assert.equal(await literalAll.getAttribute('aria-pressed'), 'true'); assert.equal(await all.getAttribute('aria-pressed'), 'false');
  if (zh) await all.tap(); else await all.click();
  await row('qa-alpha-1').waitFor(); await row('qa-beta').waitFor(); await row('qa-literal-all').waitFor();
  for (const control of [all, maker, other, literalAll]) {
    await control.scrollIntoViewIfNeeded();
    assert.equal((await hitSamples(control)).hits, 9);
  }
  await other.click();
  const reranked = Array.from({ length: 8 }, (_, index) => [
    model('qa-rank-' + index + '-a', 'Rank ' + index), model('qa-rank-' + index + '-b', 'Rank ' + index),
  ]).flat();
  f.setCatalog([...reranked, model('qa-beta', 'Maker B')]);
  await btn(catalog, text.refresh).click();
  await btn(catalog, 'Rank 0 (2)').waitFor();
  await row('qa-beta').waitFor();
  assert.equal(await other.getAttribute('aria-pressed'), 'true', 'still-present selected maker must remain represented after rerank');
  assert.equal(await row('qa-rank-0-a').count(), 0);
  f.setCatalog([model('qa-alpha-1', 'Maker A'), model('qa-new', 'Maker C')]);
  await btn(catalog, text.refresh).click();
  await row('qa-new').waitFor(); await row('qa-alpha-1').waitFor();
  assert.equal(await all.getAttribute('aria-pressed'), 'true', 'retired maker filter must not leave invisible selection');
  assert.equal(await other.count(), 0);
  await paint(page);
}

export async function exerciseSelectionComponents(browser, { url, projectRoot }, { locale = 'en-US' } = {}) {
  const a = await fixture(browser, { url, projectRoot }, locale, 1280);
  try { await checkWorkbenchAndTabs(a); assert.deepEqual(a.unexpected, []); assert.deepEqual(a.errors, []); }
  finally { await a.page.close(); }
  const b = await fixture(browser, { url, projectRoot }, locale, locale === 'zh-CN' ? 392 : 1280);
  try { await checkMaker(b); assert.deepEqual(b.unexpected, []); assert.deepEqual(b.errors, []); }
  finally { await b.page.close(); }
  console.log('Selection components', locale, 'passed');
}
