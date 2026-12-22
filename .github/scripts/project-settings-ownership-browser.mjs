import assert from 'node:assert/strict';
import { focused, hitSamples, makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const backendDetail = 'Synthetic project persistence failure: must not enter the user interface';
const labels = {
  'en-US': { settings: 'Project settings', actions: 'Project actions: ', name: 'Display name',
    desc: 'Description', instructions: 'Instructions', save: 'Save', saving: 'Saving…', close: 'Close', cancel: 'Cancel',
    saved: 'Saved', newer: 'Saved. Newer changes are still unsaved.',
    failure: 'Could not save project settings. Your changes were kept.' },
  'zh-CN': { settings: '项目设置', actions: '项目操作：', name: '项目名称',
    desc: '备注', instructions: '项目指令', save: '保存', saving: '保存中…', close: '关闭', cancel: '取消',
    saved: '已保存', newer: '已保存，较新的修改尚未保存。', failure: '无法保存项目设置，已保留你的修改。' },
};

async function fixture(browser, { url, projectRoot }, locale = 'en-US') {
  const l = labels[locale];
  const page = await makeIsolatedPage(browser, url, { locale, viewport: locale === 'zh-CN'
    ? { width: 392, height: 760 } : { width: 1180, height: 780 },
    hasTouch: locale === 'zh-CN', isMobile: locale === 'zh-CN' });
  const response = await page.request.get(url + '/api/settings');
  assert(response.ok(), await response.text());
  const { settings } = await response.json();
  const now = Date.now();
  const projects = ['Alpine', 'Beach'].map((name, index) => ({
    id: 'qa-project-settings-' + index, name: 'QA ' + name, repoPath: projectRoot,
    description: 'Fixture description ' + name, instructions: 'Fixture instructions ' + name,
    defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 0, createdAt: now + index, updatedAt: now + index,
  }));
  const pathFor = index => '/api/projects/' + projects[index].id;
  const writes = [], unexpected = [], errors = [], plans = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(({ saved, newer, failure, raw }) => {
    window.qaProjectSettingsReceipts = [];
    window.qaProjectSettingsNotices = [];
    const responseJson = Response.prototype.json;
    Response.prototype.json = function (...args) {
      const promise = responseJson.apply(this, args);
      const receipt = this.headers.get('X-Orkeva-QA-Project-Receipt');
      if (receipt) void promise.then(() => setTimeout(() => window.qaProjectSettingsReceipts.push(receipt), 0), () => {});
      return promise;
    };
    const seen = new Set();
    new MutationObserver(() => {
      for (const node of document.querySelectorAll('span, [role="alert"], [role="status"], [aria-live]')) {
        const text = node.textContent?.trim() ?? '';
        if ((text === saved || text === newer || text === failure || text === raw) && !seen.has(node)) {
          seen.add(node);
          window.qaProjectSettingsNotices.push(text);
        }
      }
    }).observe(document, { childList: true, characterData: true, subtree: true });
  }, { saved: l.saved, newer: l.newer, failure: l.failure, raw: backendDetail });
  await page.route(candidate => new URL(candidate).origin === url && new URL(candidate).pathname.startsWith('/api/'), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (method === 'GET') {
      if (path === '/api/settings') return route.fulfill({ json: { settings: { ...settings, locale, appearance: {
        ...settings.appearance, startupBehavior: 'new_task', reduceMotion: true,
      } } } });
      if (path === '/api/projects') return route.fulfill({ json: { projects } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: [] } });
      const index = projects.findIndex((_, i) => path === pathFor(i));
      if (index !== -1) return route.fulfill({ json: { project: projects[index] } });
      return route.continue();
    }
    const entry = { method, path, body: request.postDataJSON() };
    writes.push(entry);
    const plan = plans.find(item => item.path === path && !item.request);
    if (method !== 'PATCH' || !plan) {
      unexpected.push(entry);
      return route.fulfill({ status: 409, json: { error: 'No unplanned QA writes allowed' } });
    }
    plan.request = entry;
    const status = await plan.result;
    const headers = { 'X-Orkeva-QA-Project-Receipt': plan.ticket };
    if (status !== 200) return route.fulfill({ status, headers, json: { error: backendDetail } });
    projects[plan.index] = { ...projects[plan.index], ...entry.body, updatedAt: Date.now() };
    return route.fulfill({ headers, json: { project: projects[plan.index] } });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const sidebar = page.locator('#workbench-sidebar');
  const dialog = page.getByRole('dialog', { name: l.settings, exact: true });
  const name = dialog.getByRole('textbox', { name: l.name, exact: true });
  const desc = dialog.getByRole('textbox', { name: l.desc, exact: true });
  const instructions = dialog.getByRole('textbox', { name: l.instructions, exact: true });
  const save = button(dialog, l.save);
  // Keep a locator for the exact real native button even if its visible text changes while pending.
  const saveControl = dialog.getByRole('button', { name: new RegExp('^(?:' + l.save + '|' + l.saving + ')$') });
  const notices = () => page.evaluate(() => window.qaProjectSettingsNotices);
  return { page, l, projects, writes, unexpected, errors, dialog, name, desc, instructions, save, saveControl, notices,
    async open(index) {
      const row = button(sidebar, projects[index].name);
      const scope = row.locator('xpath=ancestor::*[@data-context-actions][1]');
      const opener = button(scope, l.actions + projects[index].name);
      await row.waitFor();
      if (locale === 'en-US') await row.hover();
      if (locale === 'zh-CN') await opener.tap();
      else await opener.click();
      const entry = page.getByRole('menuitem', { name: l.settings, exact: true });
      if (locale === 'zh-CN') await entry.tap();
      else await entry.click();
      await dialog.waitFor();
      await focused(page, name);
      assert.equal(await name.inputValue(), projects[index].name, 'incorrect project was loaded');
      assert.equal(await desc.inputValue(), projects[index].description);
      assert.equal(await instructions.inputValue(), projects[index].instructions);
      return opener.elementHandle();
    },
    async close(opener, control = l.close) {
      await button(dialog, control).click();
      await dialog.waitFor({ state: 'hidden' });
      assert(opener);
      await page.waitForFunction(element => document.activeElement === element, opener);
    },
    plan(index, expected) {
      let release;
      const result = new Promise(resolve => { release = resolve; });
      const plan = { index, path: pathFor(index), result, release, ticket: 'project-' + (plans.length + 1), request: null };
      plans.push(plan);
      return {
        async arrived() {
          assert(plan.request, 'expected planned project PATCH did not arrive');
          if (expected) assert.deepEqual(plan.request, { method: 'PATCH', path: pathFor(index), body: expected });
        },
        async settle(status) {
          release(status);
          await page.waitForFunction(ticket => window.qaProjectSettingsReceipts.includes(ticket), plan.ticket);
          await paint(page);
        },
      };
    },
    async destroy() {
      for (const plan of plans) plan.release(503);
      await page.close();
    },
  };
}

function payload(project, values) {
  return { name: project.name, description: project.description, instructions: project.instructions,
    defaultModel: project.defaultModel, ...values };
}

async function arrival(ui, expectedCount) {
  for (let frame = 0; ui.writes.length < expectedCount && frame < 180; frame++) await paint(ui.page);
  assert.equal(ui.writes.length, expectedCount, 'expected exactly one new project request');
}

async function activeSame(page, handle) {
  assert(handle);
  await page.waitForFunction(element => element.isConnected && document.activeElement === element, handle);
}

async function assertNoBackgroundAnnouncement(ui, before) {
  assert.deepEqual(await ui.notices(), before, 'a stale project save announced over the current project editor');
}

async function switchedProject(browser, config, { old = false } = {}) {
  const ui = await fixture(browser, config);
  const { page, name, desc, save, saveControl, dialog, l, writes, projects } = ui;
  try {
    const alpha = await ui.open(0);
    await name.fill('Applied QA Alpine');
    const changes = { name: 'Applied QA Alpine' };
    const pending = ui.plan(0, old ? payload(projects[0], changes) : changes);
    await save.click();
    await arrival(ui, 1);
    await pending.arrived();
    if (old) {
      await button(dialog, l.close).click();
      await dialog.waitFor({ state: 'hidden' });
    } else await ui.close(alpha);
    const beta = await ui.open(1);
    await name.fill('Unsubmitted QA Beach');
    await desc.fill('Keep this separate Beach draft');
    await focused(page, desc);
    const betaFocus = await desc.elementHandle();
    const crossBusy = await saveControl.isDisabled();
    const before = await ui.notices();
    await pending.settle(200);
    if (old) {
      await dialog.waitFor({ state: 'hidden' });
      assert((await ui.notices()).includes(l.saved), 'old success did not leak a global notice');
      assert(crossBusy, 'old Build did not transfer Alpine saving state to Beach');
      await ui.open(1);
      assert.equal(await name.inputValue(), 'QA Beach', 'old Build did not drop the unsaved Beach name');
      assert.equal(await desc.inputValue(), 'Fixture description Beach', 'old Build did not drop the unsaved Beach description');
      assert.deepEqual(writes.map(x => x.path), ['/api/projects/qa-project-settings-0']);
      console.log('Legacy Project Settings: Alpine pending forced Beach busy, accepted Alpine then closed Beach and lost both drafts; only Alpine PATCH');
    } else {
      assert(!crossBusy, 'pending Alpine incorrectly disabled Beach Save');
      await activeSame(page, betaFocus);
      assert.equal(await name.inputValue(), 'Unsubmitted QA Beach');
      assert.equal(await desc.inputValue(), 'Keep this separate Beach draft');
      await assertNoBackgroundAnnouncement(ui, before);
      await ui.close(beta, l.cancel);
      const reopened = await ui.open(0);
      assert.equal(await name.inputValue(), 'Applied QA Alpine', 'the accepted Alpine write was not reflected on reopening');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await activeSame(page, reopened);
    }
    assert.equal(writes.length, 1);
    assert.deepEqual(ui.unexpected, []);
    if (!old) assert.deepEqual(ui.errors, []);
  } finally { await ui.destroy(); }
}

async function reopenedProject(browser, config) {
  const ui = await fixture(browser, config);
  const { page, name, desc, instructions, save, dialog, l, writes, projects } = ui;
  try {
    const first = await ui.open(0);
    await name.fill('Previously submitted QA Alpine');
    const pending = ui.plan(0, { name: 'Previously submitted QA Alpine' });
    await save.click();
    await arrival(ui, 1);
    await pending.arrived();
    await ui.close(first);
    const later = await ui.open(0);
    assert(await ui.saveControl.isDisabled(), 'same project dispatched a second overlapping transport');
    await name.fill('Later independent QA Alpine');
    await desc.fill('The second opening is not the first occurrence');
    await instructions.fill('Do not discard the later instructions');
    const laterFocus = await instructions.elementHandle();
    await focused(page, instructions);
    const before = await ui.notices();
    await pending.settle(200);
    await activeSame(page, laterFocus);
    assert.equal(await name.inputValue(), 'Later independent QA Alpine');
    assert.equal(await desc.inputValue(), 'The second opening is not the first occurrence');
    assert.equal(await instructions.inputValue(), 'Do not discard the later instructions');
    await assertNoBackgroundAnnouncement(ui, before);
    assert(await save.isEnabled(), 'previous save kept the new opening leased after settling');
    await ui.close(later, l.cancel);
    assert.equal(writes.length, 1);
    assert.deepEqual(ui.unexpected, []);
    assert.deepEqual(ui.errors, []);
    assert(!(await dialog.isVisible()));
  } finally { await ui.destroy(); }
}

async function editedDuringSave(browser, config) {
  const ui = await fixture(browser, config);
  const { page, name, desc, instructions, save, saveControl, dialog, writes, projects } = ui;
  try {
    const opener = await ui.open(0);
    await name.fill('First submitted QA Alpine');
    const firstBody = { name: 'First submitted QA Alpine' };
    const first = ui.plan(0, firstBody);
    await save.click();
    await arrival(ui, 1);
    await first.arrived();
    await name.fill('Second deliberate QA Alpine');
    await desc.fill('Preserve this newer draft description');
    await instructions.fill('Preserve exact spaces in the latest instructions  ');
    const input = await instructions.elementHandle();
    const before = await ui.notices();
    await first.settle(200);
    await activeSame(page, input);
    assert.equal(await name.inputValue(), 'Second deliberate QA Alpine');
    assert.equal(await desc.inputValue(), 'Preserve this newer draft description');
    assert.equal(await instructions.inputValue(), 'Preserve exact spaces in the latest instructions  ');
    const savedEarlier = dialog.getByRole('status').filter({ hasText: ui.l.newer });
    await savedEarlier.waitFor();
    assert.equal(await savedEarlier.textContent(), ui.l.newer);
    assert.equal((await ui.notices()).filter(text => text === ui.l.saved).length, before.filter(text => text === ui.l.saved).length,
      'the earlier revision claimed the whole newer draft was saved');
    assert.equal(writes.length, 1, 'same editor auto-saved a newer unsubmitted draft');

    const second = ui.plan(0, { name: 'Second deliberate QA Alpine',
      description: 'Preserve this newer draft description', instructions: 'Preserve exact spaces in the latest instructions  ' });
    await saveControl.click();
    await arrival(ui, 2);
    await second.arrived();
    await second.settle(200);
    await dialog.waitFor({ state: 'hidden' });
    await activeSame(page, opener);
    assert.equal(projects[0].description, 'Preserve this newer draft description');
    assert.deepEqual(ui.unexpected, []);
    assert.deepEqual(ui.errors, []);
  } finally { await ui.destroy(); }
}

async function failureThenRetry(browser, config, locale) {
  const ui = await fixture(browser, config, locale);
  const { page, name, desc, instructions, save, saveControl, dialog, l, writes, projects } = ui;
  try {
    const opener = await ui.open(1);
    assert((await hitSamples(name)).center, 'project initial focus is not interactive in the viewport');
    if (locale === 'zh-CN') {
      await dialog.locator('label').filter({ hasText: /^备注$/ }).tap();
      await focused(page, desc);
    }
    await name.fill(locale === 'zh-CN' ? '北岸 草稿' : 'QA Beach retained draft');
    await desc.fill(locale === 'zh-CN' ? '保留这里的备注' : 'Keep Beach draft after rejection');
    const body = { name: await name.inputValue(), description: await desc.inputValue() };
    const deferred = ui.plan(1, body);
    await save.click();
    const submit = await saveControl.elementHandle();
    await arrival(ui, 1);
    await deferred.arrived();
    await activeSame(page, submit);
    assert.equal(await saveControl.getAttribute('aria-busy'), 'true');
    assert.equal(await saveControl.getAttribute('aria-disabled'), 'true');
    assert(!(await saveControl.evaluate(el => el.disabled)), 'pending Save became natively disabled and cannot retain keyboard focus');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter'); // actual Chromium native repeated keydown, no key release
    await page.keyboard.up('Enter');
    await paint(page);
    assert.equal(writes.length, 1, 'holding Enter while Save is pending sent a second request');
    assert((await hitSamples(saveControl)).center, 'the live pending button lost its real pointer hit target');
    const box = await saveControl.boundingBox();
    assert(box);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await paint(page);
    assert.equal(writes.length, 1, 'real double-click while pending sent a second request');
    await activeSame(page, submit);

    await deferred.settle(503);
    const alert = dialog.getByRole('alert').filter({ hasText: l.failure });
    await alert.waitFor();
    assert.equal(await alert.textContent(), l.failure);
    assert((await dialog.ariaSnapshot()).includes(l.failure), 'the error is not exposed by the owning modal accessibility tree');
    assert(!(await page.getByText(backendDetail, { exact: true }).isVisible()), 'raw mock backend detail leaked');
    await activeSame(page, submit);
    assert.equal(await name.inputValue(), body.name);
    assert.equal(await desc.inputValue(), body.description);
    assert.equal(await instructions.inputValue(), projects[1].instructions);
    assert.equal(writes.length, 1, 'failed save retried automatically');
    const retry = ui.plan(1, body);
    await page.keyboard.press('Enter');
    await arrival(ui, 2);
    await retry.arrived();
    await retry.settle(200);
    await dialog.waitFor({ state: 'hidden' });
    await activeSame(page, opener);
    assert.deepEqual(ui.unexpected, []);
    assert.deepEqual(ui.errors, []);
  } finally { await ui.destroy(); }
}

export async function captureLegacyProjectSettingsOwnership(browser, config) {
  await switchedProject(browser, config, { old: true });
}

export async function exerciseProjectSettingsOwnership(browser, config) {
  await switchedProject(browser, config);
  await reopenedProject(browser, config);
  await editedDuringSave(browser, config);
  await failureThenRetry(browser, config, 'en-US');
  await failureThenRetry(browser, config, 'zh-CN');
  console.log('Project Settings ownership passed: late project/reopening receipts, later drafts, deliberate retry, real repeated input, and EN/ZH modal accessibility');
}
