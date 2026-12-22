import assert from 'node:assert/strict';
import { expectComboboxOption } from './browser-combobox-assertions.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());
const queryName = 'Search commands, projects, tasks, or nodes…';

const accessibleResult = (page, cdp, input, list, result, name) =>
  expectComboboxOption(page, cdp, { input, list, result, name, queryName });

export async function exerciseSearchEverywhere(browser, { url }) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.context().route('**/*', route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort('blockedbyclient'));
    await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
      ? socket.connectToServer() : socket.close());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const search = button(page, 'Search Everywhere');
    const palette = page.getByRole('dialog', { name: 'Search Everywhere', exact: true });
    const input = palette.getByRole('combobox', { name: queryName, exact: true });
    const results = palette.getByRole('listbox', { name: 'Search results', exact: true });
    const option = name => results.getByRole('option', { name, exact: true });
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const picker = page.getByRole('dialog', { name: 'Select folder', exact: true });
    const tapShift = async () => {
      await page.keyboard.press('Shift');
      await page.keyboard.press('Shift');
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Accessibility.enable');
    try {
      await search.click();
      await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      await page.keyboard.press('ArrowDown');
      await accessibleResult(page, cdp, input, results, option('Add local project'), 'Add local project');
      await page.keyboard.press('ArrowUp');
      await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      assert.equal(await option('New task').getAttribute('aria-keyshortcuts'), 'Control+N',
        'switching to options lost passive command discovery');
      for (const key of ['Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        await accessibleResult(page, cdp, input, results, option('New task'), 'New task');
      }
      await option('Add local project').hover();
      await accessibleResult(page, cdp, input, results, option('Add local project'), 'Add local project');
      await input.fill('no such synthetic QA entry');
      await palette.getByText('No results found', { exact: true }).waitFor();
      assert.equal(await input.getAttribute('aria-activedescendant'), null);
      assert.equal(await results.getByRole('option').count(), 0);
      await page.keyboard.press('Enter');
      await focused(page, input);
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'hidden' });
      await focused(page, search);

      // Settings is a safe command, kept visible by a real candidate so that
      // a shortcut on composing Enter/Escape would be observable.
      await tapShift();
      await input.waitFor();
      assert.equal(await input.inputValue(), '');
      for (const key of ['Enter', 'Escape']) {
        await input.fill('open ');
        await input.press('End');
        await cdp.send('Input.imeSetComposition', { text: 'settings', selectionStart: 8, selectionEnd: 8 });
        assert.equal(await input.inputValue(), 'open settings');
        await accessibleResult(page, cdp, input, results, option('Open settings'), 'Open settings');
        await page.keyboard.press(key);
        await paint(page);
        assert(await palette.isVisible(), 'composition ' + key + ' closed the Search Everywhere palette');
        assert.equal(await settings.count(), 0, 'composing Enter ran the active Open settings command');
        assert((await input.inputValue()).startsWith(key === 'Enter' ? 'open settings' : 'open '));
        await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      }
      await input.fill('open settings');
      await page.keyboard.press('Enter');
      await palette.waitFor({ state: 'hidden' });
      await settings.waitFor();
      await tapShift();
      await paint(page);
      assert.equal(await palette.count(), 0, 'global Search Everywhere took priority over the active Settings dialog');
      await page.keyboard.press('Control+,');
      await settings.waitFor({ state: 'hidden' });

      await search.click();
      await input.fill('add local project');
      await option('Add local project').click();
      await palette.waitFor({ state: 'hidden' });
      await picker.waitFor();
      await tapShift();
      await page.keyboard.press('Control+,');
      await paint(page);
      assert.equal(await palette.count(), 0, 'global Search Everywhere leaked behind the real directory picker');
      assert.equal(await settings.count(), 0, 'global Settings shortcut leaked behind the real directory picker');
      await page.keyboard.press('F2');
      await focused(page, picker.getByRole('textbox', { name: 'Location', exact: true }));
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('dialog', { name: 'Add local project', exact: true }).count(), 0,
        'the Search command registered/prefilled a project despite a cancelled real picker');

      // Exercise persisted task indexing after real navigation and reload,
      // not a synthetic recent-list mock or a new ranking policy.
      const taskTitle = 'Action buttons QA task';
      const openExisting = async via => {
        await search.click();
        await input.fill('action buttons qa task');
        const actual = option(taskTitle);
        await accessibleResult(page, cdp, input, results, actual, taskTitle);
        via === 'enter' ? await page.keyboard.press('Enter') : await actual.click();
        await palette.waitFor({ state: 'hidden' });
        await button(page, 'Add node').waitFor(); // The selected persisted synthetic task's canvas.
        assert(await page.getByText(taskTitle, { exact: true }).first().isVisible());
      };
      await openExisting('enter');
      await page.keyboard.press('Control+n');
      await page.getByPlaceholder(/Describe your goal/).waitFor();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByPlaceholder(/Describe your goal/).waitFor();
      await openExisting('click');
      assert.deepEqual(errors, []);
    } finally { await cdp.detach(); }
    console.log('Search Everywhere: real pointer/keyboard/Tab focus, Chromium AX listbox selection, IME guards, isolated Settings and picker shortcuts, and persisted task search after reload');
  } finally { await page.close(); }
}
