import assert from 'node:assert/strict';
import { AppSettingsSchema, ProviderConfigSchema } from '../../packages/shared/dist/index.js';
import { makeIsolatedPage } from './dialog-tab-visibility-browser.mjs';
import { syntheticOrdinaryPair } from './ordinary-send-fixture.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const fallbackTurn = '11111111111111111111111111111111';
const nextTurn = '22222222222222222222222222222222';
const otherTurn = '33333333333333333333333333333333';
const turnPattern = /^[0-9a-f]{32}$/;

// No real provider, model, shell, tool, network probe, or application write is
// used. A local in-memory authority serves two independent browser contexts.
// Transport barriers distinguish actual pending sends/stops from UI timers.
async function fixture(browser, url, locale) {
  const zh = locale === 'zh-CN';
  const project = { id: 'qa-stop-project', name: 'Synthetic stop project', repoPath: '/synthetic/stop',
    description: '', instructions: '', pinnedFiles: [], detectedDocs: [], defaultModel: '', createdAt: 1, updatedAt: 1 };
  const record = (id, title, createdAt) => ({ id, title, projectId: project.id, model: 'fixture/bravo',
    status: 'idle', pinned: false, archived: false, nodeCount: 0, hasGraph: false, createdAt, updatedAt: createdAt + 1 });
  const a = record('qa-stop-a', 'Synthetic stop A', 10), b = record('qa-stop-b', 'Synthetic stop B', 20);
  const provider = ProviderConfigSchema.parse({ id: 'fixture', name: 'Synthetic provider',
    endpoints: { chat: url + '/never-dispatch' }, models: [{ id: 'bravo', displayName: 'Bravo', source: 'manual', picked: true }] });
  const settings = AppSettingsSchema.parse({ locale, filePickerProvider: 'system', roleModels: { assistant: 'fixture/bravo' },
    appearance: { startupBehavior: 'new_task', reduceMotion: true } });
  const records = [a,b], windows = [], writes = [], sends = [], stops = [], errors = [], activityReads = [];
  const snapshot = (task, epoch) => ({ taskId: task.id, taskCreatedAt: task.createdAt, epoch, revision: 0, turn: null, endedTurnId: null });
  const activity = new Map([[a.id, snapshot(a,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')], [b.id,snapshot(b,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')]]);
  const messagePath = task => `/api/tasks/${task.id}/messages`;
  const activityPath = task => messagePath(task) + '/activity';
  const stopPath = task => messagePath(task) + '/abort';
  const status = task => activity.get(task.id);
  const publish = (task, next) => {
    activity.set(task.id, next);
    for (const opening of windows) if (opening.subscription === task.id) {
      opening.socket?.send(JSON.stringify({ type: 'chat.activity', taskId: task.id, timestamp: Date.now(), chatActivity: next }));
    }
  };
  const startTurn = (task, chatTurnId) => {
    const previous = status(task);
    publish(task, { ...previous, revision: previous.revision + 1, turn: { chatTurnId, phase: 'running' }, endedTurnId: previous.turn?.chatTurnId ?? previous.endedTurnId });
  };
  const endTurn = (task, finishing) => {
    const previous = status(task);
    publish(task, { ...previous, revision: previous.revision + 1, turn: null, endedTurnId: finishing });
  };
  const restartTurn = (task, finishing, successor) => {
    const previous = status(task);
    publish(task, { ...previous, revision: previous.revision + 1, turn: null, endedTurnId: finishing });
    startTurn(task, successor);
  };
  const emitDelta = (opening, task, chatTurnId, delta) => {
    assert.equal(opening.subscription, task.id, 'fixture must observe the actual task subscription');
    opening.socket.send(JSON.stringify({ type: 'chat.delta', taskId: task.id, messageId: 'qa-stream-' + chatTurnId,
      timestamp: Date.now(), taskCreatedAt: task.createdAt, chatTurnId, chatActivity: status(task), kind: 'text', delta }));
  };
  const emitUnscopedDelta = (opening, task, delta) => {
    assert.equal(opening.subscription, task.id);
    opening.socket.send(JSON.stringify({ type: 'chat.delta', taskId: task.id, messageId: 'qa-old-unscoped',
      timestamp: Date.now(), kind: 'text', delta }));
  };
  const open = async () => {
    const page = await makeIsolatedPage(browser, url, { locale, viewport: { width: zh ? 392 : 1280, height: 840 },
      ...(zh ? { hasTouch: true, isMobile: true } : {}) });
    const opening = { page, subscription: null, socket: null, id: windows.length + 1 };
    windows.push(opening);
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/*', socket => {
      opening.socket = socket;
      socket.onMessage(raw => {
        const frame = JSON.parse(String(raw));
        if (frame.type === 'subscribe') {
          opening.subscription = frame.taskId;
          const task = records.find(item => item.id === frame.taskId);
          if (task) socket.send(JSON.stringify({ type: 'chat.activity', taskId: task.id, timestamp: Date.now(), chatActivity: status(task) }));
        }
      });
    });
    await page.addInitScript(() => {
      window.qaChatStopReceipts = [];
      const json = Response.prototype.json;
      Response.prototype.json = function(...args) {
        const result = json.apply(this,args), ticket = this.headers.get('X-QA-Chat-Stop');
        if (ticket) void result.then(() => setTimeout(() => window.qaChatStopReceipts.push(ticket),0), () => setTimeout(() => window.qaChatStopReceipts.push(ticket),0));
        return result;
      };
    });
    await page.route('**/api/**', async route => {
      const req = route.request(), parsed = new URL(req.url()), path = parsed.pathname, method = req.method();
      const task = records.find(item => path === messagePath(item));
      if (method === 'POST' && task) {
        const body = req.postDataJSON(), entry = { opening, task, body, release: Promise.withResolvers(), turnId: body.chatTurnId ?? fallbackTurn };
        sends.push(entry);
        if (sends.length !== 1) return route.fulfill({ status: 409, json: { error: 'Synthetic fixture rejects duplicate ordinary send' } });
        startTurn(task, entry.turnId);
        const mode = await entry.release.promise;
        if (mode === 'finish' || mode === 'partial') {
          const pair = syntheticOrdinaryPair(task.id, body, 1, 'Synthetic stop fixture response');
          return route.fulfill({ json: { ...pair, ...(mode === 'partial' ? { assistantMessage: { ...pair.assistantMessage, completion: 'cancelled' }, cancelled: true } : {}), chatRevision: 2 } });
        }
        return route.fulfill({ status: 503, json: { error: 'Synthetic pending request retired' } });
      }
      const stopTask = records.find(item => path === stopPath(item));
      if (method === 'POST' && stopTask) {
        const body = req.postData() ? req.postDataJSON() : null;
        const entry = { opening, task: stopTask, body, ticket: `stop-${stops.length+1}`, release: Promise.withResolvers() };
        stops.push(entry);
        const response = await entry.release.promise;
        const headers = { 'X-QA-Chat-Stop': entry.ticket };
        if (response === 'rejected') return route.fulfill({ status: 503, headers, json: { error: 'Synthetic stop rejected' } });
        if (response === 'weak') return route.fulfill({ headers, json: { ok: true } });
        if (response === 'wrong') return route.fulfill({ headers, json: { ok: true, status: 'requested', taskId: b.id, taskCreatedAt: b.createdAt, chatTurnId: otherTurn } });
        const turn = status(stopTask).turn;
        // A delayed receipt belongs only to the request captured on arrival.
        // Updating the current runtime requires matching the exact same turn.
        if (turn?.chatTurnId === body?.chatTurnId && status(stopTask).taskCreatedAt === body?.expectedTaskCreatedAt) {
          const previous = status(stopTask);
          publish(stopTask, { ...previous, revision: previous.revision + 1, turn: { ...turn, phase: 'stop-requested' } });
        }
        return route.fulfill({ headers, json: { ok: true, status: 'requested', taskId: stopTask.id,
          taskCreatedAt: body?.expectedTaskCreatedAt ?? stopTask.createdAt, chatTurnId: body?.chatTurnId ?? fallbackTurn } });
      }
      if (method !== 'GET') {
        writes.push({ method,path });
        return route.fulfill({ status: 409, json: { error: 'Unrelated writes prohibited by synthetic fixture' } });
      }
      if (path === '/api/settings') return route.fulfill({ json: { settings } });
      if (path === '/api/projects') return route.fulfill({ json: { projects: [project] } });
      if (path === '/api/tasks') return route.fulfill({ json: { tasks: parsed.searchParams.has('archived') ? [] : records } });
      if (path === '/api/providers') return route.fulfill({ json: { providers: [provider] } });
      if (path === '/api/providers/presets') return route.fulfill({ json: { presets: [] } });
      if (path === '/api/catalog/status') return route.fulfill({ json: { status: null } });
      const detail = records.find(item => path === '/api/tasks/' + item.id);
      if (detail) return route.fulfill({ json: { task: detail, project, graph: null, runs: {}, messages: [], chatRevision: 0, chatActivity: status(detail) } });
      const activityTask = records.find(item => path === activityPath(item));
      if (activityTask) {
        activityReads.push({ window: opening.id, taskId: activityTask.id });
        return route.fulfill({ json: { chatActivity: status(activityTask) } });
      }
      if (task) return route.fulfill({ json: { messages: [], revision: 0 } });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto(url);
    return opening;
  };
  const draft = opening => opening.page.getByPlaceholder(zh ? /继续对话/ : /Reply,/);
  const send = opening => button(opening.page, zh ? '发送' : 'Send');
  const stop = opening => button(opening.page, zh ? '停止生成' : 'Stop generating');
  const retry = opening => button(opening.page, zh ? '重试停止请求' : 'Retry stop request');
  const requested = opening => {
    const label=zh ? '已请求停止' : 'Stop requested';
    return button(opening.page,label).or(opening.page.getByText(label,{exact:true}));
  };
  const failure = opening => opening.page.getByRole('alert').filter({ hasText: zh ? '未能确认停止请求' : 'The stop request could not be confirmed' });
  const visit = async (opening, task) => {
    const { page } = opening, sidebar = page.locator('#workbench-sidebar'), row = button(sidebar,task.title);
    if (!await row.isVisible()) await button(sidebar,project.name).click();
    const detail = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tasks/' + task.id);
    await row.click(); assert((await detail).ok());
    await draft(opening).waitFor(); await button(page,'Bravo').waitFor();
    // Await the actual on-wire subscribe rather than treating the visible old
    // draft/model as proof a route/visit is settled.
    for (let i=0;i<1000 && opening.subscription !== task.id;i++) await new Promise(resolve => setTimeout(resolve,10));
    assert.equal(opening.subscription, task.id);
    await paint(page);
  };
  const start = async (opening, text) => {
    await draft(opening).fill(text);
    const arrived = opening.page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === messagePath(a));
    await send(opening).click(); await arrived;
    await stop(opening).waitFor();
    assert.equal(sends.length,1);
    return sends[0];
  };
  const pressStop = async (opening, task, control) => {
    const before = stops.length;
    const arrived = opening.page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === stopPath(task));
    await control.click(); await arrived;
    // HTTP interception handler runs before the response barrier.
    for (let i=0;i<1000 && stops.length === before;i++) await new Promise(resolve => setTimeout(resolve,10));
    assert.equal(stops.length,before+1);
    return stops.at(-1);
  };
  const confirmWire = (entry, task, turn) => {
    assert.equal(entry.task,task);
    assert.deepEqual(entry.body,{ expectedTaskCreatedAt: task.createdAt, chatTurnId: turn });
  };
  const settle = async (entry, result) => {
    entry.release.resolve(result);
    await entry.opening.page.waitForFunction(ticket => window.qaChatStopReceipts.includes(ticket),entry.ticket);
    await paint(entry.opening.page);
  };
  const close = async () => {
    for (const entry of sends) entry.release.resolve('finish');
    for (const entry of stops) entry.release.resolve('rejected');
    for (const opening of windows) await opening.page.close();
  };
  return { zh,a,b,windows,writes,sends,stops,errors,activityReads,open,visit,start,stop,retry,requested,failure,draft,send,
    startTurn,endTurn,restartTurn,emitDelta,emitUnscopedDelta,pressStop,confirmWire,settle,close };
}

async function exerciseVisit(browser, url, locale, legacy) {
  const f = await fixture(browser,url,locale);
  try {
    const owner = await f.open();
    await f.visit(owner,f.a);
    const original = await f.start(owner,'Synthetic draft before navigation');
    if (legacy) {
      const rejected = await f.pressStop(owner,f.a,f.stop(owner));
      await f.settle(rejected,'rejected');
      const failureCount = await f.failure(owner).count(), retryCount = await f.retry(owner).count();
      assert.equal(failureCount,0);assert.equal(retryCount,0);
      assert.equal(await owner.page.getByText('Synthetic stop rejected',{exact:false}).count(),0);
      console.log('RED legacy rejected stop receipt',locale,{ failureCount,retryCount,abortBody:rejected.body });
    }
    await f.visit(owner,f.b); await f.draft(owner).fill('Keep draft in task B');
    await f.visit(owner,f.a);
    // Returning to a running turn must recover the cancellation affordance
    // from local ownership/authoritative activity before another token arrives.
    if (!legacy) await f.stop(owner).waitFor();
    f.emitDelta(owner,f.a,original.turnId,'Synthetic A still generating after navigation');
    await owner.page.getByText('Synthetic A still generating after navigation',{ exact: false }).waitFor();
    if (legacy) {
      const found = await f.stop(owner).count();
      assert.equal(found,0,'baseline unexpectedly retained the stop control');
      assert.equal(f.sends.length,1);
      console.log('RED legacy chat stop visit',locale,{ stopCount: found, activeStream: true, messagePosts: f.sends.length });
      return;
    }
    assert.match(original.body.chatTurnId,turnPattern);
    assert.equal(original.body.expectedTaskCreatedAt,f.a.createdAt);
    await f.stop(owner).waitFor();
    assert.equal(await f.send(owner).count(),0,'a running turn must not advertise a new Send action');
    const first = await f.pressStop(owner,f.a,f.stop(owner));
    f.confirmWire(first,f.a,original.turnId);
    await owner.page.waitForFunction(el => el.disabled || el.getAttribute('aria-disabled') === 'true',await f.stop(owner).elementHandle());
    assert.equal(await f.stop(owner).getAttribute('aria-busy'),'true');
    // Real keyboard repeat while the current transport is deliberately held.
    await f.stop(owner).focus(); await owner.page.keyboard.press('Enter'); await paint(owner.page);
    assert.equal(f.stops.length,1,'pending stop may not dispatch a second cancellation');
    await f.settle(first,'rejected');
    await f.failure(owner).waitFor(); await f.retry(owner).waitFor();
    assert.equal(await f.draft(owner).inputValue(),'Synthetic draft before navigation');
    const second = await f.pressStop(owner,f.a,f.retry(owner));
    f.confirmWire(second,f.a,original.turnId);
    // Keep the old acknowledgement pending while B has a distinct live turn.
    f.startTurn(f.b,otherTurn);
    await f.visit(owner,f.b);
    await f.stop(owner).waitFor();
    assert.equal(await f.draft(owner).inputValue(),'Keep draft in task B');
    await f.settle(second,'accepted');
    assert.equal(await f.draft(owner).inputValue(),'Keep draft in task B');
    await f.stop(owner).waitFor();
    assert.equal(await f.retry(owner).count(),0);
    assert.equal(await f.failure(owner).count(),0);
    assert.equal(await f.requested(owner).count(),0,'old A acknowledgement changed B runtime state');
    assert.equal(f.sends.length,1,'stop/retry/navigation sent another ordinary message');
    assert.deepEqual(f.writes,[]); assert.deepEqual(f.errors,[]);
    console.log('Chat stop visit',locale,{ originalPosts:f.sends.length, stops:f.stops.length, failureRetry:true, distinctTaskUntouched:true });
  } finally { await f.close(); }
}

async function exerciseIndependentWindow(browser, url, locale, legacy) {
  const f = await fixture(browser,url,locale);
  try {
    // A separate browser context cannot recover the initiating window's local
    // in-flight flag. It must use the authoritative task/turn observation.
    const owner = await f.open(); await f.visit(owner,f.a);
    const original = await f.start(owner,'Synthetic original window turn');
    const observer = await f.open(); await f.visit(observer,f.a);
    // A fresh context must be able to stop during a silent reasoning interval.
    // It may not require receipt of a future `chat.delta`.
    if (!legacy) await f.stop(observer).waitFor();
    f.emitDelta(observer,f.a,original.turnId,'Synthetic other-window active response');
    await observer.page.getByText('Synthetic other-window active response',{ exact: false }).waitFor();
    if (legacy) {
      const found = await f.stop(observer).count();
      assert.equal(found,0,'baseline unexpectedly provided stop in separate context');
      assert.equal(f.sends.length,1);
      console.log('RED legacy cross-window chat stop',locale,{ stopCount: found, activeStream:true, originalPosts:f.sends.length });
      return;
    }
    assert.match(original.body.chatTurnId,turnPattern);
    await f.stop(observer).waitFor();
    const request = await f.pressStop(observer,f.a,f.stop(observer));
    f.confirmWire(request,f.a,original.turnId);
    // Let a new runtime turn start in the same exact task while the old
    // cancellation receipt is delayed. Sending is simulated by the server,
    // not by an additional message POST or a real provider invocation.
    f.restartTurn(f.a,original.turnId,nextTurn);
    f.emitDelta(observer,f.a,nextTurn,'Synthetic newer turn in the same task');
    await observer.page.getByText('Synthetic newer turn in the same task',{ exact:false }).waitFor();
    await f.stop(observer).waitFor();
    await f.settle(request,'accepted');
    await f.stop(observer).waitFor();
    assert.equal(await f.requested(observer).count(),0,'old turn receipt was applied to a newer turn');
    assert.equal(await f.failure(observer).count(),0);
    const next = await f.pressStop(observer,f.a,f.stop(observer));
    f.confirmWire(next,f.a,nextTurn);
    await f.settle(next,'wrong');
    await f.failure(observer).waitFor(); await f.retry(observer).waitFor();
    const recovery = await f.pressStop(observer,f.a,f.retry(observer));
    f.confirmWire(recovery,f.a,nextTurn);
    await f.settle(recovery,'accepted');
    await f.requested(observer).waitFor();
    assert.equal(await f.retry(observer).count(),0);
    assert.equal(f.sends.length,1,'an observer attempted to send/regenerate the original message');
    assert.deepEqual(f.writes,[]); assert.deepEqual(f.errors,[]);
    console.log('Chat stop separate context',locale,{ originalPosts:f.sends.length, stopTargets:f.stops.map(x=>x.body), lateTurnUntouched:true, wrongReceiptRejected:true });
  } finally { await f.close(); }
}

async function exerciseUnscopedDelta(browser,url,locale) {
  const f = await fixture(browser,url,locale);
  try {
    const opening=await f.open(); await f.visit(opening,f.a);
    const before=f.activityReads.length;
    const reconciled = opening.page.waitForResponse(res => new URL(res.url()).pathname === `/api/tasks/${f.a.id}/messages/activity`);
    f.emitUnscopedDelta(opening,f.a,'Synthetic historic unscoped fragment');
    // A legacy/unscoped fragment is not sufficient evidence for an abort.
    // The modern client must reconcile via a read-only request instead.
    await reconciled;
    await paint(opening.page);
    assert(f.activityReads.length>before);
    assert.equal(await f.stop(opening).count(),0);
    assert.equal(await opening.page.getByText('Synthetic historic unscoped fragment',{exact:false}).count(),0,'confirmed idle cannot leave spurious running preview');
    assert.equal(f.stops.length,0);assert.equal(f.sends.length,0);assert.deepEqual(f.writes,[]);assert.deepEqual(f.errors,[]);
    console.log('Unscoped chat observation',locale,'read-only reconciliation, no unowned Stop');
  } finally { await f.close(); }
}

export async function exerciseChatStopVisit(browser,{url},{legacy=false,locales=['en-US','zh-CN']}={}) {
  for(const locale of locales) {
    await exerciseVisit(browser,url,locale,legacy);
    await exerciseIndependentWindow(browser,url,locale,legacy);
    if (!legacy) await exerciseUnscopedDelta(browser,url,locale);
  }
}

export async function exerciseChatStopReceipts(browser,{url},{legacy=false,locales=['en-US','zh-CN']}={}) {
  for (const locale of locales) {
    const f=await fixture(browser,url,locale);
    try {
      const owner=await f.open(); await f.visit(owner,f.a);
      const original=await f.start(owner,'Synthetic pending stop receipt');
      const first=await f.pressStop(owner,f.a,f.stop(owner));
      const bounds=await f.stop(owner).boundingBox();
      const x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2;
      if (f.zh) await owner.page.touchscreen.tap(x,y); else await owner.page.mouse.click(x,y);
      await paint(owner.page);
      if(legacy) {
        assert.equal(f.stops.length,2,'old pending control dispatches another abort');
        await f.settle(first,'rejected'); await f.settle(f.stops[1],'rejected');
        assert.equal(await f.failure(owner).count(),0);
        assert.equal(await f.retry(owner).count(),0);
        console.log('RED legacy repeated stop',locale,{ aborts:f.stops.length, visibleFailure:false });
        continue;
      }
      assert.equal(f.stops.length,1,'pending repeated physical activation dispatched a second abort');
      f.confirmWire(first,f.a,original.turnId);
      await f.settle(first,'rejected');
      await f.failure(owner).waitFor(); await f.retry(owner).waitFor();
      const weak=await f.pressStop(owner,f.a,f.retry(owner));
      await f.settle(weak,'weak'); await f.failure(owner).waitFor(); await f.retry(owner).waitFor();
      f.confirmWire(weak,f.a,original.turnId);
      const exact=await f.pressStop(owner,f.a,f.retry(owner));
      await f.settle(exact,'accepted'); await f.requested(owner).waitFor();
      f.confirmWire(exact,f.a,original.turnId);
      assert.equal(await f.send(owner).count(),0,'receipt of stop does not assert generation stopped');
      f.endTurn(f.a,original.turnId);
      original.release.resolve('partial');
      await f.send(owner).waitFor();
      await owner.page.getByText(f.zh?'生成已取消 · 部分回复':'Cancelled · Partial reply',{exact:true}).waitFor();
      assert.equal(await f.requested(owner).count(),0);
      assert.equal(await f.retry(owner).count(),0);
      assert.equal(await f.failure(owner).count(),0);
      assert.equal(f.sends.length,1);
      assert.deepEqual(f.writes,[]); assert.deepEqual(f.errors,[]);
      console.log('Chat stop receipt',locale,{ stopPosts:f.stops.length, duplicateSuppressed:true, weakReceiptRejected:true, requestedNotEnded:true, completedCleared:true });
    } finally { await f.close(); }
  }
}
