import assert from 'node:assert/strict';
import { AppSettingsSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage, hitSamples } from './dialog-tab-visibility-browser.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const join = (...lines) => lines.join('\n');
const original = join('7. Inspect the image', '8. Send the summary');
const longText = 'Long ordinal wraps naturally on a narrow display without hiding the number or the item text';
const controls = join(
  '## Synthetic list controls',
  '0) Zero marker', '08) Second item', '', '99) Third item', '',
  '### Large marker boundary', '999999999. ' + longText, '000000000. Next ordinal', '',
  '### Ordinary list boundary', '1. **Ordinary** first', '8. Second ordinary', '',
  '### Paragraph boundary', 'Version note', '7. This remains prose', '1234567890. Ten digits remain prose',
  '1.No separator remains prose', '1) Start a list here', '9) Sequential item', '- Separate bullet', '',
  '~~~txt', '7. Literal fenced source', '8) Another literal marker', '~~~',
);

async function nativeListEvidence(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-context-actions] ol' });
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map(node => [node.nodeId, node]));
    const visit = node => [node, ...(node.childIds ?? []).flatMap(id => byId.has(id) ? visit(byId.get(id)) : [])];
    const lists = [];
    for (const nodeId of nodeIds) {
      const { node } = await cdp.send('DOM.describeNode', { nodeId });
      const ax = nodes.find(x => x.backendDOMNodeId === node.backendNodeId && x.role?.value === 'list');
      assert(ax, 'native ordered list is missing its actual accessibility role');
      const descendants = visit(ax);
      lists.push({ role: ax.role.value,
        items: descendants.filter(x => x.role?.value === 'listitem').length,
        markers: descendants.filter(x => x.role?.value === 'ListMarker').map(x => x.name?.value.trim()),
      });
    }
    return lists;
  } finally { await cdp.detach(); }
}

