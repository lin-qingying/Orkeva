import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

export async function exerciseTaskSelectionAndProjectRetry(browser, { url }, locale = 'en-US') {
  const zh = locale === 'zh-CN';
  const page = await makeIsolatedPage(browser, url, { locale, hasTouch: zh,
    viewport: { width: zh ? 392 : 1280, height: 810 } });
  const errors = [], writes = [];
  const project = { id: 'retry-project', name: 'Recovered project', repoPath: '/synthetic/project',
    pinnedFiles: [], detectedDocs: [], createdAt: 1, updatedAt: 1, taskCount: 1 };
  const task = { id: 'draft-task', projectId: project.id, title: 'Selection keeps draft', model: 'fixture/model',
    status: 'idle', archived: false, pinned: false, hasGraph: false, nodeCount: 0, createdAt: 1, updatedAt: 1 };
  const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  let listReads = 0, detailReads = 0;
  const held = Promise.withResolvers(), upload = Promise.withResolvers();
  const uploaded = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', async route => {
    const req = route.request();
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/assets/draft-task') {
      const { fileName, dataUrl } = req.postDataJSON();
      uploaded.push(fileName);
      if (fileName === 'pending.png') await upload.promise;
      return route.fulfill({ json: { asset: { fileName, mimeType: 'image/png', assetUrl: dataUrl } } });
    }
    if (req.method() !== 'GET') { writes.push(req.method() + ' ' + req.url()); return route.fulfill({ status: 409, json: {} }); }
    switch (new URL(req.url()).pathname) {
      case '/api/settings': return route.fulfill({ json: { settings } });
      case '/api/projects':
        if (++listReads <= 2) return route.fulfill({ status: 503, json: {} });
        await held.promise;
        return route.fulfill({ json: { projects: [project] } });
      case '/api/tasks': return route.fulfill({ json: { tasks: [task] } });
      case '/api/tasks/draft-task':
        detailReads++;
        return route.fulfill({ json: { task, project, graph: null, runs: {}, messages: [], chatRevision: 0 } });
      case '/api/providers': return route.fulfill({ json: { providers: [ProviderConfigSchema.parse({ id: 'fixture', name: 'Fixture', enabled: true, endpoints: { chat: url + '/unused' },
        models: [{ id: 'model', displayName: 'Synthetic model', source: 'manual', picked: true }] })] } });
      case '/api/providers/presets': return route.fulfill({ json: { presets: [] } });
      case '/api/catalog/status': return route.fulfill({ json: { status: null } });
      default: return route.fulfill({ status: 404, json: {} });
    }
  });
  try {
    await page.goto(url);
    const pickerLabel = zh ? '选择项目' : 'Select project';
    const pickerButton = page.getByRole('button', { name: pickerLabel, exact: true });
    await pickerButton.click();
    const picker = page.getByRole('dialog', { name: pickerLabel, exact: true });
    await picker.getByRole('alert').waitFor();
    assert.equal(await picker.getByText(zh ? '暂无项目' : 'No projects yet').count(), 0);
    const input = picker.getByRole('combobox');
    await input.fill('Recover');
    await input.press('Tab');
    const retry = picker.getByRole('button', { name: zh ? '重新加载项目' : 'Retry loading projects', exact: true });
    assert(await retry.evaluate(el => el === document.activeElement));
    await retry.press('Enter');
    await picker.getByRole('status').waitFor();
    await input.press('Escape');
    await pickerButton.click();
    await picker.getByRole('status').waitFor();
    held.resolve();
    await picker.getByRole('option', { name: project.name }).waitFor();
    assert.equal(listReads, 3);
    await input.press('Escape');

    const paletteName = zh ? '随处搜索' : 'Search Everywhere';
    const selectTask = async () => {
      await page.keyboard.press('Shift'); await page.keyboard.press('Shift');
      const palette = page.getByRole('dialog', { name: paletteName, exact: true });
      const query = palette.getByRole('combobox');
      await query.fill(task.title);
      const option = palette.getByRole('option').filter({ hasText: task.title });
      await option.waitFor();
      if (zh) await option.tap(); else await query.press('Enter');
      await palette.waitFor({ state: 'hidden' });
    };
    await selectTask();
    const draft = page.locator('textarea:visible');
    await page.waitForFunction(() => !document.querySelector('[data-composer-project-trigger]') && document.querySelector('textarea'));
    await page.getByRole('button', { name: 'Synthetic model', exact: true }).waitFor();
    await draft.fill('Unsaved selection must survive');
    assert(await page.getByRole('button', { name: zh ? '发送' : 'Send', exact: true }).isEnabled());
    const pasteImage = name => draft.evaluate((el, name) => {
      const data = new DataTransfer();
      const pixel = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5t12AAAAAASUVORK5CYII=');
      data.items.add(new File([Uint8Array.from(pixel, ch => ch.charCodeAt(0))], name, { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, name);
    await pasteImage('ready.png');
    await page.getByAltText('ready.png', { exact: true }).waitFor();
    await Promise.all([
      page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/assets/draft-task'
        && req.postDataJSON().fileName === 'pending.png', { timeout: 10000 }),
      pasteImage('pending.png'),
    ]);
    const element = await draft.elementHandle();
    await element.evaluate(el => el.setSelectionRange(3, 11));
    await selectTask();
    assert.equal(await element.evaluate(el => el.isConnected && el.value), 'Unsaved selection must survive');
    assert.deepEqual(await draft.evaluate(el => [el.selectionStart, el.selectionEnd]), [3, 11]);
    upload.resolve();
    await page.getByAltText('pending.png', { exact: true }).waitFor();
    assert(await page.getByAltText('ready.png', { exact: true }).isVisible());
    assert.deepEqual(uploaded, ['ready.png', 'pending.png']);
    assert.equal(detailReads, 1);
    assert.deepEqual({ errors, writes }, { errors: [], writes: [] });
    console.log(locale + ': failed list retry, preserved same-task draft, selection and GET count');
  } finally { held.resolve(); upload.resolve(); await page.close(); }
}
