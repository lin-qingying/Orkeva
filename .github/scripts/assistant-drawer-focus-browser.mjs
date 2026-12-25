import assert from 'node:assert/strict';
import { focused, makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const labels = {
  'en-US': { canvas: 'Open canvas', back: 'Back to chat', chat: 'Chat', open: 'Open chat', dock: 'Dock on right',
    float: 'Switch to floating drawer', close: 'Close', settings: 'Settings', bindings: 'Keybindings', more: 'More shortcut actions',
    macros: 'Command macros', record: 'Record commands', stop: 'Stop recording', steps: 'Ordered command steps (JSON)' },
  'zh-CN': { canvas: '切换到画布', back: '返回对话', chat: '对话', open: '打开对话', dock: '固定停靠在右侧',
    float: '切换为浮层抽屉', close: '关闭', settings: '设置', bindings: '快捷键', more: '更多快捷键操作',
    macros: '命令宏', record: '录制命令', stop: '停止录制', steps: '有序命令步骤（JSON）' },
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const activeInfo = page => page.evaluate(() => ({ tag: document.activeElement?.tagName,
  label: document.activeElement?.getAttribute('aria-label') }));

export async function exerciseAssistantDrawerFocus(browser, { url }, { locale = 'en-US', scenario = 'dock' } = {}) {
  const zh = locale === 'zh-CN', text = labels[locale];
  const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 820 }, hasTouch: zh });
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.request.get(url + '/api/settings');
    const { settings } = await response.json();
    const user = [{ op: 'bind', binding: { id: 'toggleAssistant', commandId: 'toggleAssistant', combo: 'Alt+Shift+M', scope: 'global' } }];
    const project = { id: 'synthetic-assistant-project', name: 'Synthetic assistant project', repoPath: '/synthetic/assistant-project',
      description: '', instructions: '', pinnedFiles: [], defaultModel: '', detectedDocs: [], createdAt: 1, updatedAt: 1, taskCount: 2 };
    const tasks = [1,2].map(id => ({ id: 'synthetic-assistant-' + id, projectId: project.id, title: 'Synthetic assistant task ' + id,
      status: 'idle', pinned: false, archived: false, model: '', nodeCount: 0, hasGraph: false, createdAt: id, updatedAt: id }));
    await page.addInitScript(() => localStorage.removeItem('orkeva.desktop.layout.v3'));
    await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        writes.push([request.method(), pathname]);
        return route.fulfill({ status: 409, json: { error: 'Synthetic fixture blocks writes and real tools' } });
      }
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, keybindings: {},
        keymap: { version: 1, user, profiles: [], workspaces: [], macros: [] }, appearance: {
          ...settings.appearance, reduceMotion: true, startupBehavior: 'new_task',
        } } } });
      if (pathname === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (pathname === '/api/projects/' + project.id) return route.fulfill({ json: { project } });
      if (pathname === '/api/tasks') return route.fulfill({ json: { tasks } });
      const task = tasks.find(task => pathname === '/api/tasks/' + task.id);
      if (task) return route.fulfill({ json: { graph: null, task, project, messages: [], chatRevision: 0, runs: {} } });
      if (tasks.some(task => pathname.startsWith('/api/tasks/' + task.id + '/'))) {
        return route.fulfill({ json: { messages: [], revision: 0 } });
      }
      return route.continue();
    });
    await page.routeWebSocket(url.replace(/^http:/, 'ws:') + '/ws', socket => socket.onMessage(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const sidebar = page.locator('#workbench-sidebar');
    const taskButton = button(sidebar, tasks[0].title);
    if (!(await taskButton.isVisible())) await button(sidebar, project.name).click();
    await taskButton.click();
    await button(page, text.canvas).click();
    const canvas = page.locator('[data-canvas-workspace-surface]');
    const canvasOpen = button(canvas, text.open);
    const title = button(page, text.chat);
    const drawer = page.locator('[data-shortcut-scope="assistant"]');
    const dock = button(drawer, text.dock), float = button(drawer, text.float), close = button(drawer, text.close);
    const tap = async locator => { if (zh) await locator.tap(); else await locator.click(); };
    const hasFocus = async (locator, message) => {
      await paint(page);
      assert(await locator.evaluate(node => node.ownerDocument.activeElement === node), message + ': ' + JSON.stringify(await activeInfo(page)));
      const hit = await hitSamples(locator);
      assert(hit.center, 'focused control is physically unreachable: ' + JSON.stringify(hit));
    };
    if (scenario === 'dock') {
      await tap(title);
      await dock.waitFor();
      await dock.focus();
      await page.keyboard.press('Enter');
      await float.waitFor();
      await hasFocus(float, 'Dock transition lost keyboard focus');
      await tap(float);
      await dock.waitFor();
      await hasFocus(dock, 'Float transition lost pointer/touch focus');
      await tap(dock);
      await float.waitFor();
      await hasFocus(float, 'Dock transition lost pointer/touch focus');
      await page.keyboard.press('Enter');
      await dock.waitFor();
      await hasFocus(dock, 'Float transition lost keyboard focus');
    } else if (scenario === 'close') {
      await tap(title);
      await close.waitFor();
      await close.focus();
      await page.keyboard.press('Enter');
      await close.waitFor({ state: 'hidden' });
      await hasFocus(title, 'drawer Close lost focus instead of returning to Chat');
      await page.keyboard.press('Enter');
      await close.waitFor();
      await hasFocus(title, 'stable Chat launcher should retain focus after re-open');
      await tap(close);
      await close.waitFor({ state: 'hidden' });
      await hasFocus(title, 'pointer/touch Close did not restore focus');
    } else if (scenario === 'open') {
      await canvasOpen.waitFor();
      await canvasOpen.focus();
      await page.keyboard.press('Enter');
      await dock.waitFor();
      await hasFocus(dock, 'one-way canvas Open chat lost focus when its launcher became disabled');
      await tap(close);
      await close.waitFor({ state: 'hidden' });
      await hasFocus(title, 'Close did not restore the stable launcher');
      await tap(canvasOpen);
      await dock.waitFor();
      await hasFocus(dock, 'pointer/touch one-way Open chat lost focus');
    } else if (scenario === 'macro') {
      const settingsDialog = page.getByRole('dialog', { name: text.settings, exact: true });
      const macroDialog = page.getByRole('dialog', { name: text.macros, exact: true });
      const openMacros = async () => {
        await button(sidebar, text.settings).click();
        await button(settingsDialog, text.bindings).click();
        await button(settingsDialog, text.more).click();
        await page.getByRole('menuitem', { name: text.macros, exact: true }).click();
        await macroDialog.waitFor();
      };
      await openMacros();
      await button(macroDialog, text.record).click();
      await page.keyboard.press('Escape');
      await macroDialog.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await settingsDialog.waitFor({ state: 'hidden' });
      await tap(title);
      await close.waitFor();
      await tap(close);
      await close.waitFor({ state: 'hidden' });
      await canvasOpen.click();
      await close.waitFor();
      await page.keyboard.press('Alt+Shift+m');
      await close.waitFor({ state: 'hidden' });
      await openMacros();
      await button(macroDialog, text.stop).click();
      const steps = JSON.parse(await macroDialog.getByRole('textbox', { name: text.steps, exact: true }).inputValue());
      assert.deepEqual(steps.map(step => step.id), Array(4).fill('toggleAssistant'), 'drawer/canvas actions bypassed the shared recordable command');
    } else if (scenario === 'isolation') {
      await tap(title);
      await close.waitFor();
      const other = button(page, text.back);
      await other.focus();
      await page.keyboard.press('Alt+Shift+m');
      await close.waitFor({ state: 'hidden' });
      await focused(page, other);
      await page.keyboard.press('Alt+Shift+m');
      await close.waitFor();
      await focused(page, other);
      await button(sidebar, text.settings).click();
      const dialog = page.getByRole('dialog', { name: text.settings, exact: true });
      await dialog.waitFor();
      await page.keyboard.press('Alt+Shift+m');
      assert(await dialog.isVisible());
      assert(await close.isVisible());
      assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'assistant shortcut stole modal focus');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await button(sidebar, tasks[1].title).click();
      await button(page, text.canvas).waitFor();
      assert.equal(await drawer.getByRole('button', { name: text.close, exact: true }).count(), 0);
      assert(!(await page.evaluate(() => document.activeElement?.matches('[data-assistant-dock-toggle]'))), 'a previous task restored its drawer focus');
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Assistant drawer focus', locale, scenario, 'passed');
  } finally { await page.close(); }
}