export async function exerciseMarkdownOrderedLists(browser, { url }, { legacy = false, output } = {}) {
  for (const [locale, width] of [['en-US', 1280], ['zh-CN', 392]]) {
    const zh = locale === 'zh-CN', page = await makeIsolatedPage(browser, url, {
      locale, viewport: { width, height: 850 }, deviceScaleFactor: 1, hasTouch: zh,
    });
    const settings = AppSettingsSchema.parse({ locale, appearance: { startupBehavior: 'new_task', reduceMotion: true } });
    const project = { id: 'qa-list-project', name: 'Synthetic list project', repoPath: '/synthetic/lists', description: '',
      instructions: '', defaultModel: '', pinnedFiles: [], detectedDocs: [], taskCount: 1, createdAt: 1, updatedAt: 1 };
    const task = { id: 'qa-list-task', title: 'Synthetic ordered list chat', projectId: project.id, status: 'idle',
      model: '', archived: false, pinned: false, nodeCount: 0, hasGraph: false, createdAt: 1, updatedAt: 1 };
    const messages = (legacy ? [original] : [original, controls]).map((content, i) => ({
      id: 'qa-list-msg-' + i, taskId: task.id, role: 'assistant', content,
      eventKind: 'message', toolSteps: [], attachments: [], actionCards: [], createdAt: i + 1,
    }));
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/*', () => {});
    await page.route('**/api/**', route => {
      const req = route.request(), p = new URL(req.url()).pathname;
      if (req.method() !== 'GET') {
        writes.push([req.method(), p]);
        return route.fulfill({ status: 409, json: { error: 'Synthetic fixture denies all operations' } });
      }
      const json = p === '/api/settings' ? { settings } : p === '/api/projects' ? { projects: [project] } :
        p === '/api/projects/' + project.id ? { project } : p === '/api/tasks' ? { tasks: [task] } :
        p === '/api/tasks/' + task.id ? { task, project, graph: null, messages, runs: {}, chatRevision: messages.length } :
        p === '/api/tasks/' + task.id + '/messages' ? { messages, revision: messages.length } :
        p === '/api/providers' ? { providers: [] } : p === '/api/providers/presets' ? { presets: [] } :
        p === '/api/catalog/status' ? { status: null } : {};
      return route.fulfill({ json });
    });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const sidebar = page.locator('#workbench-sidebar'), row = button(sidebar, task.title);
      const expand = button(page, zh ? '展开侧边栏' : 'Expand sidebar');
      if (await expand.isVisible()) await expand.click();
      if (!await row.isVisible()) await button(sidebar, project.name).click();
      if (zh) await row.tap(); else await row.click();
      const owner = page.getByText('Inspect the image', { exact: true }).locator('xpath=ancestor::*[@data-context-actions][1]');
      await owner.waitFor();
      if (zh) {
        const collapse = button(page, '收起侧边栏');
        if (await collapse.isVisible()) await collapse.tap();
      }
      const history = owner.locator('xpath=ancestor::*[@data-chat-scrollport][1]');
      const state = () => history.evaluate(el => {
        const r = el.getBoundingClientRect();
        const point = [.035,.065,.15,.38].flatMap(x => [.22,.38,.5,.65].map(y => ({ x: r.left+x*r.width, y: r.top+y*r.height })))
          .find(p => el.contains(document.elementFromPoint(p.x,p.y))&&!document.elementFromPoint(p.x,p.y)?.closest('[data-reading-scroll-region]'));
        return { top: el.scrollTop, max: el.scrollHeight-el.clientHeight, rect: r.toJSON(), point };
      });
      const reveal = async target => {
        let hit = await hitSamples(target);
        for (let i=0; !hit.center && i<10; i++) {
          const before = await state();
          assert(before.point, 'history must expose a real wheel surface');
          await page.mouse.move(before.point.x, before.point.y);
          const desired = before.rect.top + before.rect.height*.4;
          const delta = (hit.rect.top + hit.rect.bottom)/2 - desired;
          await page.mouse.wheel(0, delta);
          await page.waitForTimeout(90);
          hit = await hitSamples(target);
          if (Math.abs((await state()).top-before.top)<.5) break;
        }
        assert(hit.center, 'list item is actually covered: ' + JSON.stringify({ hit, history: await state() }));
        return hit;
      };
      await reveal(owner.getByRole('listitem').first());
      const first = owner.locator('ol');
      const dom = await first.evaluate(ol => ({
        attribute: ol.getAttribute('start'), start: ol.start, tag: ol.tagName,
        items: [...ol.children].map(el=>({ tag: el.tagName, text: el.textContent, value: el.getAttribute('value') })),
      }));
      const ax = await nativeListEvidence(page);
      console.log('Markdown list native', locale, JSON.stringify({ dom, ax }));
      if (output) await page.screenshot({ path: output + '/' + locale + '-numbered-steps.png' });
      assert.deepEqual(dom.items, [{ tag: 'LI', text: 'Inspect the image', value: null },
        { tag: 'LI', text: 'Send the summary', value: null }]);
      if (legacy) {
        assert.equal(dom.attribute, null);
        assert.equal(dom.start, 1);
        assert.deepEqual(ax[0], { role: 'list', items: 2, markers: ['1.', '2.'] });
        console.log('RED ordered list', locale, 'native markers incorrectly start at 1');
      } else {
        assert.equal(dom.attribute, '7'); assert.equal(dom.start, 7);
        assert.deepEqual(ax, [
          { role: 'list', items: 2, markers: ['7.', '8.'] },
          { role: 'list', items: 3, markers: ['0.', '1.', '2.'] },
          { role: 'list', items: 2, markers: ['999999999.', '1000000000.'] },
          { role: 'list', items: 2, markers: ['1.', '2.'] },
          { role: 'list', items: 2, markers: ['1.', '2.'] },
        ]);
        const second = page.getByRole('heading', { name: 'Synthetic list controls', exact: true }).locator('xpath=ancestor::*[@data-context-actions][1]');
        const lists = await second.locator('ol').evaluateAll(ols => ols.map(ol => ({
          start: ol.start, items: [...ol.children].map(li => li.textContent),
        })));
        assert.deepEqual(lists, [
          { start: 0, items: ['Zero marker', 'Second item', 'Third item'] },
          { start: 999999999, items: [longText, 'Next ordinal'] },
          { start: 1, items: ['Ordinary first', 'Second ordinary'] },
          { start: 1, items: ['Start a list here', 'Sequential item'] },
        ]);
        assert.equal(await second.locator('p').filter({ hasText: 'Version note' }).textContent(),
          join('Version note', '7. This remains prose', '1234567890. Ten digits remain prose', '1.No separator remains prose'));
        assert.equal(await second.locator('ul > li').textContent(), 'Separate bullet');
        assert.equal(await second.locator('pre > code').textContent(), join('7. Literal fenced source', '8) Another literal marker'));
        assert.equal(await second.locator('ol strong').textContent(), 'Ordinary');
        const extreme = second.locator('ol').nth(1);
        await reveal(extreme.locator('li').first());
        const geometry = await extreme.evaluate(list => {
          const rect = list.getBoundingClientRect(), bounds = list.closest('[data-chat-scrollport]').getBoundingClientRect();
          return { list: rect.toJSON(), history: bounds.toJSON(), scrollWidth: list.scrollWidth, clientWidth: list.clientWidth,
            viewport: innerWidth, items: [...list.children].map(li => {
              const r=li.getBoundingClientRect(), range=document.createRange();range.selectNodeContents(li);
              const fragments=[...range.getClientRects()].map(x => x.toJSON()), first=fragments[0];
              const style=getComputedStyle(li);
              return { rect:r.toJSON(), first, fragments, markerSpace:first.left-r.left,
                position:style.listStylePosition, type:style.listStyleType, display:style.display };
            }) };
        });
        // The native marker lives inside the list-item content box. Its large
        // decimal width is measured from the text's first client fragment.
        // No offscreen outside marker or enormous fixed indent can eat the
        // rest of the line on the 392px viewport.
        assert.equal(geometry.scrollWidth, geometry.clientWidth);
        for (const item of geometry.items) {
          assert.equal(item.position, 'inside'); assert.equal(item.type, 'decimal'); assert.equal(item.display, 'list-item');
          assert(item.markerSpace > 35 && item.markerSpace < item.rect.width * .65,
            'long ordinal takes the item outside its usable text area: ' + JSON.stringify(item));
          assert(item.rect.left >= geometry.history.left - 1 && item.rect.right <= geometry.history.right + 1);
          assert(item.fragments.every(r => r.left >= item.rect.left-1 && r.right <= item.rect.right+1));
        }
        if (zh) assert(geometry.items[0].fragments.length > 1, 'narrow-screen long item must actually wrap');
        console.log('Markdown list boundary geometry', locale, JSON.stringify(geometry));
        if (output) await page.screenshot({ path: output + '/' + locale + '-large-markers.png' });
        console.log('GREEN ordered list', locale, 'native starts 7/0/999999999, sequential AX markers, real narrow geometry, block boundaries');
      }
      assert.deepEqual(writes, []); assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
}
