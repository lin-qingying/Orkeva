import assert from 'node:assert/strict';
import { AppSettingsSchema, ProjectSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair } from './ordinary-send-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', {name, exact:true});
const localName = 'browser-grant.txt', binaryName = 'metadata-only.bin', repoPath = 'notes/release.txt';
const projectText = 'This is the synthetic document selected in Project One.';
const bytes = Buffer.from(('Browser-granted text with visible line breaks.\n').repeat(3000).slice(0, 132 * 1024));
assert.equal(bytes.length, 132 * 1024);
const preview = bytes.subarray(0, 16000).toString('utf8');

export async function exerciseAttachmentProvenance(browser, {url}, locale) {
  const zh = locale === 'zh-CN', width = zh ? 392 : 1280;
  const page = await makeIsolatedPage(browser, url, {locale, viewport:{width, height:820}, hasTouch:zh});
  const act = control => zh ? control.tap() : control.click();
  const settings = AppSettingsSchema.parse({locale, filePickerProvider:'system', roleModels:{assistant:'fixture/model'},
    appearance:{startupBehavior:'new_task', reduceMotion:true}});
  const projects = ['One','Two'].map((name, i) => ProjectSchema.parse({
    id:'attachment-project-'+i, name:'Project '+name, repoPath:'/synthetic/'+name, createdAt:40+i, updatedAt:42}));
  const [first, second] = projects;
  let task = {id:'attachment-task', projectId:first.id, title:'Attachment acceptance', model:'fixture/model',
    status:'idle', archived:false, pinned:false, nodeCount:0, hasGraph:false, createdAt:63, updatedAt:64};
  const provider = ProviderConfigSchema.parse({id:'fixture', name:'Fixture', enabled:true,
    endpoints:{chat:url+'/never-dispatch'}, models:[{id:'model', displayName:'Fixture model', source:'manual', picked:true}]});
  const legacy = {id:'legacy-message', taskId:task.id, role:'user', content:'Imported from an older chat',
    eventKind:'message', toolSteps:[], actionCards:[], createdAt:100, attachments:[
      {kind:'file', label:'old-reference.txt', value:'old-reference.txt'},
      {kind:'file', label:'old-empty.txt', value:'old-empty.txt', content:''},
    ]};
  let messages = [legacy], revision = 1, savedUser;
  const sends = [], selections = [], historyReads = [], unexpected = [], errors = [];
  const taskEndpoint = '/api/tasks/'+task.id;
  const historyUrl = () => taskEndpoint+'/messages/'+savedUser.id+'/attachments/1?expectedTaskCreatedAt='+task.createdAt;
  page.on('pageerror', err => errors.push(err.message));
  const sockets = new Set();
  await page.routeWebSocket('**/*', socket => {
    sockets.add(socket); socket.onMessage(() => {}); socket.onClose(() => sockets.delete(socket));
  });
  await page.route('**/api/**', async route => {
    const req = route.request(), target = new URL(req.url()), p = target.pathname;
    if (p === '/api/workspace/picker' && req.method() === 'POST') {
      selections.push(req.postDataJSON());
      return route.fulfill({json:{status:'selected', kind:'file', relativePath:repoPath}});
    }
    if (p === taskEndpoint+'/messages' && req.method() === 'POST') {
      const body = req.postDataJSON();
      sends.push(body);
      const pair = syntheticOrdinaryPair(task.id, body, sends.length);
      savedUser = pair.userMessage;
      messages = [...messages, savedUser, pair.assistantMessage];
      revision += 2;
      return route.fulfill({json:{...pair, chatRevision:revision}});
    }
    if (req.method() !== 'GET' || p.endsWith('/file-content')) {
      unexpected.push(req.method()+' '+target.pathname+target.search);
      return route.fulfill({status:404, json:{}});
    }
    if (p.includes('/attachments/')) {
      const key = p+target.search;
      historyReads.push(key);
      return savedUser && task.projectId === first.id && key === historyUrl()
        ? route.fulfill({json:{path:repoPath, content:projectText, truncated:false}}) : route.fulfill({status:404, json:{}});
    }
    const project = projects.find(item => item.id === task.projectId);
    if (p === taskEndpoint) return route.fulfill({json:{task, project, graph:null, runs:{}, messages, chatRevision:revision}});
    if (p === taskEndpoint+'/messages') return route.fulfill({json:{messages, revision}});
    if (p === '/api/tasks') return route.fulfill({json:{tasks:[task]}});
    if (p === '/api/settings') return route.fulfill({json:{settings}});
    if (p === '/api/projects') return route.fulfill({json:{projects}});
    if (p === '/api/projects/'+project.id) return route.fulfill({json:{project}});
    if (p === '/api/projects/'+first.id+'/files') return route.fulfill({json:{files:[repoPath]}});
    if (p === '/api/providers') return route.fulfill({json:{providers:[provider]}});
    if (p === '/api/providers/presets') return route.fulfill({json:{presets:[]}});
    if (p === '/api/catalog/status') return route.fulfill({json:{status:null}});
    return route.fulfill({status:404, json:{}});
  });

  const sidebar = page.locator('#workbench-sidebar');
  const editor = page.getByPlaceholder(/Describe your goal|Reply,|描述目标|继续对话/);
  const openTask = async project => {
    const expand = button(page, zh ? '展开侧边栏' : 'Expand sidebar');
    const group = button(sidebar, project.name), row = button(sidebar, task.title);
    await expand.or(group).first().waitFor();
    if (await expand.isVisible()) await act(expand);
    await group.waitFor();
    if (await group.getAttribute('aria-expanded') === 'false') await act(group);
    await act(row);
    if (zh) { const collapse = button(page, '收起侧边栏'); if (await collapse.isVisible()) await act(collapse); }
    await page.locator('header.orkeva-titlebar').getByText(project.name, {exact:true}).waitFor();
    await editor.waitFor();
  };
  const expectPreview = async (scope, label, expected) => {
    await act(button(scope, label));
    const dialog = page.getByRole('dialog', {name:label, exact:true});
    const body = dialog.locator('pre');
    await body.waitFor();
    if (expected !== null) assert.equal(await body.textContent(), expected);
    else assert.match(await body.textContent(), zh ? /空/ : /empty/i);
    const partial = zh ? /预览节选/ : /Partial preview/i;
    if(label===localName){
      await dialog.getByText(partial).waitFor();
      assert.match(await dialog.getByRole('status').textContent(),partial);
    } else assert.equal(await dialog.getByText(partial).count(),0);
    await act(button(dialog, zh ? '关闭' : 'Close'));
    await dialog.waitFor({state:'hidden'});
  };
  const history = msg => page.locator('[data-chat-reading-anchor="'+msg.id+'"]');
  const unavailable = zh ? /来源不可用/ : /source unavailable/i;
  const note = /16,000.*8,000/;
  const detailsOnly = zh ? /仅保留文件信息/ : /file details only/i;
  const addFile = async (name, mimeType, buffer) => {
    await act(button(page, zh ? '添加素材或工具' : 'Add items'));
    const choice = page.waitForEvent('filechooser');
    await act(page.getByText(zh ? '添加文件' : 'Add file', {exact:true}));
    await (await choice).setFiles({name, mimeType, buffer});
  };
  try {
    await page.goto(url);
    await button(page, 'Fixture model').waitFor();
    await openTask(first);
    const old = history(legacy);
    await old.getByText(unavailable).waitFor();
    assert.equal(await button(old, 'old-reference.txt').count(), 0);
    await expectPreview(old, 'old-empty.txt', null);
    assert.equal(historyReads.length, 0);

    await addFile(localName, 'text/plain', bytes);
    await expectPreview(page, localName, preview);
    await page.getByText(note).first().waitFor();
    await editor.fill('Keep both selected sources ');
    await editor.press('End'); await editor.press('@');
    await act(page.getByRole('listbox', {name:zh ? '项目文件' : 'Project files', exact:true})
      .getByRole('option', {name:repoPath, exact:true}));
    await button(page, (zh ? '移除附件：' : 'Remove attachment: ')+repoPath).waitFor();
    assert.deepEqual(selections, [{action:'select', mode:'file', projectId:first.id, relativePath:repoPath}]);
    await addFile(binaryName, 'application/octet-stream', Buffer.from([0, 1, 2]));
    await page.getByText(detailsOnly).first().waitFor();
    assert.equal(await button(page, binaryName).count(), 0);
    await act(button(page, zh ? '发送' : 'Send'));
    await page.getByText('Synthetic acknowledgement', {exact:true}).waitFor();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].expectedTaskCreatedAt, task.createdAt);
    assert.equal(sends[0].attachments.length, 3);
    const [local, reference, metadata] = sends[0].attachments;
    assert.equal(metadata.value, binaryName);
    assert.deepEqual(metadata.source, {kind:'browser-file', sizeBytes:3});
    assert.equal(metadata.content, undefined);
    assert.equal(local.content, preview);
    assert.equal(local.value, localName);
    assert.deepEqual(local.source, {kind:'browser-text', sizeBytes:bytes.length, previewTruncated:true, contextTruncated:true});
    assert.equal(reference.value, repoPath); assert.equal(reference.content, undefined);
    assert.deepEqual(reference.source, {kind:'project-file', projectId:first.id, projectCreatedAt:first.createdAt});

    // Open a freshly loaded persisted transcript, not retained composer DOM.
    await page.reload(); await openTask(first);
    const recorded = history(savedUser);
    await recorded.getByText(note).first().waitFor();
    await recorded.getByText(detailsOnly).first().waitFor();
    assert.equal(await button(recorded, binaryName).count(), 0);
    await expectPreview(recorded, localName, preview);
    assert.deepEqual(historyReads, []);
    await expectPreview(recorded, repoPath, projectText);
    assert.deepEqual(historyReads, [historyUrl()]);

    // Deliver the confirmed move to the still-open task, without a remount or
    // second send. A repository reference loses availability; inline bytes do not.
    task = {...task, projectId:second.id, updatedAt:task.updatedAt+1};
    assert(sockets.size > 0);
    for (const socket of sockets) socket.send(JSON.stringify({type:'task.updated', timestamp:task.updatedAt, task}));
    await page.locator('header.orkeva-titlebar').getByText(second.name, {exact:true}).waitFor();
    await recorded.getByText(zh ? /release\.txt.*来源不可用/ : /release\.txt.*source unavailable/i).waitFor();
    assert.equal(await button(recorded, repoPath).count(), 0);
    await expectPreview(recorded, localName, preview);
    assert.deepEqual(historyReads, [historyUrl()]);
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log(locale+' '+width+' attachment provenance: whole grant size '+bytes.length+', bounded preview '+preview.length+
      ', one saved-message ordinal read; project move leaves inline bytes available, no fallback reads or unrelated writes');
  } finally { await page.close(); }
}
